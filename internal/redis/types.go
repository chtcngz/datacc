package redis

import (
	"errors"

	"datacc/internal/sshtunnel"
)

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

	// PEM texts. An empty CA stands for the system's.
	TLSCA   string `json:"tlsCa,omitempty"`
	TLSCert string `json:"tlsCert,omitempty"`
	TLSKey  string `json:"tlsKey,omitempty"`
	// TLSServerName is the name to expect in the server's certificate if it is not the host.
	TLSServerName string `json:"tlsServerName,omitempty"`
	// UseCurrentTLS fills in the PEM texts that are missing, like UseCurrentPassword.
	UseCurrentTLS bool `json:"useCurrentTls,omitempty"`

	sshtunnel.Config // to reach Host through; prepared by the caller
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
	TLSServerName   string `json:"tlsServerName,omitempty"`
	TLSCustomCA     bool   `json:"tlsCustomCa,omitempty"`   // a CA was given
	TLSClientCert   bool   `json:"tlsClientCert,omitempty"` // a client certificate was given
	ServerVersion   string `json:"serverVersion"`
	DBSize          int64  `json:"dbSize"`
	UsedMemoryHuman string `json:"usedMemoryHuman"`
	sshtunnel.Info
	Databases int `json:"databases"`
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
	Scanned int          `json:"scanned"` // keys that were looked at, about: those that do not match too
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
	Expected    *Expected   `json:"expected,omitempty"`
}

// Expected is what the caller saw before it changed something. A field, element or member that a change
// replaces or deletes must still be there; one that it adds needs Absent.
type Expected struct {
	// Type is the key's type; "none" means that there was no such key.
	Type string `json:"type"`
	// Value is what the change replaces or deletes: the string, the hash field's or list element's
	// value, or the score of the member.
	Value *string `json:"value,omitempty"`
	// Absent means that the hash field or the member did not exist.
	Absent bool `json:"absent,omitempty"`
}

// Reasons of a ConflictError.
const (
	ConflictKeyGone       = "key_gone"       // the key was deleted or has expired
	ConflictKeyExists     = "key_exists"     // somebody else created the key
	ConflictType          = "type"           // the key is of another type now
	ConflictChanged       = "changed"        // the value is another one now
	ConflictElementGone   = "element_gone"   // the field, element, member or entry was deleted
	ConflictElementExists = "element_exists" // the field or member exists already
	ConflictBusy          = "busy"           // the key changes too often to be checked
)

// ConflictError says that nothing was written because the key is not as expected (mapped to HTTP 409 CONFLICT).
type ConflictError struct {
	Reason  string
	Current *string // the value that is there now, if it can be shown whole
	Message string
}

func (e *ConflictError) Error() string { return e.Message }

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
