package redis

import "errors"

var (
	// ErrNotConnected is returned when no Redis connection is active.
	ErrNotConnected = errors.New("not connected to Redis")
	// ErrKeyNotFound is returned when inspecting or mutating a missing key.
	ErrKeyNotFound = errors.New("key not found")
)

// BadRequestError signals invalid client input (mapped to HTTP 400 BAD_REQUEST).
type BadRequestError struct {
	Message string
}

func (e *BadRequestError) Error() string { return e.Message }

// RedisCommandError signals an error returned by the Redis server (mapped to HTTP 400 REDIS_ERROR).
type RedisCommandError struct {
	Message string
}

func (e *RedisCommandError) Error() string { return e.Message }

// ConnectParams holds in-memory Redis connection parameters.
type ConnectParams struct {
	Host               string `json:"host"`
	Port               int    `json:"port"`
	Username           string `json:"username"`
	Password           string `json:"password"`
	UseCurrentPassword bool   `json:"useCurrentPassword,omitempty"`
	DB                 int    `json:"db"`
	TLS                bool   `json:"tls"`
}

// TestConnectionResult is returned by POST /api/redis/session/test.
type TestConnectionResult struct {
	OK            bool    `json:"ok"`
	ServerVersion string  `json:"serverVersion,omitempty"`
	DurationMs    float64 `json:"durationMs"`
}

// DeleteByRegexRequest describes a production-safe SCAN + regexp dry-run or UNLINK bulk deletion.
type DeleteByRegexRequest struct {
	Regex           string `json:"regex"`
	ScanPattern     string `json:"scanPattern,omitempty"`
	CaseInsensitive bool   `json:"caseInsensitive,omitempty"`
	DryRun          bool   `json:"dryRun"`
	MaxKeys         int    `json:"maxKeys,omitempty"`
}

// DeleteByRegexResponse is returned by POST /api/redis/keys/delete-regex.
type DeleteByRegexResponse struct {
	Regex        string       `json:"regex"`
	ScanPattern  string       `json:"scanPattern"`
	DryRun       bool         `json:"dryRun"`
	ScannedCount int          `json:"scannedCount"`
	MatchedCount int          `json:"matchedCount"`
	DeletedCount int64        `json:"deletedCount"`
	Truncated    bool         `json:"truncated"`
	SampleKeys   []KeySummary `json:"sampleKeys"`
	DBSize       int64        `json:"dbSize"`
	DurationMs   float64      `json:"durationMs"`
}

// SessionInfo describes the active Redis connection and lightweight server stats.
type SessionInfo struct {
	Connected       bool   `json:"connected"`
	AutoConnected   bool   `json:"autoConnected"`
	Host            string `json:"host"`
	Port            int    `json:"port"`
	DB              int    `json:"db"`
	Username        string `json:"username"`
	TLS             bool   `json:"tls"`
	ServerVersion   string `json:"serverVersion"`
	DBSize          int64  `json:"dbSize"`
	UsedMemoryHuman string `json:"usedMemoryHuman"`
	Databases       int    `json:"databases"`
}

// KeySummary carries lightweight metadata returned by SCAN.
type KeySummary struct {
	Key  string `json:"key"`
	Type string `json:"type"`
	TTL  int64  `json:"ttl"`
}

// KeysResponse is returned by GET /api/redis/keys.
type KeysResponse struct {
	Cursor  string       `json:"cursor"`
	HasMore bool         `json:"hasMore"`
	DB      int          `json:"db"`
	DBSize  int64        `json:"dbSize"`
	Keys    []KeySummary `json:"keys"`
}

// HashEntry represents a single field/value pair in a Redis hash.
type HashEntry struct {
	Field string `json:"field"`
	Value string `json:"value"`
}

// ListEntry represents a single indexed item in a Redis list.
type ListEntry struct {
	Index int64  `json:"index"`
	Value string `json:"value"`
}

// ZSetEntry represents a single scored member in a Redis sorted set.
type ZSetEntry struct {
	Member string `json:"member"`
	Score  string `json:"score"`
}

// StreamEntry represents a single entry in a Redis stream.
type StreamEntry struct {
	ID     string            `json:"id"`
	Fields map[string]string `json:"fields"`
}

// KeyDetailResponse is returned by GET /api/redis/key and PUT /api/redis/key.
type KeyDetailResponse struct {
	Key           string        `json:"key"`
	Type          string        `json:"type"`
	TTL           int64         `json:"ttl"`
	Encoding      string        `json:"encoding"`
	Size          int64         `json:"size"`
	Truncated     bool          `json:"truncated"`
	StringValue   *string       `json:"stringValue,omitempty"`
	IsBinary      bool          `json:"isBinary,omitempty"`
	HashEntries   []HashEntry   `json:"hashEntries,omitempty"`
	ListEntries   []ListEntry   `json:"listEntries,omitempty"`
	SetMembers    []string      `json:"setMembers,omitempty"`
	ZSetEntries   []ZSetEntry   `json:"zsetEntries,omitempty"`
	StreamEntries []StreamEntry `json:"streamEntries,omitempty"`
}

// MutateKeyRequest describes a key creation, update, TTL change, rename, or collection mutation.
type MutateKeyRequest struct {
	Key         string      `json:"key"`
	Type        string      `json:"type"`
	TTL         *int64      `json:"ttl,omitempty"`
	Op          string      `json:"op"`
	Value       string      `json:"value"`
	Field       string      `json:"field"`
	NewKey      string      `json:"newKey"`
	Index       int64       `json:"index"`
	Score       string      `json:"score"`
	Members     []string    `json:"members,omitempty"`
	HashEntries []HashEntry `json:"hashEntries,omitempty"`
	ZSetEntries []ZSetEntry `json:"zsetEntries,omitempty"`
	ListItems   []string    `json:"listItems,omitempty"`
}

// CommandResponse is returned by POST /api/redis/command.
type CommandResponse struct {
	Args       []string `json:"args"`
	ResultType string   `json:"resultType"`
	Result     any      `json:"result"`
	Formatted  string   `json:"formatted"`
	DurationMs float64  `json:"durationMs"`
	// DB is the logical database the console is on after the command.
	DB int `json:"db"`
}

// InfoResponse is returned by GET /api/redis/info.
type InfoResponse struct {
	Sections map[string]map[string]string `json:"sections"`
	Raw      string                       `json:"raw"`
}
