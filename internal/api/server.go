package api

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"strings"
	"sync"

	"datacc/internal/db"
	"datacc/internal/kafka"
	"datacc/internal/natsstudio"
	"datacc/internal/redis"
	"datacc/internal/sshtunnel"
)

const (
	statusClientClosedRequest = 499
	maxRequestBodyBytes       = 10 << 20 // 10 MiB
)

// DB defines the database operations used by the HTTP API handlers.
type DB interface {
	IsConnected() bool
	IsAutoConnected() bool
	SessionInfo() db.SessionInfo
	Connect(ctx context.Context, params db.ConnectParams) (db.SessionInfo, error)
	TestConnection(ctx context.Context, params db.ConnectParams) (db.TestConnectionResult, error)
	// InDatabase is the session of a database on the connected server ("": the connected one).
	InDatabase(ctx context.Context, name string) (db.Session, error)
	Cancel(ctx context.Context, queryID string) (bool, error)
	QueryStatus(queryID string) db.QueryStatus
	CloseConsole(id string)
	// Activity and StopBackend are about the whole server, not one database.
	Activity(ctx context.Context) (db.Activity, error)
	StopBackend(ctx context.Context, req db.StopRequest) (bool, error)
}

// RedisDB defines the Redis operations used by the HTTP API handlers.
type RedisDB interface {
	IsConnected() bool
	IsAutoConnected() bool
	SessionInfo() redis.SessionInfo
	Connect(ctx context.Context, params redis.ConnectParams) (redis.SessionInfo, error)
	TestConnection(ctx context.Context, params redis.ConnectParams) (redis.TestConnectionResult, error)
	SelectDB(ctx context.Context, dbIndex int) (redis.SessionInfo, error)
	ScanKeys(ctx context.Context, pattern, cursor string, count int) (redis.KeysResponse, error)
	GetKey(ctx context.Context, key string) (redis.KeyDetailResponse, error)
	MutateKey(ctx context.Context, req redis.MutateKeyRequest) (redis.KeyDetailResponse, error)
	DeleteKeys(ctx context.Context, keys []string) (int64, error)
	DeleteByRegex(ctx context.Context, req redis.DeleteByRegexRequest) (redis.DeleteByRegexResponse, error)
	ExecuteCommand(ctx context.Context, rawCommand string, explicitArgs []string) (redis.CommandResponse, error)
	GetInfo(ctx context.Context) (redis.InfoResponse, error)
	SlowLog(ctx context.Context, count int) (redis.SlowLogResponse, error)
	FindKeys(ctx context.Context, text, cursor string) (redis.KeysResponse, error)
	MemoryUsage(ctx context.Context, pattern, cursor string) (redis.MemoryPage, error)
	Subscribe(ctx context.Context, req redis.SubscribeRequest, emit func(redis.PubSubBatch) error) error
	Monitor(ctx context.Context, req redis.MonitorRequest, emit func(redis.MonitorBatch) error) error
	Publish(ctx context.Context, channel, message string) (int64, error)
	PubSubChannels(ctx context.Context) (redis.PubSubChannelsResponse, error)
	ResetSlowLog(ctx context.Context) error
	SetSlowLogThreshold(ctx context.Context, us int64) error
}

// NATSServer is the connection to a NATS and the operations of its screen.
type NATSServer interface {
	Info() natsstudio.Info
	Connect(natsstudio.Params) (natsstudio.Info, error)
	Open(write *bool) (natsstudio.Connection, error)
	Disconnect() natsstudio.Info
	// StreamNames is for the search: it leaves the screen's operations alone.
	StreamNames(ctx context.Context) ([]string, error)
	Session() *natsstudio.Manager
}

// KafkaCluster is the connection to a Kafka and the answers its screen asks for.
type KafkaCluster interface {
	Info() kafka.Info
	Connect(ctx context.Context, params kafka.Params) (kafka.Info, error)
	Close()
	// Serve answers a request for path, such as /records.
	Serve(w http.ResponseWriter, r *http.Request, path string)
}

// Config configures the HTTP API server.
type Config struct {
	AuthToken string
	// AllowedHosts are the names datacc may be opened by without an AuthToken, beside those that are its own
	// anyway (see ownName).
	AllowedHosts []string
	DefaultTheme string
	// DefaultEngine is the engine the UI opens with where several are connected: postgres, redis, kafka, nats, or http for the API client;
	// anything else leaves the choice to the UI.
	DefaultEngine string
	Version       string
	DistFS        fs.FS
	Redis         RedisDB
	Kafka         KafkaCluster
	NATS          NATSServer
	// NoHTTPClient turns the API client off, with which datacc sends requests to any address.
	NoHTTPClient bool
	// Keep holds connections, open tabs and requests from one run to the next. nil: nothing is kept.
	Keep Keeper
	// Quit ends the program, where the page may do so. nil: it may not.
	Quit func()
}

// Server serves the datacc JSON API and embedded SPA assets.
type Server struct {
	db            DB
	redis         RedisDB
	kafka         KafkaCluster
	nats          NATSServer
	noHTTPClient  bool
	httpStore     httpStore
	authToken     string
	allowedHosts  []string
	defaultTheme  string
	defaultEngine string
	version       string
	distFS        fs.FS
	indexHTML     []byte
	workspace     workspaceStore
	keep          Keeper
	keepMu        sync.Mutex // for the list of connections
	quit          func()
}

// ErrorResponse matches the standard API error envelope in SPEC.md Section 5.
type ErrorResponse struct {
	Error ErrorDetail `json:"error"`
}

// ErrorDetail carries structured error fields.
type ErrorDetail struct {
	Code     string `json:"code"`
	Message  string `json:"message"`
	SQLState string `json:"sqlState,omitempty"`
	Detail   string `json:"detail,omitempty"`
	Hint     string `json:"hint,omitempty"`
	Position int32  `json:"position,omitempty"`
	TxStatus string `json:"txStatus,omitempty"` // of the console, see db.QueryResponse

	Conflict *RedisConflict `json:"conflict,omitempty"`
	// HostKey is what to ask the user about an SSH server.
	HostKey *sshtunnel.HostKeyError `json:"hostKey,omitempty"`
}

// RedisConflict says why a Redis change was not written; see redis.ConflictError.
type RedisConflict struct {
	Reason  string  `json:"reason"`
	Current *string `json:"current,omitempty"`
}

// NewServer constructs a Server. If cfg.DistFS is nil, the embedded dist/ FS is used.
func NewServer(database DB, cfg Config) (*Server, error) {
	theme := normalizeTheme(cfg.DefaultTheme)
	dist := cfg.DistFS
	if dist == nil {
		var err error
		dist, err = DistFS()
		if err != nil {
			return nil, err
		}
	}
	indexHTML, err := fs.ReadFile(dist, "index.html")
	if err != nil {
		return nil, err
	}
	version := strings.TrimSpace(cfg.Version)
	if version == "" {
		version = "dev"
	}
	s := &Server{
		db:            database,
		redis:         cfg.Redis,
		kafka:         cfg.Kafka,
		nats:          cfg.NATS,
		noHTTPClient:  cfg.NoHTTPClient,
		authToken:     cfg.AuthToken,
		allowedHosts:  allowedNames(cfg.AllowedHosts),
		defaultTheme:  theme,
		defaultEngine: normalizeEngine(cfg.DefaultEngine),
		version:       version,
		distFS:        dist,
		indexHTML:     indexHTML,
		keep:          cfg.Keep,
		quit:          cfg.Quit,
	}
	if s.keep != nil {
		s.httpStore.data = s.keep.Get(keptHTTP)
		s.workspace.keep = s.keep
		s.workspace.restore()
		keepHostKeys(s.keep)
	}
	return s, nil
}

// Handler returns the root subpath-tolerant http.Handler.
func (s *Server) Handler() http.Handler {
	return http.HandlerFunc(s.serveHTTP)
}

func (s *Server) serveHTTP(w http.ResponseWriter, r *http.Request) {
	rawPath := r.URL.Path

	if s.authToken == "" {
		if !strings.HasSuffix(rawPath, "/api/health") && !s.hostAllowed(r) {
			writeError(w, http.StatusForbidden, ErrorDetail{
				Code:    "FORBIDDEN",
				Message: "datacc is not opened by this name. Set AUTH_TOKEN, or name it in ALLOWED_HOSTS",
			})
			return
		}
		w.Header().Set("Content-Security-Policy", s.framing())
	}

	// 1. Subpath-tolerant API routing: normalize from first "/api/" segment.
	if idx := strings.Index(rawPath, "/api/"); idx >= 0 {
		apiPath := rawPath[idx:]
		s.serveAPI(w, r, apiPath)
		return
	}

	// 2. Subpath-tolerant asset serving: normalize from first "/assets/" segment.
	if idx := strings.Index(rawPath, "/assets/"); idx >= 0 {
		assetRel := strings.TrimPrefix(rawPath[idx:], "/")
		s.serveAsset(w, r, assetRel)
		return
	}

	// 3. The Kafka and NATS screens are pages of their own, shown in a frame.
	if idx := strings.LastIndex(rawPath, "/panels/"); idx >= 0 {
		s.servePanel(w, r, rawPath[idx:])
		return
	}

	// 4. Static files or SPA index.html fallback (never 301 redirect via http.FileServer).
	s.serveStaticOrIndex(w, r, rawPath)
}

func (s *Server) serveAPI(w http.ResponseWriter, r *http.Request, apiPath string) {
	// Health endpoint is always public and never blocked by auth or DB I/O.
	if apiPath == "/api/health" {
		if r.Method != http.MethodGet {
			writeError(w, http.StatusMethodNotAllowed, ErrorDetail{
				Code:    "BAD_REQUEST",
				Message: "method not allowed",
			})
			return
		}
		s.handleHealth(w, r)
		return
	}

	// Enforce cookie-less AUTH_TOKEN for all other /api/* endpoints when configured.
	if s.authToken != "" && !s.authorize(r) {
		writeError(w, http.StatusUnauthorized, ErrorDetail{
			Code:    "UNAUTHORIZED",
			Message: "missing or invalid authentication token",
		})
		return
	}

	if s.authToken == "" && !s.fromOwnPage(r) {
		writeError(w, http.StatusForbidden, ErrorDetail{
			Code:    "FORBIDDEN",
			Message: "only datacc's own page may use its API without a token",
		})
		return
	}

	if rest, ok := strings.CutPrefix(apiPath, "/api/kafka/"); ok {
		s.serveKafka(w, r, rest)
		return
	}
	if rest, ok := strings.CutPrefix(apiPath, "/api/http/"); ok {
		s.serveHTTPClient(w, r, rest)
		return
	}
	if rest, ok := strings.CutPrefix(apiPath, "/api/nats/"); ok {
		s.serveNATS(w, r, rest)
		return
	}

	if rest, ok := strings.CutPrefix(apiPath, "/api/keep"); ok && (rest == "" || rest[0] == '/') {
		s.serveKeep(w, r, strings.TrimPrefix(rest, "/"))
		return
	}

	switch apiPath {
	case "/api/app/quit":
		if s.quit == nil || r.Method != http.MethodPost {
			writeError(w, http.StatusNotFound, ErrorDetail{Code: "BAD_REQUEST", Message: "not found"})
			return
		}
		w.WriteHeader(http.StatusNoContent)
		s.quit()
	case "/api/session":
		if r.Method != http.MethodGet {
			writeMethodNotAllowed(w)
			return
		}
		s.handleSession(w, r)
	case "/api/session/connect":
		if r.Method != http.MethodPost {
			writeMethodNotAllowed(w)
			return
		}
		s.handleConnect(w, r)
	case "/api/session/test":
		if r.Method != http.MethodPost {
			writeMethodNotAllowed(w)
			return
		}
		s.handleTestConnection(w, r)
	case "/api/workspace":
		s.handleWorkspace(w, r)
	case "/api/schema":
		if r.Method != http.MethodGet {
			writeMethodNotAllowed(w)
			return
		}
		s.handleSchema(w, r)
	case "/api/table/ddl":
		if r.Method != http.MethodGet {
			writeMethodNotAllowed(w)
			return
		}
		s.handleTableDDL(w, r)
	case "/api/activity":
		if r.Method != http.MethodGet {
			writeMethodNotAllowed(w)
			return
		}
		s.handleActivity(w, r)
	case "/api/activity/stop":
		if r.Method != http.MethodPost {
			writeMethodNotAllowed(w)
			return
		}
		s.handleStopBackend(w, r)
	case "/api/sizes":
		if r.Method != http.MethodGet {
			writeMethodNotAllowed(w)
			return
		}
		s.handleSizes(w, r)
	case "/api/query":
		if r.Method != http.MethodPost {
			writeMethodNotAllowed(w)
			return
		}
		s.handleQuery(w, r)
	case "/api/data/mutate":
		if r.Method != http.MethodPost {
			writeMethodNotAllowed(w)
			return
		}
		s.handleMutate(w, r)
	case "/api/import":
		if r.Method != http.MethodPost {
			writeMethodNotAllowed(w)
			return
		}
		s.handleImport(w, r)
	case "/api/export":
		if r.Method != http.MethodPost {
			writeMethodNotAllowed(w)
			return
		}
		s.handleExport(w, r)
	case "/api/xlsx":
		if r.Method != http.MethodPost {
			writeMethodNotAllowed(w)
			return
		}
		s.handleXLSX(w, r)
	case "/api/redis/session":
		if r.Method != http.MethodGet {
			writeMethodNotAllowed(w)
			return
		}
		s.handleRedisSession(w, r)
	case "/api/redis/session/connect":
		if r.Method != http.MethodPost {
			writeMethodNotAllowed(w)
			return
		}
		s.handleRedisConnect(w, r)
	case "/api/redis/session/test":
		if r.Method != http.MethodPost {
			writeMethodNotAllowed(w)
			return
		}
		s.handleRedisTestConnection(w, r)
	case "/api/redis/db":
		if r.Method != http.MethodPost {
			writeMethodNotAllowed(w)
			return
		}
		s.handleRedisSelectDB(w, r)
	case "/api/redis/keys":
		if r.Method != http.MethodGet {
			writeMethodNotAllowed(w)
			return
		}
		s.handleRedisKeys(w, r)
	case "/api/redis/keys/delete-regex":
		if r.Method != http.MethodPost {
			writeMethodNotAllowed(w)
			return
		}
		s.handleRedisDeleteByRegex(w, r)
	case "/api/redis/key":
		switch r.Method {
		case http.MethodGet:
			s.handleRedisGetKey(w, r)
		case http.MethodPut, http.MethodPost:
			s.handleRedisMutateKey(w, r)
		case http.MethodDelete:
			s.handleRedisDeleteKeys(w, r)
		default:
			writeMethodNotAllowed(w)
		}
	case "/api/redis/command":
		if r.Method != http.MethodPost {
			writeMethodNotAllowed(w)
			return
		}
		s.handleRedisCommand(w, r)
	case "/api/redis/info":
		if r.Method != http.MethodGet {
			writeMethodNotAllowed(w)
			return
		}
		s.handleRedisInfo(w, r)
	case "/api/redis/find":
		if r.Method != http.MethodGet {
			writeMethodNotAllowed(w)
			return
		}
		s.handleRedisFind(w, r)
	case "/api/redis/memory":
		if r.Method != http.MethodGet {
			writeMethodNotAllowed(w)
			return
		}
		s.handleRedisMemory(w, r)
	case "/api/redis/monitor":
		if r.Method != http.MethodPost {
			writeMethodNotAllowed(w)
			return
		}
		s.handleRedisMonitor(w, r)
	case "/api/redis/pubsub/subscribe":
		if r.Method != http.MethodPost {
			writeMethodNotAllowed(w)
			return
		}
		s.handleRedisSubscribe(w, r)
	case "/api/redis/pubsub/publish":
		if r.Method != http.MethodPost {
			writeMethodNotAllowed(w)
			return
		}
		s.handleRedisPublish(w, r)
	case "/api/redis/pubsub/channels":
		if r.Method != http.MethodGet {
			writeMethodNotAllowed(w)
			return
		}
		s.handleRedisPubSubChannels(w, r)
	case "/api/redis/slowlog":
		switch r.Method {
		case http.MethodGet, http.MethodPut, http.MethodDelete:
			s.handleRedisSlowLog(w, r)
		default:
			writeMethodNotAllowed(w)
		}
	default:
		if queryID, ok := matchCancelPath(apiPath); ok {
			if r.Method != http.MethodPost {
				writeMethodNotAllowed(w)
				return
			}
			s.handleCancelQuery(w, r, queryID)
			return
		}
		if queryID, ok := matchIDPath(apiPath, "/api/query/", ""); ok {
			if r.Method != http.MethodGet {
				writeMethodNotAllowed(w)
				return
			}
			s.handleQueryStatus(w, queryID)
			return
		}
		if consoleID, ok := matchCloseConsolePath(apiPath); ok {
			if r.Method != http.MethodPost {
				writeMethodNotAllowed(w)
				return
			}
			s.handleCloseConsole(w, consoleID)
			return
		}
		writeError(w, http.StatusNotFound, ErrorDetail{
			Code:    "BAD_REQUEST",
			Message: "API endpoint not found",
		})
	}
}

func matchCancelPath(apiPath string) (string, bool) {
	return matchIDPath(apiPath, "/api/query/", "/cancel")
}

func matchCloseConsolePath(apiPath string) (string, bool) {
	return matchIDPath(apiPath, "/api/console/", "/close")
}

func matchIDPath(apiPath, prefix, suffix string) (string, bool) {
	if !strings.HasPrefix(apiPath, prefix) || !strings.HasSuffix(apiPath, suffix) {
		return "", false
	}
	id := strings.TrimSuffix(strings.TrimPrefix(apiPath, prefix), suffix)
	if id == "" || strings.Contains(id, "/") {
		return "", false
	}
	return id, true
}

func (s *Server) authorize(r *http.Request) bool {
	provided := r.Header.Get("X-Auth-Token")
	if provided == "" {
		provided = r.URL.Query().Get("token")
	}
	if provided == "" {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(provided), []byte(s.authToken)) == 1
}

func (s *Server) serveAsset(w http.ResponseWriter, r *http.Request, assetRel string) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	clean := path.Clean("/" + assetRel)
	clean = strings.TrimPrefix(clean, "/")
	if !strings.HasPrefix(clean, "assets/") || strings.Contains(clean, "..") {
		http.NotFound(w, r)
		return
	}
	data, err := fs.ReadFile(s.distFS, clean)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			http.NotFound(w, r)
			return
		}
		http.Error(w, "internal error", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", contentTypeForPath(clean))
	w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	w.WriteHeader(http.StatusOK)
	if r.Method == http.MethodGet {
		_, _ = w.Write(data)
	}
}

// servePanel serves a file of web/public/panels. Its names carry no hash, so browsers ask again.
func (s *Server) servePanel(w http.ResponseWriter, r *http.Request, panelPath string) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	name := strings.TrimPrefix(path.Clean(panelPath), "/")
	data, err := fs.ReadFile(s.distFS, name)
	if err != nil || !strings.HasPrefix(name, "panels/") {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", contentTypeForPath(name))
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Referrer-Policy", "no-referrer")
	policy := "default-src 'self'; object-src 'none'; base-uri 'none'"
	if s.authToken == "" {
		policy += "; " + s.framing()
	}
	w.Header().Set("Content-Security-Policy", policy)
	w.WriteHeader(http.StatusOK)
	if r.Method == http.MethodGet {
		_, _ = w.Write(data)
	}
}

func (s *Server) serveStaticOrIndex(w http.ResponseWriter, r *http.Request, rawPath string) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}

	// Serve direct non-HTML root files (e.g. favicon.svg) if present in dist/.
	clean := path.Clean("/" + rawPath)
	base := path.Base(clean)
	if base != "" && base != "/" && base != "." && base != "index.html" && strings.Contains(base, ".") {
		if data, err := fs.ReadFile(s.distFS, base); err == nil {
			w.Header().Set("Content-Type", contentTypeForPath(base))
			w.Header().Set("Cache-Control", "public, max-age=3600")
			w.WriteHeader(http.StatusOK)
			if r.Method == http.MethodGet {
				_, _ = w.Write(data)
			}
			return
		}
	}

	// Serve index.html directly with no 301 redirect and no X-Frame-Options. Frames: see serveHTTP.
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.WriteHeader(http.StatusOK)
	if r.Method == http.MethodGet {
		_, _ = w.Write(s.indexHTML)
	}
}

func contentTypeForPath(p string) string {
	ext := strings.ToLower(path.Ext(p))
	switch ext {
	case ".js", ".mjs":
		return "application/javascript; charset=utf-8"
	case ".css":
		return "text/css; charset=utf-8"
	case ".html":
		return "text/html; charset=utf-8"
	case ".json":
		return "application/json; charset=utf-8"
	case ".svg":
		return "image/svg+xml"
	case ".png":
		return "image/png"
	case ".ico":
		return "image/x-icon"
	case ".woff2":
		return "font/woff2"
	case ".woff":
		return "font/woff"
	case ".map":
		return "application/json; charset=utf-8"
	}
	if ct := mime.TypeByExtension(ext); ct != "" {
		return ct
	}
	return "application/octet-stream"
}

func normalizeTheme(t string) string {
	switch strings.ToLower(strings.TrimSpace(t)) {
	case "light":
		return "light"
	default:
		return "dark"
	}
}

// normalizeEngine is "" for a name that is no engine's.
func normalizeEngine(e string) string {
	switch e = strings.ToLower(strings.TrimSpace(e)); e {
	case "postgres", "redis", "kafka", "nats", "http":
		return e
	default:
		return ""
	}
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeError(w http.ResponseWriter, status int, detail ErrorDetail) {
	writeJSON(w, status, ErrorResponse{Error: detail})
}

func writeMethodNotAllowed(w http.ResponseWriter) {
	writeError(w, http.StatusMethodNotAllowed, ErrorDetail{
		Code:    "BAD_REQUEST",
		Message: "method not allowed",
	})
}
