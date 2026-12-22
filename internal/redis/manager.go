package redis

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"
)

const (
	defaultScanCount    = 200
	maxScanCount        = 500
	maxCollectionItems  = 500
	maxStreamEntries    = 100
)

// maxStringBytes is how much of a string value is read to show it.
const maxStringBytes = 1 << 20

// Manager manages an in-memory Redis connection and all Phase 3 operations. Its connection is shared
// by all windows; each request says which logical database it is for (Scope).
type Manager struct {
	mu            sync.Mutex // held while a command runs
	params        ConnectParams
	conn          *conn
	connected     bool
	autoConnected bool
	serverVersion string
	dbSize        int64
	usedMemory    string
	databases     int

	state    atomic.Pointer[SessionInfo] // for those who must not wait for a running command
	live     atomic.Pointer[conn]        // the same connection, for closing it under a running command
	consoles consoles
}

// unlock publishes the state and lets the next command run.
func (m *Manager) unlock() {
	m.publish()
	m.mu.Unlock()
}

func (m *Manager) publish() {
	info := m.sessionInfoLocked()
	m.state.Store(&info)
	m.live.Store(m.conn)
}

// NewManager constructs a Redis Manager. If cfg.Host is non-empty, it marks
// autoConnected=true and performs a non-fatal initial connection attempt.
func NewManager(ctx context.Context, cfg ConnectParams) *Manager {
	cfg = normalizeParams(cfg)
	m := &Manager{
		params:        cfg,
		autoConnected: cfg.Host != "",
		databases:     16,
	}
	defer m.publish()
	if cfg.Host != "" {
		initCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
		defer cancel()
		if err := m.connectLocked(initCtx, cfg); err != nil {
			log.Printf("redis: initial connection to %s:%d failed (will retry on request): %v", cfg.Host, cfg.Port, err)
		} else {
			log.Printf("redis: connected to Redis at %s:%d/db%d", cfg.Host, cfg.Port, cfg.DB)
		}
	}
	return m
}

func normalizeParams(p ConnectParams) ConnectParams {
	p.Host = strings.TrimSpace(p.Host)
	if p.Port <= 0 || p.Port > 65535 {
		p.Port = 6379
	}
	p.Username = strings.TrimSpace(p.Username)
	if p.DB < 0 {
		p.DB = 0
	}
	return p
}

func (m *Manager) connectLocked(ctx context.Context, p ConnectParams) error {
	c, err := dialRedis(ctx, p)
	if err != nil {
		return err
	}
	if m.conn != nil {
		_ = m.conn.close()
	}
	m.conn = c
	m.live.Store(c)
	m.params = p
	m.connected = true
	m.refreshStatsLocked(ctx)
	return nil
}

func (m *Manager) ensureConnLocked(ctx context.Context) (*conn, error) {
	if m.conn != nil && m.connected {
		return m.conn, nil
	}
	if m.params.Host == "" {
		return nil, ErrNotConnected
	}
	if err := m.connectLocked(ctx, m.params); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrNotConnected, err)
	}
	return m.conn, nil
}

// onDB returns the connection with the request's logical database selected.
func (m *Manager) onDB(ctx context.Context) (*conn, error) {
	c, err := m.ensureConnLocked(ctx)
	if err != nil {
		return nil, err
	}
	return c, c.selectDB(ctx, m.dbOf(ctx))
}

// dbOf is the logical database the request is for.
func (m *Manager) dbOf(ctx context.Context) int {
	if s, ok := ctx.Value(scopeKey{}).(Scope); ok && s.DB != nil {
		return *s.DB
	}
	return m.params.DB
}

func (m *Manager) doLocked(ctx context.Context, retryable bool, args ...string) (val RESPValue, err error) {
	err = m.tryLocked(ctx, retryable, func(c *conn) error {
		val, err = c.do(ctx, args...)
		return err
	})
	return val, err
}

func (m *Manager) pipelineLocked(ctx context.Context, cmds [][]string) (res []RESPValue, err error) {
	err = m.tryLocked(ctx, true, func(c *conn) error {
		res, err = c.pipeline(ctx, cmds)
		return err
	})
	return res, err
}

// tryLocked runs f, and once more on a new connection if the old one was lost.
func (m *Manager) tryLocked(ctx context.Context, retryable bool, f func(*conn) error) error {
	for {
		c, err := m.onDB(ctx)
		if c == nil {
			return err
		}
		if err == nil {
			err = f(c)
		}
		if !isTransportError(err) {
			return err
		}
		_ = c.close()
		m.conn, m.connected = nil, false
		var tooLarge *ReplyTooLargeError
		if !retryable || errors.As(err, &tooLarge) {
			return err
		}
		retryable = false
	}
}

func (m *Manager) refreshStatsLocked(ctx context.Context) {
	if m.conn == nil {
		return
	}
	if v, err := m.conn.do(ctx, "INFO", "server"); err == nil && v.Kind == RESPBulkString {
		if ver := parseInfoField(v.Str, "redis_version"); ver != "" {
			m.serverVersion = ver
		}
	}
	if v, err := m.conn.do(ctx, "INFO", "memory"); err == nil && v.Kind == RESPBulkString {
		if mem := parseInfoField(v.Str, "used_memory_human"); mem != "" {
			m.usedMemory = mem
		}
	}
	if v, err := m.conn.do(ctx, "CONFIG", "GET", "databases"); err == nil && v.Kind == RESPArray && len(v.Array) >= 2 {
		if n, err := strconv.Atoi(v.Array[1].Str); err == nil && n > 0 && n <= 256 {
			m.databases = n
		}
	}
	if v, err := m.conn.do(ctx, "DBSIZE"); err == nil && v.Kind == RESPInteger {
		m.dbSize = v.Int
	}
	if m.databases <= 0 {
		m.databases = 16
	}
}

func parseInfoField(infoText, key string) string {
	prefix := key + ":"
	for _, line := range strings.Split(infoText, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, prefix) {
			return strings.TrimSpace(strings.TrimPrefix(line, prefix))
		}
	}
	return ""
}

// IsConnected reports whether a live Redis connection is currently open.
func (m *Manager) IsConnected() bool { return m.SessionInfo().Connected }

// IsAutoConnected reports whether REDIS_HOST was supplied via ENV.
func (m *Manager) IsAutoConnected() bool { return m.SessionInfo().AutoConnected }

// SessionInfo returns the current Redis session snapshot. It does not wait for a running command.
func (m *Manager) SessionInfo() SessionInfo { return *m.state.Load() }

func (m *Manager) sessionInfoLocked() SessionInfo {
	return SessionInfo{
		Connected:       m.connected,
		AutoConnected:   m.autoConnected,
		Host:            m.params.Host,
		Port:            m.params.Port,
		DB:              m.params.DB,
		Username:        m.params.Username,
		TLS:             m.params.TLS,
		ServerVersion:   m.serverVersion,
		DBSize:          m.dbSize,
		UsedMemoryHuman: m.usedMemory,
		Databases:       m.databases,
	}
}

func (m *Manager) resolveParamsLocked(p ConnectParams) ConnectParams {
	if p.Password == "" && p.UseCurrentPassword {
		p.Password = m.params.Password
	}
	p.UseCurrentPassword = false
	return normalizeParams(p)
}

// TestConnection verifies Redis connectivity with a temporary connection without changing the active session.
func (m *Manager) TestConnection(ctx context.Context, p ConnectParams) (TestConnectionResult, error) {
	m.mu.Lock()
	resolved := m.resolveParamsLocked(p)
	m.unlock()

	if resolved.Host == "" {
		return TestConnectionResult{}, &BadRequestError{Message: "host is required"}
	}

	testCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()

	start := time.Now()
	c, err := dialRedis(testCtx, resolved)
	if err != nil {
		return TestConnectionResult{}, err
	}
	defer func() { _ = c.close() }()

	if _, err := c.do(testCtx, "PING"); err != nil {
		return TestConnectionResult{}, err
	}
	version := ""
	if v, err := c.do(testCtx, "INFO", "server"); err == nil && v.Kind == RESPBulkString {
		version = parseInfoField(v.Str, "redis_version")
	}
	dur := float64(time.Since(start).Microseconds()) / 1000.0
	return TestConnectionResult{
		OK:            true,
		ServerVersion: version,
		DurationMs:    float64(int(dur*10+0.5)) / 10,
	}, nil
}

// Connect establishes a new in-memory Redis connection.
func (m *Manager) Connect(ctx context.Context, p ConnectParams) (SessionInfo, error) {
	m.mu.Lock()
	defer m.unlock()
	p = m.resolveParamsLocked(p)
	if p.Host == "" {
		return SessionInfo{}, &BadRequestError{Message: "host is required"}
	}
	if err := m.connectLocked(ctx, p); err != nil {
		return SessionInfo{}, err
	}
	m.consoles.closeAll()
	return m.sessionInfoLocked(), nil
}

// SelectDB checks that a logical database can be used and returns the session as seen from it. Every
// request names its own database, so this changes nothing for other windows.
func (m *Manager) SelectDB(ctx context.Context, dbIndex int) (SessionInfo, error) {
	if dbIndex < 0 || dbIndex > 255 {
		return SessionInfo{}, &BadRequestError{Message: "invalid database index"}
	}
	m.mu.Lock()
	defer m.unlock()
	ctx = WithScope(ctx, Scope{DB: &dbIndex})
	size, err := m.doLocked(ctx, true, "DBSIZE")
	if err != nil {
		return SessionInfo{}, err
	}
	info := m.sessionInfoLocked()
	info.DB, info.DBSize = dbIndex, size.Int
	return info, nil
}

// Close closes the underlying Redis connection cleanly.
func (m *Manager) Close() {
	m.consoles.closeAll()
	if c := m.live.Load(); c != nil {
		_ = c.close() // ends a command that is running
	}
	m.mu.Lock()
	defer m.unlock()
	if m.conn != nil {
		_ = m.conn.close()
		m.conn = nil
	}
	m.connected = false
}

// ScanKeys runs SCAN (never KEYS *) and pipelines TYPE + TTL for every returned key.
func (m *Manager) ScanKeys(ctx context.Context, pattern, cursor string, count int) (KeysResponse, error) {
	pattern = strings.TrimSpace(pattern)
	if pattern == "" {
		pattern = "*"
	}
	cursor = strings.TrimSpace(cursor)
	if cursor == "" {
		cursor = "0"
	}
	if count <= 0 {
		count = defaultScanCount
	}
	if count > maxScanCount {
		count = maxScanCount
	}

	m.mu.Lock()
	defer m.unlock()

	scanRes, err := m.doLocked(ctx, true, "SCAN", cursor, "MATCH", pattern, "COUNT", strconv.Itoa(count))
	if err != nil {
		return KeysResponse{}, err
	}
	if scanRes.Kind != RESPArray || len(scanRes.Array) < 2 {
		return KeysResponse{}, fmt.Errorf("unexpected SCAN response")
	}

	nextCursor := scanRes.Array[0].Str
	rawKeys := scanRes.Array[1].Array
	keys := make([]KeySummary, 0, len(rawKeys))

	if len(rawKeys) > 0 {
		cmds := make([][]string, 0, len(rawKeys)*2)
		for _, k := range rawKeys {
			cmds = append(cmds, []string{"TYPE", k.Str}, []string{"TTL", k.Str})
		}
		metaRes, err := m.pipelineLocked(ctx, cmds)
		if err != nil {
			return KeysResponse{}, err
		}
		for i, k := range rawKeys {
			typ := "unknown"
			ttl := int64(-1)
			if i*2+1 < len(metaRes) {
				if metaRes[i*2].Kind == RESPSimpleString || metaRes[i*2].Kind == RESPBulkString {
					typ = metaRes[i*2].Str
				}
				if metaRes[i*2+1].Kind == RESPInteger {
					ttl = metaRes[i*2+1].Int
				}
			}
			if typ == "none" {
				continue
			}
			keys = append(keys, KeySummary{
				Key:  k.Str,
				Type: typ,
				TTL:  ttl,
			})
		}
	}

	dbSize := m.dbSize
	if v, err := m.doLocked(ctx, true, "DBSIZE"); err == nil && v.Kind == RESPInteger {
		dbSize = v.Int
		m.dbSize = v.Int
	}

	sort.Slice(keys, func(i, j int) bool { return keys[i].Key < keys[j].Key })

	return KeysResponse{
		Cursor:  nextCursor,
		HasMore: nextCursor != "0",
		DB:      m.dbOf(ctx),
		DBSize:  dbSize,
		Keys:    keys,
	}, nil
}

// GetKey fetches full metadata and safely capped value payload for a Redis key.
func (m *Manager) GetKey(ctx context.Context, key string) (KeyDetailResponse, error) {
	if key == "" {
		return KeyDetailResponse{}, &BadRequestError{Message: "key must not be empty"}
	}
	m.mu.Lock()
	defer m.unlock()
	return m.getKeyLocked(ctx, key)
}

func (m *Manager) getKeyLocked(ctx context.Context, key string) (KeyDetailResponse, error) {
	metaRes, err := m.pipelineLocked(ctx, [][]string{
		{"TYPE", key},
		{"TTL", key},
		{"OBJECT", "ENCODING", key},
	})
	if err != nil {
		return KeyDetailResponse{}, err
	}

	keyType := "none"
	if len(metaRes) > 0 && (metaRes[0].Kind == RESPSimpleString || metaRes[0].Kind == RESPBulkString) {
		keyType = metaRes[0].Str
	}
	if keyType == "none" {
		return KeyDetailResponse{}, ErrKeyNotFound
	}

	ttl := int64(-1)
	if len(metaRes) > 1 && metaRes[1].Kind == RESPInteger {
		ttl = metaRes[1].Int
	}
	encoding := ""
	if len(metaRes) > 2 && (metaRes[2].Kind == RESPSimpleString || metaRes[2].Kind == RESPBulkString) {
		encoding = metaRes[2].Str
	}

	detail := KeyDetailResponse{
		Key:      key,
		Type:     keyType,
		TTL:      ttl,
		Encoding: encoding,
	}

	switch keyType {
	case "string":
		size, err := m.doLocked(ctx, true, "STRLEN", key)
		if err != nil {
			return KeyDetailResponse{}, err
		}
		get := []string{"GET", key}
		if size.Int > maxStringBytes {
			get = []string{"GETRANGE", key, "0", strconv.Itoa(maxStringBytes - 1)}
			detail.Truncated = true
		}
		v, err := m.doLocked(ctx, true, get...)
		if err != nil {
			return KeyDetailResponse{}, err
		}
		if v.Kind == RESPNull {
			return KeyDetailResponse{}, ErrKeyNotFound
		}
		raw := v.Str
		if detail.Truncated {
			raw = wholeRunes(raw)
		}
		detail.Size = max(size.Int, int64(len(raw)))
		if utf8.ValidString(raw) {
			detail.StringValue = &raw
		} else {
			hexPreview := hex.EncodeToString([]byte(raw))
			detail.IsBinary = true
			detail.StringValue = &hexPreview
		}

	case "hash":
		entries := make([]HashEntry, 0)
		if v, err := m.doLocked(ctx, true, "HLEN", key); err == nil && v.Kind == RESPInteger {
			detail.Size = v.Int
		}
		cursor := "0"
		for len(entries) < maxCollectionItems {
			res, err := m.doLocked(ctx, true, "HSCAN", key, cursor, "COUNT", "200")
			if err != nil {
				return KeyDetailResponse{}, err
			}
			if res.Kind != RESPArray || len(res.Array) < 2 {
				break
			}
			cursor = res.Array[0].Str
			items := res.Array[1].Array
			for i := 0; i+1 < len(items); i += 2 {
				if len(entries) >= maxCollectionItems {
					detail.Truncated = true
					break
				}
				entries = append(entries, HashEntry{Field: items[i].Str, Value: items[i+1].Str})
			}
			if cursor == "0" || detail.Truncated {
				break
			}
		}
		if detail.Size > int64(len(entries)) {
			detail.Truncated = true
		}
		sort.Slice(entries, func(i, j int) bool { return entries[i].Field < entries[j].Field })
		detail.HashEntries = entries

	case "list":
		if v, err := m.doLocked(ctx, true, "LLEN", key); err == nil && v.Kind == RESPInteger {
			detail.Size = v.Int
		}
		res, err := m.doLocked(ctx, true, "LRANGE", key, "0", strconv.Itoa(maxCollectionItems-1))
		if err != nil {
			return KeyDetailResponse{}, err
		}
		items := make([]ListEntry, 0, len(res.Array))
		for i, el := range res.Array {
			items = append(items, ListEntry{Index: int64(i), Value: el.Str})
		}
		if detail.Size > int64(len(items)) {
			detail.Truncated = true
		}
		detail.ListEntries = items

	case "set":
		if v, err := m.doLocked(ctx, true, "SCARD", key); err == nil && v.Kind == RESPInteger {
			detail.Size = v.Int
		}
		members := make([]string, 0)
		cursor := "0"
		for len(members) < maxCollectionItems {
			res, err := m.doLocked(ctx, true, "SSCAN", key, cursor, "COUNT", "200")
			if err != nil {
				return KeyDetailResponse{}, err
			}
			if res.Kind != RESPArray || len(res.Array) < 2 {
				break
			}
			cursor = res.Array[0].Str
			for _, el := range res.Array[1].Array {
				if len(members) >= maxCollectionItems {
					detail.Truncated = true
					break
				}
				members = append(members, el.Str)
			}
			if cursor == "0" || detail.Truncated {
				break
			}
		}
		if detail.Size > int64(len(members)) {
			detail.Truncated = true
		}
		sort.Strings(members)
		detail.SetMembers = members

	case "zset":
		if v, err := m.doLocked(ctx, true, "ZCARD", key); err == nil && v.Kind == RESPInteger {
			detail.Size = v.Int
		}
		res, err := m.doLocked(ctx, true, "ZRANGE", key, "0", strconv.Itoa(maxCollectionItems-1), "WITHSCORES")
		if err != nil {
			return KeyDetailResponse{}, err
		}
		entries := make([]ZSetEntry, 0, len(res.Array)/2)
		for i := 0; i+1 < len(res.Array); i += 2 {
			entries = append(entries, ZSetEntry{Member: res.Array[i].Str, Score: res.Array[i+1].Str})
		}
		if detail.Size > int64(len(entries)) {
			detail.Truncated = true
		}
		detail.ZSetEntries = entries

	case "stream":
		if v, err := m.doLocked(ctx, true, "XLEN", key); err == nil && v.Kind == RESPInteger {
			detail.Size = v.Int
		}
		res, err := m.doLocked(ctx, true, "XREVRANGE", key, "+", "-", "COUNT", strconv.Itoa(maxStreamEntries))
		if err != nil {
			return KeyDetailResponse{}, err
		}
		entries := make([]StreamEntry, 0, len(res.Array))
		for _, rawEntry := range res.Array {
			if rawEntry.Kind != RESPArray || len(rawEntry.Array) < 2 {
				continue
			}
			fields := make(map[string]string)
			kvArr := rawEntry.Array[1].Array
			for j := 0; j+1 < len(kvArr); j += 2 {
				fields[kvArr[j].Str] = kvArr[j+1].Str
			}
			entries = append(entries, StreamEntry{ID: rawEntry.Array[0].Str, Fields: fields})
		}
		if detail.Size > int64(len(entries)) {
			detail.Truncated = true
		}
		detail.StreamEntries = entries
	}

	return detail, nil
}

// MutateKey creates, updates, renames, changes TTL, or modifies collection elements.
func (m *Manager) MutateKey(ctx context.Context, req MutateKeyRequest) (KeyDetailResponse, error) {
	if req.Key == "" {
		return KeyDetailResponse{}, &BadRequestError{Message: "key must not be empty"}
	}
	op := strings.ToLower(strings.TrimSpace(req.Op))
	if op == "" {
		op = "set"
	}

	m.mu.Lock()
	defer m.unlock()

	targetKey := req.Key
	switch op {
	case "set":
		keyType := strings.ToLower(strings.TrimSpace(req.Type))
		if keyType == "" {
			keyType = "string"
		}
		switch keyType {
		case "string":
			if req.TTL != nil && *req.TTL > 0 {
				if _, err := m.doLocked(ctx, false, "SET", req.Key, req.Value, "EX", strconv.FormatInt(*req.TTL, 10)); err != nil {
					return KeyDetailResponse{}, err
				}
			} else if req.TTL != nil && *req.TTL < 0 {
				if _, err := m.doLocked(ctx, false, "SET", req.Key, req.Value); err != nil {
					return KeyDetailResponse{}, err
				}
			} else {
				// Preserve existing TTL when user edits value without specifying TTL.
				if _, err := m.doLocked(ctx, false, "SET", req.Key, req.Value, "KEEPTTL"); err != nil {
					return KeyDetailResponse{}, err
				}
			}
		case "hash":
			if len(req.HashEntries) == 0 {
				return KeyDetailResponse{}, &BadRequestError{Message: "hashEntries must not be empty"}
			}
			args := []string{"HSET", req.Key}
			for _, e := range req.HashEntries {
				args = append(args, e.Field, e.Value)
			}
			if _, err := m.doLocked(ctx, false, args...); err != nil {
				return KeyDetailResponse{}, err
			}
			if err := m.applyTTLLocked(ctx, req.Key, req.TTL); err != nil {
				return KeyDetailResponse{}, err
			}
		case "list":
			if len(req.ListItems) == 0 {
				return KeyDetailResponse{}, &BadRequestError{Message: "listItems must not be empty"}
			}
			args := append([]string{"RPUSH", req.Key}, req.ListItems...)
			if _, err := m.doLocked(ctx, false, args...); err != nil {
				return KeyDetailResponse{}, err
			}
			if err := m.applyTTLLocked(ctx, req.Key, req.TTL); err != nil {
				return KeyDetailResponse{}, err
			}
		case "set":
			if len(req.Members) == 0 {
				return KeyDetailResponse{}, &BadRequestError{Message: "members must not be empty"}
			}
			args := append([]string{"SADD", req.Key}, req.Members...)
			if _, err := m.doLocked(ctx, false, args...); err != nil {
				return KeyDetailResponse{}, err
			}
			if err := m.applyTTLLocked(ctx, req.Key, req.TTL); err != nil {
				return KeyDetailResponse{}, err
			}
		case "zset":
			if len(req.ZSetEntries) == 0 {
				return KeyDetailResponse{}, &BadRequestError{Message: "zsetEntries must not be empty"}
			}
			args := []string{"ZADD", req.Key}
			for _, e := range req.ZSetEntries {
				score := strings.TrimSpace(e.Score)
				if score == "" {
					score = "0"
				}
				args = append(args, score, e.Member)
			}
			if _, err := m.doLocked(ctx, false, args...); err != nil {
				return KeyDetailResponse{}, err
			}
			if err := m.applyTTLLocked(ctx, req.Key, req.TTL); err != nil {
				return KeyDetailResponse{}, err
			}
		default:
			return KeyDetailResponse{}, &BadRequestError{Message: fmt.Sprintf("unsupported key type %q", keyType)}
		}

	case "set_ttl":
		if req.TTL == nil {
			return KeyDetailResponse{}, &BadRequestError{Message: "ttl is required for set_ttl"}
		}
		if err := m.applyTTLLocked(ctx, req.Key, req.TTL); err != nil {
			return KeyDetailResponse{}, err
		}

	case "rename":
		newKey := strings.TrimSpace(req.NewKey)
		if newKey == "" {
			return KeyDetailResponse{}, &BadRequestError{Message: "newKey is required for rename"}
		}
		res, err := m.doLocked(ctx, false, "RENAMENX", req.Key, newKey)
		if err != nil {
			return KeyDetailResponse{}, err
		}
		if res.Kind == RESPInteger && res.Int == 0 {
			return KeyDetailResponse{}, &RedisCommandError{Message: "target key already exists"}
		}
		targetKey = newKey

	case "hset":
		if req.Field == "" {
			return KeyDetailResponse{}, &BadRequestError{Message: "field is required for hset"}
		}
		if _, err := m.doLocked(ctx, false, "HSET", req.Key, req.Field, req.Value); err != nil {
			return KeyDetailResponse{}, err
		}

	case "hdel":
		if req.Field == "" {
			return KeyDetailResponse{}, &BadRequestError{Message: "field is required for hdel"}
		}
		if _, err := m.doLocked(ctx, false, "HDEL", req.Key, req.Field); err != nil {
			return KeyDetailResponse{}, err
		}

	case "rpush":
		if _, err := m.doLocked(ctx, false, "RPUSH", req.Key, req.Value); err != nil {
			return KeyDetailResponse{}, err
		}

	case "lpush":
		if _, err := m.doLocked(ctx, false, "LPUSH", req.Key, req.Value); err != nil {
			return KeyDetailResponse{}, err
		}

	case "lset":
		if _, err := m.doLocked(ctx, false, "LSET", req.Key, strconv.FormatInt(req.Index, 10), req.Value); err != nil {
			return KeyDetailResponse{}, err
		}

	case "lrem_index":
		// Safe Lua-free removal by index via unique tombstone.
		tomb := make([]byte, 16)
		_, _ = rand.Read(tomb)
		marker := "__datacc_del__" + hex.EncodeToString(tomb)
		if _, err := m.doLocked(ctx, false, "LSET", req.Key, strconv.FormatInt(req.Index, 10), marker); err != nil {
			return KeyDetailResponse{}, err
		}
		if _, err := m.doLocked(ctx, false, "LREM", req.Key, "1", marker); err != nil {
			return KeyDetailResponse{}, err
		}

	case "sadd":
		if _, err := m.doLocked(ctx, false, "SADD", req.Key, req.Value); err != nil {
			return KeyDetailResponse{}, err
		}

	case "srem":
		if _, err := m.doLocked(ctx, false, "SREM", req.Key, req.Value); err != nil {
			return KeyDetailResponse{}, err
		}

	case "zadd":
		score := strings.TrimSpace(req.Score)
		if score == "" {
			score = "0"
		}
		if _, err := m.doLocked(ctx, false, "ZADD", req.Key, score, req.Value); err != nil {
			return KeyDetailResponse{}, err
		}

	case "zrem":
		if _, err := m.doLocked(ctx, false, "ZREM", req.Key, req.Value); err != nil {
			return KeyDetailResponse{}, err
		}

	case "xadd":
		if len(req.HashEntries) == 0 {
			return KeyDetailResponse{}, &BadRequestError{Message: "hashEntries (field/value pairs) required for xadd"}
		}
		args := []string{"XADD", req.Key, "*"}
		for _, e := range req.HashEntries {
			if e.Field == "" {
				return KeyDetailResponse{}, &BadRequestError{Message: "stream field name must not be empty"}
			}
			args = append(args, e.Field, e.Value)
		}
		if _, err := m.doLocked(ctx, false, args...); err != nil {
			return KeyDetailResponse{}, err
		}

	case "xdel":
		if strings.TrimSpace(req.Field) == "" {
			return KeyDetailResponse{}, &BadRequestError{Message: "field (entry ID) is required for xdel"}
		}
		if _, err := m.doLocked(ctx, false, "XDEL", req.Key, strings.TrimSpace(req.Field)); err != nil {
			return KeyDetailResponse{}, err
		}

	default:
		return KeyDetailResponse{}, &BadRequestError{Message: fmt.Sprintf("unsupported op %q", op)}
	}

	detail, err := m.getKeyLocked(ctx, targetKey)
	if err == ErrKeyNotFound {
		// Deleting the last item in a collection causes Redis to auto-remove the key.
		return KeyDetailResponse{
			Key:  targetKey,
			Type: "none",
			TTL:  -2,
		}, nil
	}
	return detail, err
}

func (m *Manager) applyTTLLocked(ctx context.Context, key string, ttl *int64) error {
	if ttl == nil {
		return nil
	}
	if *ttl < 0 {
		_, err := m.doLocked(ctx, false, "PERSIST", key)
		return err
	}
	if *ttl == 0 {
		return &BadRequestError{Message: "ttl must be -1 (persist) or > 0 seconds"}
	}
	_, err := m.doLocked(ctx, false, "EXPIRE", key, strconv.FormatInt(*ttl, 10))
	return err
}

// DeleteKeys deletes one or more keys with DEL.
func (m *Manager) DeleteKeys(ctx context.Context, keys []string) (int64, error) {
	clean := make([]string, 0, len(keys))
	for _, k := range keys {
		if k != "" {
			clean = append(clean, k)
		}
	}
	if len(clean) == 0 {
		return 0, &BadRequestError{Message: "at least one key is required"}
	}
	m.mu.Lock()
	defer m.unlock()
	args := append([]string{"DEL"}, clean...)
	res, err := m.doLocked(ctx, false, args...)
	if err != nil {
		return 0, err
	}
	if v, err := m.doLocked(ctx, true, "DBSIZE"); err == nil && v.Kind == RESPInteger {
		m.dbSize = v.Int
	}
	return res.Int, nil
}

// DeleteByRegex scans keys non-blockingly using SCAN (never KEYS *), matches them against a Go regexp,
// and either returns a dry-run preview or deletes matches in batches using non-blocking UNLINK (DEL fallback).
func (m *Manager) DeleteByRegex(ctx context.Context, req DeleteByRegexRequest) (DeleteByRegexResponse, error) {
	rawRegex := req.Regex
	if strings.TrimSpace(rawRegex) == "" {
		return DeleteByRegexResponse{}, &BadRequestError{Message: "regex pattern is required"}
	}
	compilePattern := rawRegex
	if req.CaseInsensitive && !strings.HasPrefix(compilePattern, "(?i)") {
		compilePattern = "(?i)" + compilePattern
	}
	re, err := regexp.Compile(compilePattern)
	if err != nil {
		return DeleteByRegexResponse{}, &BadRequestError{Message: fmt.Sprintf("invalid regex: %v", err)}
	}

	scanPattern := strings.TrimSpace(req.ScanPattern)
	if scanPattern == "" {
		scanPattern = "*"
	}

	maxKeys := req.MaxKeys
	if maxKeys <= 0 {
		maxKeys = 50000
	} else if maxKeys > 100000 {
		maxKeys = 100000
	}
	const maxScanned = 250000
	const sampleCap = 100
	const batchSize = 500

	start := time.Now()
	m.mu.Lock()
	defer m.unlock()

	cursor := "0"
	visited := make(map[string]struct{})
	matched := make([]string, 0, 128)
	scannedCount := 0
	truncated := false

	for {
		if err := ctx.Err(); err != nil {
			return DeleteByRegexResponse{}, err
		}
		res, err := m.doLocked(ctx, true, "SCAN", cursor, "MATCH", scanPattern, "COUNT", "500")
		if err != nil {
			return DeleteByRegexResponse{}, err
		}
		if res.Kind != RESPArray || len(res.Array) < 2 {
			return DeleteByRegexResponse{}, fmt.Errorf("unexpected SCAN response")
		}
		nextCursor := res.Array[0].Str
		batch := res.Array[1].Array
		for _, item := range batch {
			k := item.Str
			scannedCount++
			if _, seen := visited[k]; seen {
				continue
			}
			visited[k] = struct{}{}
			if re.MatchString(k) {
				matched = append(matched, k)
				if len(matched) >= maxKeys {
					truncated = true
					break
				}
			}
			if scannedCount >= maxScanned {
				truncated = true
				break
			}
		}
		if truncated || nextCursor == "0" || nextCursor == "" {
			break
		}
		cursor = nextCursor
	}

	sort.Strings(matched)

	// Build sample preview (up to 100 keys) with pipelined TYPE + TTL.
	sampleN := len(matched)
	if sampleN > sampleCap {
		sampleN = sampleCap
	}
	samples := make([]KeySummary, sampleN)
	if sampleN > 0 {
		cmds := make([][]string, 0, sampleN*2)
		for i := 0; i < sampleN; i++ {
			samples[i].Key = matched[i]
			cmds = append(cmds, []string{"TYPE", matched[i]}, []string{"TTL", matched[i]})
		}
		if pipeRes, err := m.pipelineLocked(ctx, cmds); err == nil && len(pipeRes) == sampleN*2 {
			for i := 0; i < sampleN; i++ {
				tVal := pipeRes[i*2]
				ttlVal := pipeRes[i*2+1]
				if tVal.Kind == RESPSimpleString || tVal.Kind == RESPBulkString {
					samples[i].Type = tVal.Str
				} else {
					samples[i].Type = "unknown"
				}
				if ttlVal.Kind == RESPInteger {
					samples[i].TTL = ttlVal.Int
				} else {
					samples[i].TTL = -1
				}
			}
		} else {
			for i := 0; i < sampleN; i++ {
				samples[i].Type = "unknown"
				samples[i].TTL = -1
			}
		}
	}

	var deletedCount int64
	if !req.DryRun && len(matched) > 0 {
		useDelFallback := false
		for i := 0; i < len(matched); i += batchSize {
			if err := ctx.Err(); err != nil {
				return DeleteByRegexResponse{}, err
			}
			end := i + batchSize
			if end > len(matched) {
				end = len(matched)
			}
			chunk := matched[i:end]
			cmd := "UNLINK"
			if useDelFallback {
				cmd = "DEL"
			}
			args := append([]string{cmd}, chunk...)
			dRes, err := m.doLocked(ctx, false, args...)
			if err != nil && !useDelFallback && strings.Contains(strings.ToLower(err.Error()), "unknown command") {
				useDelFallback = true
				args = append([]string{"DEL"}, chunk...)
				dRes, err = m.doLocked(ctx, false, args...)
			}
			if err != nil {
				return DeleteByRegexResponse{}, err
			}
			deletedCount += dRes.Int
		}
		if v, err := m.doLocked(ctx, true, "DBSIZE"); err == nil && v.Kind == RESPInteger {
			m.dbSize = v.Int
		}
	}

	dur := float64(time.Since(start).Microseconds()) / 1000.0
	return DeleteByRegexResponse{
		Regex:        rawRegex,
		ScanPattern:  scanPattern,
		DryRun:       req.DryRun,
		ScannedCount: scannedCount,
		MatchedCount: len(matched),
		DeletedCount: deletedCount,
		Truncated:    truncated,
		SampleKeys:   samples,
		DBSize:       m.dbSize,
		DurationMs:   float64(int(dur*10+0.5)) / 10,
	}, nil
}

// ExecuteCommand executes an arbitrary Redis command from the CLI console.
func (m *Manager) ExecuteCommand(ctx context.Context, rawCommand string, explicitArgs []string) (CommandResponse, error) {
	args := explicitArgs
	if len(args) == 0 {
		parsed, err := ParseCommandLine(rawCommand)
		if err != nil {
			return CommandResponse{}, &BadRequestError{Message: err.Error()}
		}
		args = parsed
	}
	if len(args) == 0 {
		return CommandResponse{}, &BadRequestError{Message: "command must not be empty"}
	}

	name := strings.ToUpper(args[0])
	if name == "KEYS" {
		m.mu.Lock()
		size, err := m.doLocked(ctx, true, "DBSIZE")
		m.unlock()
		if err != nil {
			return CommandResponse{}, err
		}
		if size.Int > maxKeysCommand {
			return errorResult(args, m.dbOf(ctx), 0, fmt.Sprintf("KEYS was not run: Redis serves nobody else while it walks all %d keys. Use SCAN 0 MATCH %s COUNT 1000", size.Int, args[len(args)-1])), nil
		}
	}

	c, done := m.consoleOf(ctx)
	defer done()

	start := time.Now()
	val, err := c.doLocked(ctx, false, args...)
	dur := float64(time.Since(start).Microseconds()) / 1000.0
	if err != nil {
		var cmdErr *RedisCommandError
		var tooLarge *ReplyTooLargeError
		if errors.As(err, &cmdErr) || errors.As(err, &tooLarge) {
			return errorResult(args, m.dbOf(ctx), dur, err.Error()), nil
		}
		return CommandResponse{}, err
	}
	switch name {
	case "SELECT":
		if n, convErr := strconv.Atoi(args[len(args)-1]); convErr == nil && val.Str == "OK" {
			c.conn.db = n
		}
	case "SUBSCRIBE", "PSUBSCRIBE", "SSUBSCRIBE", "MONITOR", "HELLO", "RESET", "QUIT":
		// They leave the connection in a state that the next command does not expect.
		db := c.conn.db
		_ = c.conn.close()
		c.conn, c.connected = nil, false
		return commandResult(args, db, dur, val), nil
	}
	return commandResult(args, c.conn.db, dur, val), nil
}

// maxKeysCommand is the number of keys up to which KEYS is allowed.
const maxKeysCommand = 100000

func errorResult(args []string, db int, dur float64, msg string) CommandResponse {
	return CommandResponse{Args: args, ResultType: "error", Result: msg, Formatted: "(error) " + msg, DurationMs: dur, DB: db}
}

func commandResult(args []string, db int, dur float64, val RESPValue) CommandResponse {
	return CommandResponse{
		Args:       args,
		ResultType: respKindName(val.Kind),
		Result:     respToJSONValue(val),
		Formatted:  FormatRESP(val),
		DurationMs: dur,
		DB:         db,
	}
}

// GetInfo executes INFO and returns parsed sections alongside the raw text.
func (m *Manager) GetInfo(ctx context.Context) (InfoResponse, error) {
	m.mu.Lock()
	defer m.unlock()
	res, err := m.doLocked(ctx, true, "INFO")
	if err != nil {
		return InfoResponse{}, err
	}
	raw := res.Str
	sections := make(map[string]map[string]string)
	current := "default"
	for _, line := range strings.Split(raw, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		if strings.HasPrefix(line, "#") {
			name := strings.ToLower(strings.TrimSpace(strings.TrimPrefix(line, "#")))
			if name != "" {
				current = name
				if _, ok := sections[current]; !ok {
					sections[current] = make(map[string]string)
				}
			}
			continue
		}
		idx := strings.IndexByte(line, ':')
		if idx <= 0 {
			continue
		}
		if _, ok := sections[current]; !ok {
			sections[current] = make(map[string]string)
		}
		sections[current][line[:idx]] = line[idx+1:]
	}
	return InfoResponse{Sections: sections, Raw: raw}, nil
}

func respKindName(k RESPKind) string {
	switch k {
	case RESPSimpleString:
		return "status"
	case RESPError:
		return "error"
	case RESPInteger:
		return "integer"
	case RESPBulkString:
		return "string"
	case RESPArray:
		return "array"
	case RESPNull:
		return "null"
	default:
		return "unknown"
	}
}
