package redis

import (
	"cmp"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"
)

const (
	defaultScanCount = 200
	maxScanCount     = 500
	// A search goes on over pages without a match, with more keys looked at per SCAN, for this long.
	searchScanCount    = 1000
	searchBudget       = 200 * time.Millisecond
	maxCollectionItems = 500
	maxStreamEntries   = 100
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
	known         map[string]secrets // of the servers that were connected to, by serverKey
	serverVersion string
	dbSize        int64
	usedMemory    string
	databases     int

	state    atomic.Pointer[SessionInfo] // for those who must not wait for a running command
	live     atomic.Pointer[conn]        // the same connection, for closing it under a running command
	consoles consoles

	memoryPace    pace
	findPace      pace
	subscriptions subscriptions
	monitors      subscriptions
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
		m.known = map[string]secrets{serverKey(cfg): secretsOf(cfg)}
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
	p.TLSServerName = strings.TrimSpace(p.TLSServerName)
	p.TLSCA, p.TLSCert, p.TLSKey = strings.TrimSpace(p.TLSCA), strings.TrimSpace(p.TLSCert), strings.TrimSpace(p.TLSKey)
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
	if m.known == nil {
		m.known = make(map[string]secrets)
	}
	m.known[serverKey(p)] = secretsOf(p)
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
		TLSServerName:   m.params.TLSServerName,
		TLSCustomCA:     m.params.TLSCA != "",
		TLSClientCert:   m.params.TLSCert != "",
		ServerVersion:   m.serverVersion,
		DBSize:          m.dbSize,
		UsedMemoryHuman: m.usedMemory,
		Databases:       m.databases,
		Info:            m.params.SSHInfo(),
	}
}

// resolveParamsLocked fills in what an earlier connection to the same server, with the same user, had. missing: it
// was asked for, but there was none.
func (m *Manager) resolveParamsLocked(p ConnectParams) (_ ConnectParams, missing bool) {
	p = normalizeParams(p)
	saved, ok := m.known[serverKey(p)]
	missing = !ok && (p.Password == "" && p.UseCurrentPassword || p.UseCurrentTLS)
	if p.Password == "" && p.UseCurrentPassword {
		p.Password = saved.password
	}
	if p.UseCurrentTLS {
		if p.TLSCA == "" {
			p.TLSCA = saved.tlsCA
		}
		if p.TLSCert == "" && p.TLSKey == "" {
			p.TLSCert, p.TLSKey = saved.tlsCert, saved.tlsKey
		}
	}
	p.UseCurrentPassword, p.UseCurrentTLS = false, false
	return p, missing
}

// TestConnection verifies Redis connectivity with a temporary connection without changing the active session.
func (m *Manager) TestConnection(ctx context.Context, p ConnectParams) (TestConnectionResult, error) {
	m.mu.Lock()
	resolved, missing := m.resolveParamsLocked(p)
	m.unlock()

	if resolved.Host == "" {
		return TestConnectionResult{}, &BadRequestError{Message: "host is required"}
	}

	testCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()

	start := time.Now()
	c, err := dialRedis(testCtx, resolved)
	if err != nil {
		return TestConnectionResult{}, explainMissing(err, missing)
	}
	defer func() { _ = c.close() }()

	if _, err := c.do(testCtx, "PING"); err != nil {
		return TestConnectionResult{}, explainMissing(err, missing)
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
	p, missing := m.resolveParamsLocked(p)
	if p.Host == "" {
		return SessionInfo{}, &BadRequestError{Message: "host is required"}
	}
	if err := m.connectLocked(ctx, p); err != nil {
		return SessionInfo{}, explainMissing(err, missing)
	}
	m.consoles.closeAll()
	m.EndSubscriptions()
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
	m.EndSubscriptions()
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

// ScanKeys runs SCAN (never KEYS *) and pipelines TYPE + TTL for every returned key. SCAN answers a
// pattern with the matches among the keys of one page, often none, so a search goes on until it has
// `count` keys, has seen all of them, or its time is up; HasMore then tells that there is more to look at.
// Other requests get their turn between the pages.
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
	page := count
	if pattern != "*" {
		page = searchScanCount
	}

	until := time.Now().Add(searchBudget)
	res, err := m.scanPage(ctx, pattern, cursor, page)
	res.Scanned = page
	for err == nil && res.HasMore && len(res.Keys) < count && time.Now().Before(until) {
		var next KeysResponse
		next, err = m.scanPage(ctx, pattern, res.Cursor, page)
		next.Keys = append(res.Keys, next.Keys...)
		next.Scanned = res.Scanned + page
		res = next
	}
	if err != nil {
		return KeysResponse{}, err
	}
	// SCAN may return a key twice.
	sort.Slice(res.Keys, func(i, j int) bool { return res.Keys[i].Key < res.Keys[j].Key })
	res.Keys = slices.CompactFunc(res.Keys, func(a, b KeySummary) bool { return a.Key == b.Key })
	return res, nil
}

// scanPage is one SCAN, with the type and TTL of its keys.
func (m *Manager) scanPage(ctx context.Context, pattern, cursor string, count int) (KeysResponse, error) {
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

// MutateKey creates, updates, renames, changes TTL, or modifies collection elements. With req.Expected
// it writes only if the key is still as the caller saw it, and returns a *ConflictError otherwise.
func (m *Manager) MutateKey(ctx context.Context, req MutateKeyRequest) (KeyDetailResponse, error) {
	if req.Key == "" {
		return KeyDetailResponse{}, &BadRequestError{Message: "key must not be empty"}
	}
	req.Op = strings.ToLower(strings.TrimSpace(req.Op))
	if req.Op == "" {
		req.Op = "set"
	}
	req.NewKey = strings.TrimSpace(req.NewKey)
	if req.Op == "xdel" {
		req.Field = strings.TrimSpace(req.Field)
	}
	cmds, err := mutationCommands(req)
	if err != nil {
		return KeyDetailResponse{}, err
	}

	m.mu.Lock()
	defer m.unlock()

	var results []RESPValue
	if req.Expected != nil {
		results, err = m.guardedLocked(ctx, req, cmds)
	} else if len(writtenHashFields(req)) > 0 {
		results, err = m.hashWriteLocked(ctx, req, cmds)
	} else {
		for _, cmd := range cmds {
			var res RESPValue
			if res, err = m.doLocked(ctx, false, cmd...); err != nil {
				break
			}
			results = append(results, res)
		}
	}
	if err != nil {
		return KeyDetailResponse{}, err
	}

	targetKey := req.Key
	if req.Op == "rename" {
		if results[0].Kind == RESPInteger && results[0].Int == 0 {
			return KeyDetailResponse{}, &RedisCommandError{Message: "target key already exists"}
		}
		targetKey = req.NewKey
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

// mutationCommands returns the Redis commands that a request stands for.
func mutationCommands(req MutateKeyRequest) ([][]string, error) {
	bad := func(format string, args ...any) ([][]string, error) {
		return nil, &BadRequestError{Message: fmt.Sprintf(format, args...)}
	}
	one := func(args ...string) ([][]string, error) { return [][]string{args}, nil }

	switch req.Op {
	case "set":
		return setCommands(req)

	case "set_ttl":
		if req.TTL == nil {
			return bad("ttl is required for set_ttl")
		}
		return withTTL(nil, req)

	case "rename":
		if req.NewKey == "" {
			return bad("newKey is required for rename")
		}
		return one("RENAMENX", req.Key, req.NewKey)

	case "hset":
		if req.Field == "" {
			return bad("field is required for hset")
		}
		return one("HSET", req.Key, req.Field, req.Value)

	case "hdel":
		if req.Field == "" {
			return bad("field is required for hdel")
		}
		return one("HDEL", req.Key, req.Field)

	case "rpush":
		return one("RPUSH", req.Key, req.Value)

	case "lpush":
		return one("LPUSH", req.Key, req.Value)

	case "lset":
		return one("LSET", req.Key, strconv.FormatInt(req.Index, 10), req.Value)

	case "lrem_index":
		// Safe Lua-free removal by index via unique tombstone.
		tomb := make([]byte, 16)
		_, _ = rand.Read(tomb)
		marker := "__datacc_del__" + hex.EncodeToString(tomb)
		return [][]string{
			{"LSET", req.Key, strconv.FormatInt(req.Index, 10), marker},
			{"LREM", req.Key, "1", marker},
		}, nil

	case "sadd":
		return one("SADD", req.Key, req.Value)

	case "srem":
		return one("SREM", req.Key, req.Value)

	case "zadd":
		return one("ZADD", req.Key, scoreOrZero(req.Score), req.Value)

	case "zrem":
		return one("ZREM", req.Key, req.Value)

	case "xadd":
		return addToStream(req)

	case "xdel":
		if req.Field == "" {
			return bad("field (entry ID) is required for xdel")
		}
		return one("XDEL", req.Key, req.Field)

	default:
		return bad("unsupported op %q", req.Op)
	}
}

func setCommands(req MutateKeyRequest) ([][]string, error) {
	keyType := strings.ToLower(strings.TrimSpace(req.Type))
	var args []string
	switch keyType {
	case "", "string":
		set := []string{"SET", req.Key, req.Value}
		switch {
		case req.TTL != nil && *req.TTL > 0:
			set = append(set, "EX", strconv.FormatInt(*req.TTL, 10))
		case req.TTL != nil && *req.TTL < 0:
		default:
			// Preserve existing TTL when user edits value without specifying TTL.
			set = append(set, "KEEPTTL")
		}
		return [][]string{set}, nil
	case "hash":
		if len(req.HashEntries) == 0 {
			return nil, &BadRequestError{Message: "hashEntries must not be empty"}
		}
		args = []string{"HSET", req.Key}
		for _, e := range req.HashEntries {
			args = append(args, e.Field, e.Value)
		}
	case "list":
		if len(req.ListItems) == 0 {
			return nil, &BadRequestError{Message: "listItems must not be empty"}
		}
		args = append([]string{"RPUSH", req.Key}, req.ListItems...)
	case "set":
		if len(req.Members) == 0 {
			return nil, &BadRequestError{Message: "members must not be empty"}
		}
		args = append([]string{"SADD", req.Key}, req.Members...)
	case "zset":
		if len(req.ZSetEntries) == 0 {
			return nil, &BadRequestError{Message: "zsetEntries must not be empty"}
		}
		args = []string{"ZADD", req.Key}
		for _, e := range req.ZSetEntries {
			args = append(args, scoreOrZero(e.Score), e.Member)
		}
	case "stream":
		cmds, err := addToStream(req)
		if err != nil {
			return nil, err
		}
		return withTTL(cmds, req)
	default:
		return nil, &BadRequestError{Message: fmt.Sprintf("unsupported key type %q", keyType)}
	}
	return withTTL([][]string{args}, req)
}

// addToStream adds an entry with the ID in Field, or one that Redis makes from the time.
func addToStream(req MutateKeyRequest) ([][]string, error) {
	if len(req.HashEntries) == 0 {
		return nil, &BadRequestError{Message: "hashEntries (field/value pairs) are required for a stream"}
	}
	args := []string{"XADD", req.Key, cmp.Or(strings.TrimSpace(req.Field), "*")}
	for _, e := range req.HashEntries {
		if e.Field == "" {
			return nil, &BadRequestError{Message: "stream field name must not be empty"}
		}
		args = append(args, e.Field, e.Value)
	}
	return [][]string{args}, nil
}

func scoreOrZero(score string) string {
	if score = strings.TrimSpace(score); score == "" {
		return "0"
	}
	return score
}

// withTTL adds the command that sets the request's TTL, if it has one.
func withTTL(cmds [][]string, req MutateKeyRequest) ([][]string, error) {
	switch {
	case req.TTL == nil:
		return cmds, nil
	case *req.TTL < 0:
		return append(cmds, []string{"PERSIST", req.Key}), nil
	case *req.TTL == 0:
		return nil, &BadRequestError{Message: "ttl must be -1 (persist) or > 0 seconds"}
	}
	return append(cmds, []string{"EXPIRE", req.Key, strconv.FormatInt(*req.TTL, 10)}), nil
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
