package db

import (
	"context"
	"fmt"
	"log"
	"net"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// mainIdleTime is how long an unused connection to the connected database is kept.
const mainIdleTime = 5 * time.Minute

var validSSLModes = map[string]bool{
	"disable":     true,
	"allow":       true,
	"prefer":      true,
	"require":     true,
	"verify-ca":   true,
	"verify-full": true,
}

// Manager owns the pgxpool.Pool, connection state, pg_type cache, and active query registry.
type Manager struct {
	mu            sync.RWMutex
	pool          *pgxpool.Pool
	params        ConnectParams
	serverVersion string
	autoConnected bool
	siblings      map[string]*Manager // other databases of the server, by name (InDatabase)

	connected atomic.Bool
	typeCache *TypeCache
	registry  *queryRegistry
	consoles  *consoleRegistry
}

// NewManager creates a Manager. If autoCfg.Host is non-empty, it configures auto-connection
// and attempts an initial ping without crashing if PostgreSQL is not yet ready.
func NewManager(ctx context.Context, autoCfg ConnectParams) *Manager {
	m := &Manager{
		typeCache: NewTypeCache(),
		registry:  newQueryRegistry(),
		consoles:  newConsoleRegistry(),
	}

	if strings.TrimSpace(autoCfg.Host) == "" {
		return m
	}

	normalized, err := normalizeConnectParams(autoCfg)
	if err != nil {
		log.Printf("db: invalid initial PG configuration: %v", err)
		return m
	}

	m.autoConnected = true
	m.params = normalized

	pool, err := m.newPool(ctx, normalized, mainIdleTime)
	if err != nil {
		log.Printf("db: failed to prepare initial pool for %s:%d/%s: %v", normalized.Host, normalized.Port, normalized.Database, err)
		return m
	}
	m.pool = pool

	pingCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	if err := m.probeConnection(pingCtx, pool); err != nil {
		log.Printf("db: PostgreSQL at %s:%d/%s not ready at startup (will retry on request): %v",
			normalized.Host, normalized.Port, normalized.Database, err)
		m.connected.Store(false)
		return m
	}

	m.connected.Store(true)
	log.Printf("db: connected to PostgreSQL at %s:%d/%s", normalized.Host, normalized.Port, normalized.Database)
	return m
}

func (m *Manager) resolveParams(params ConnectParams) ConnectParams {
	if params.Password == "" && params.UseCurrentPassword {
		m.mu.RLock()
		params.Password = m.params.Password
		m.mu.RUnlock()
	}
	params.UseCurrentPassword = false
	return params
}

// TestConnection verifies PostgreSQL connectivity using a temporary pool without altering the active session.
func (m *Manager) TestConnection(ctx context.Context, params ConnectParams) (TestConnectionResult, error) {
	resolved := m.resolveParams(params)
	normalized, err := normalizeConnectParams(resolved)
	if err != nil {
		return TestConnectionResult{}, err
	}

	testCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()

	start := time.Now()
	tmpPool, err := m.newPool(testCtx, normalized, mainIdleTime)
	if err != nil {
		return TestConnectionResult{}, fmt.Errorf("create pool: %w", err)
	}
	defer tmpPool.Close()

	if err := tmpPool.Ping(testCtx); err != nil {
		return TestConnectionResult{}, fmt.Errorf("connect failed: %w", err)
	}

	version, _ := fetchServerVersion(testCtx, tmpPool)
	dur := float64(time.Since(start).Microseconds()) / 1000.0
	return TestConnectionResult{
		OK:            true,
		ServerVersion: version,
		DurationMs:    float64(int(dur*10+0.5)) / 10,
	}, nil
}

// Connect opens a new in-memory connection pool, verifies it, and atomically swaps out any previous pool.
func (m *Manager) Connect(ctx context.Context, params ConnectParams) (SessionInfo, error) {
	resolved := m.resolveParams(params)
	normalized, err := normalizeConnectParams(resolved)
	if err != nil {
		return SessionInfo{}, err
	}

	connectCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()

	newPool, err := m.newPool(connectCtx, normalized, mainIdleTime)
	if err != nil {
		return SessionInfo{}, fmt.Errorf("create pool: %w", err)
	}

	if err := newPool.Ping(connectCtx); err != nil {
		newPool.Close()
		return SessionInfo{}, fmt.Errorf("connect failed: %w", err)
	}

	version, _ := fetchServerVersion(connectCtx, newPool)
	types, err := loadTypeCache(connectCtx, newPool)
	if err != nil {
		log.Printf("db: warning loading pg_type cache: %v", err)
	}

	// Cancel running queries on previous pool before closing it.
	m.CancelAll()
	m.closeAllConsoles()

	m.mu.Lock()
	oldPool, oldSiblings := m.pool, m.siblings
	m.pool = newPool
	m.siblings = nil
	m.params = normalized
	m.serverVersion = version
	m.mu.Unlock()

	if types != nil {
		m.typeCache.Replace(types)
	}
	m.connected.Store(true)

	if oldPool != nil {
		oldPool.Close()
	}
	closeSiblings(oldSiblings)

	log.Printf("db: connected manually to PostgreSQL at %s:%d/%s", normalized.Host, normalized.Port, normalized.Database)
	return m.SessionInfo(), nil
}

// IsConnected returns the last known connection state without blocking on DB I/O.
func (m *Manager) IsConnected() bool {
	return m.connected.Load()
}

// IsAutoConnected reports whether PG_HOST was provided at startup.
func (m *Manager) IsAutoConnected() bool {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.autoConnected
}

// SessionInfo returns the current session metadata (never includes password).
func (m *Manager) SessionInfo() SessionInfo {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return SessionInfo{
		Connected:     m.connected.Load(),
		AutoConnected: m.autoConnected,
		Host:          m.params.Host,
		Port:          m.params.Port,
		Database:      m.params.Database,
		User:          m.params.User,
		SSLMode:       m.params.SSLMode,
		ServerVersion: m.serverVersion,
	}
}

// Close cancels all active queries and closes the underlying pool.
func (m *Manager) Close() {
	m.CancelAll()
	m.closeAllConsoles()

	m.mu.Lock()
	pool, siblings := m.pool, m.siblings
	m.pool, m.siblings = nil, nil
	m.mu.Unlock()

	m.connected.Store(false)
	if pool != nil {
		pool.Close()
	}
	closeSiblings(siblings)
}

func (m *Manager) getPool() (*pgxpool.Pool, error) {
	m.mu.RLock()
	pool := m.pool
	m.mu.RUnlock()
	if pool == nil {
		return nil, ErrNotConnected
	}
	return pool, nil
}

func (m *Manager) newPool(ctx context.Context, p ConnectParams, idleTime time.Duration) (*pgxpool.Pool, error) {
	dsn := buildDSN(p)
	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		return nil, fmt.Errorf("parse config: %w", err)
	}
	cfg.MaxConns = 10
	cfg.MinConns = 0
	cfg.MaxConnIdleTime = idleTime
	cfg.ConnConfig.ConnectTimeout = 10 * time.Second
	cfg.ConnConfig.OnNotice = func(c *pgconn.PgConn, n *pgconn.Notice) {
		if c == nil || n == nil {
			return
		}
		var msg string
		if n.Severity != "" {
			msg = n.Severity + ": " + n.Message
		} else {
			msg = n.Message
		}
		m.registry.addNotice(c.PID(), msg)
	}
	return pgxpool.NewWithConfig(ctx, cfg)
}

func (m *Manager) probeConnection(ctx context.Context, pool *pgxpool.Pool) error {
	if err := pool.Ping(ctx); err != nil {
		return err
	}
	version, err := fetchServerVersion(ctx, pool)
	if err == nil && version != "" {
		m.mu.Lock()
		m.serverVersion = version
		m.mu.Unlock()
	}
	if types, err := loadTypeCache(ctx, pool); err == nil {
		m.typeCache.Replace(types)
	}
	return nil
}

func (m *Manager) markConnected(ctx context.Context, pool *pgxpool.Pool) {
	m.connected.Store(true)
	m.mu.RLock()
	hasVersion := m.serverVersion != ""
	m.mu.RUnlock()
	if !hasVersion {
		vCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
		defer cancel()
		if v, err := fetchServerVersion(vCtx, pool); err == nil && v != "" {
			m.mu.Lock()
			m.serverVersion = v
			m.mu.Unlock()
		}
	}
}

func (m *Manager) refreshTypeCache(ctx context.Context, pool *pgxpool.Pool) {
	tCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	types, err := loadTypeCache(tCtx, pool)
	if err != nil {
		return
	}
	m.typeCache.Replace(types)
}

func normalizeConnectParams(p ConnectParams) (ConnectParams, error) {
	p.Host = strings.TrimSpace(p.Host)
	if p.Host == "" {
		return ConnectParams{}, fmt.Errorf("host is required")
	}
	if p.Port == 0 {
		p.Port = 5432
	}
	if p.Port < 1 || p.Port > 65535 {
		return ConnectParams{}, fmt.Errorf("port must be between 1 and 65535")
	}
	p.User = strings.TrimSpace(p.User)
	if p.User == "" {
		p.User = "postgres"
	}
	p.Database = strings.TrimSpace(p.Database)
	if p.Database == "" {
		p.Database = "postgres"
	}
	p.SSLMode = strings.ToLower(strings.TrimSpace(p.SSLMode))
	if p.SSLMode == "" {
		p.SSLMode = "prefer"
	}
	if !validSSLModes[p.SSLMode] {
		return ConnectParams{}, fmt.Errorf("invalid sslMode %q", p.SSLMode)
	}
	return p, nil
}

func buildDSN(p ConnectParams) string {
	u := &url.URL{
		Scheme:   "postgres",
		User:     url.UserPassword(p.User, p.Password),
		Host:     net.JoinHostPort(p.Host, strconv.Itoa(p.Port)),
		Path:     "/" + p.Database,
		RawQuery: "sslmode=" + url.QueryEscape(p.SSLMode),
	}
	return u.String()
}

func fetchServerVersion(ctx context.Context, pool *pgxpool.Pool) (string, error) {
	var raw string
	if err := pool.QueryRow(ctx, "SELECT current_setting('server_version')").Scan(&raw); err != nil {
		return "", err
	}
	// Strip distribution suffix like "16.4 (Debian 16.4-1.pgdg120+1)" -> "16.4".
	if idx := strings.IndexByte(raw, ' '); idx > 0 {
		return raw[:idx], nil
	}
	return raw, nil
}

func loadTypeCache(ctx context.Context, pool *pgxpool.Pool) (map[uint32]TypeInfo, error) {
	rows, err := pool.Query(ctx, `
		SELECT oid, typname, typcategory::text, typelem, typdelim::text
		FROM pg_catalog.pg_type
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	entries := make(map[uint32]TypeInfo, 256)
	for rows.Next() {
		var oid, elemOID uint32
		var name, catStr, delimStr string
		if err := rows.Scan(&oid, &name, &catStr, &elemOID, &delimStr); err != nil {
			return nil, err
		}
		var cat, delim byte
		if len(catStr) > 0 {
			cat = catStr[0]
		}
		if len(delimStr) > 0 {
			delim = delimStr[0]
		} else {
			delim = ','
		}
		entries[oid] = TypeInfo{
			OID:      oid,
			Name:     name,
			Category: cat,
			ElemOID:  elemOID,
			Delim:    delim,
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return entries, nil
}
