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

	"github.com/jackc/pgx/v5"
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
	passwords     map[string]string   // of the servers that were connected to, by serverKey
	siblings      map[string]*Manager // other databases of the server, by name (InDatabase)

	connected atomic.Bool
	typeCache *TypeCache
	registry  *queryRegistry
	consoles  *consoleRegistry

	defaults Limits // of a connect request that sets none
	guard    *guard // of the connected server; siblings share it
}

// guard is what enforces the limits of one server.
type guard struct {
	limits    Limits
	budget    *budget
	queries   *slots
	transfers *slots // exports and imports
	yielded   yielded
	monitor   monitor
}

// maxTransfers is how many exports and imports run at once.
const maxTransfers = 2

func newGuard(l Limits, evict func()) *guard {
	return &guard{
		limits:    l,
		budget:    &budget{free: *l.MaxConnections, evict: evict},
		queries:   newSlots(*l.MaxQueries, true),
		transfers: newSlots(maxTransfers, false),
	}
}

// NewManager creates a Manager. If autoCfg.Host is non-empty, it configures auto-connection
// and attempts an initial ping without crashing if PostgreSQL is not yet ready.
func NewManager(ctx context.Context, autoCfg ConnectParams) *Manager {
	m := &Manager{
		typeCache: NewTypeCache(),
		registry:  newQueryRegistry(),
		consoles:  newConsoleRegistry(),
	}
	defaults, err := autoCfg.Limits.over(DefaultLimits())
	if err != nil {
		log.Printf("db: invalid limits, using the defaults: %v", err)
		defaults = DefaultLimits()
	}
	m.defaults = defaults
	autoCfg.Limits = defaults
	m.guard = newGuard(defaults, m.evictOne)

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
	m.passwords = map[string]string{serverKey(normalized): normalized.Password}

	pool, err := m.newPool(ctx, normalized, mainIdleTime, m.guard)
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

// serverKey names the server and the user that a password is for.
func serverKey(p ConnectParams) string {
	return net.JoinHostPort(strings.ToLower(p.Host), strconv.Itoa(p.Port)) + "\n" + p.User + "\n" + p.SSHPlace()
}

// resolveParams normalizes params and fills in the password that an earlier connection to the same server,
// with the same user, had. missing: it was asked for, but there was none.
func (m *Manager) resolveParams(params ConnectParams) (_ ConnectParams, missing bool, err error) {
	if params, err = normalizeConnectParams(params); err != nil {
		return params, false, err
	}
	if params.Password == "" && params.UseCurrentPassword {
		m.mu.RLock()
		password, ok := m.passwords[serverKey(params)]
		m.mu.RUnlock()
		params.Password, missing = password, !ok
	}
	params.UseCurrentPassword = false
	return params, missing, nil
}

func connectError(err error, missing bool) error {
	if strings.HasSuffix(strings.TrimRight(err.Error(), ")"), "server refused TLS connection") {
		err = fmt.Errorf("%w. If it may be unencrypted, choose the SSL mode disable", err)
	}
	if missing {
		return fmt.Errorf("connect failed: %w. The saved password is for another server or user: enter the one for this", err)
	}
	return fmt.Errorf("connect failed: %w", err)
}

// TestConnection verifies PostgreSQL connectivity using a temporary pool without altering the active session.
func (m *Manager) TestConnection(ctx context.Context, params ConnectParams) (TestConnectionResult, error) {
	normalized, missing, err := m.resolveParams(params)
	if err != nil {
		return TestConnectionResult{}, err
	}
	if normalized.Limits, err = normalized.Limits.over(m.defaults); err != nil {
		return TestConnectionResult{}, err
	}

	testCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()

	start := time.Now()
	tmpPool, err := m.newPool(testCtx, normalized, mainIdleTime, newGuard(normalized.Limits, func() {}))
	if err != nil {
		return TestConnectionResult{}, fmt.Errorf("create pool: %w", err)
	}
	defer tmpPool.Close()

	if err := tmpPool.Ping(testCtx); err != nil {
		return TestConnectionResult{}, connectError(err, missing)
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
	normalized, missing, err := m.resolveParams(params)
	if err != nil {
		return SessionInfo{}, err
	}
	if normalized.Limits, err = normalized.Limits.over(m.defaults); err != nil {
		return SessionInfo{}, err
	}
	guard := newGuard(normalized.Limits, m.evictOne)

	connectCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()

	newPool, err := m.newPool(connectCtx, normalized, mainIdleTime, guard)
	if err != nil {
		return SessionInfo{}, fmt.Errorf("create pool: %w", err)
	}

	if err := newPool.Ping(connectCtx); err != nil {
		newPool.Close()
		return SessionInfo{}, connectError(err, missing)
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
	m.guard = guard
	m.siblings = nil
	m.params = normalized
	if m.passwords == nil {
		m.passwords = make(map[string]string)
	}
	m.passwords[serverKey(normalized)] = normalized.Password
	m.serverVersion = version
	m.mu.Unlock()

	if types != nil {
		m.typeCache.Replace(types)
	}
	m.connected.Store(true)

	go closePools(oldPool, oldSiblings) // waits for what still runs there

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
		Limits:        m.guard.limits,
		Info:          m.params.SSHInfo(),
	}
}

func (m *Manager) getGuard() *guard {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.guard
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
	done := make(chan struct{})
	go func() {
		defer close(done)
		closePools(pool, siblings)
	}()
	select {
	case <-done:
	case <-time.After(closeTimeout):
		log.Printf("db: connections still in use after %s", closeTimeout)
	}
}

// closeTimeout bounds the wait for connections in use when datacc ends.
const closeTimeout = 3 * time.Second

func closePools(pool *pgxpool.Pool, siblings map[string]*Manager) {
	if pool != nil {
		pool.Close()
	}
	for _, s := range siblings {
		s.pool.Close()
	}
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

func (m *Manager) newPool(ctx context.Context, p ConnectParams, idleTime time.Duration, g *guard) (*pgxpool.Pool, error) {
	dsn := buildDSN(p)
	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		return nil, fmt.Errorf("parse config: %w", err)
	}
	cfg.MaxConns = int32(*g.limits.MaxConnections)
	cfg.MinConns = 0
	cfg.MaxConnIdleTime = idleTime
	cfg.ConnConfig.ConnectTimeout = 10 * time.Second
	if p.Tunneled() {
		cfg.ConnConfig.DialFunc = p.Dial
		// The SSH server knows the name, this computer perhaps not.
		cfg.ConnConfig.LookupFunc = func(_ context.Context, host string) ([]string, error) { return []string{host}, nil }
	}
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
	cfg.ConnConfig.RuntimeParams["application_name"] = "datacc"
	cfg.BeforeConnect = func(ctx context.Context, c *pgx.ConnConfig) error {
		keepEncrypted(ctx, &c.Config)
		g.budget.govern(&c.Config, 0)
		return nil
	}
	cfg.AfterConnect = func(ctx context.Context, c *pgx.Conn) error {
		g.limits.apply(ctx, c.PgConn())
		return nil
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
