package db

import (
	"errors"

	"datacc/internal/sshtunnel"
)

const (
	// DefaultQueryLimit is applied when limit is omitted or <= 0.
	DefaultQueryLimit = 500
	// MaxQueryLimit caps the maximum number of rows returned per query.
	MaxQueryLimit = 10000
	// MaxSafeInteger matches JS Number.MAX_SAFE_INTEGER (2^53 - 1).
	MaxSafeInteger int64 = 9007199254740991
	// MinSafeInteger matches JS Number.MIN_SAFE_INTEGER (-(2^53 - 1)).
	MinSafeInteger int64 = -9007199254740991
	// DefaultExportLimit is applied when export limit is omitted or <= 0.
	DefaultExportLimit = 50000
	// MaxExportLimit caps the maximum number of rows streamed by /api/export.
	MaxExportLimit = 100000
)

var (
	// ErrNotConnected indicates no database connection pool is configured.
	ErrNotConnected = errors.New("not connected to PostgreSQL")
	// ErrQueryCancelled indicates a running query was cancelled.
	ErrQueryCancelled = errors.New("query cancelled")
	// ErrRowConflict indicates a DELETE or UPDATE affected 0 rows for the supplied primary key.
	ErrRowConflict = errors.New("target row no longer matches primary key")
)

// BadRequestError represents a client validation error (HTTP 400 BAD_REQUEST).
type BadRequestError struct {
	Message string
}

func (e *BadRequestError) Error() string {
	return e.Message
}

// ConnectParams holds in-memory PostgreSQL connection parameters.
// Credentials are never persisted to disk.
type ConnectParams struct {
	Host               string `json:"host"`
	Port               int    `json:"port"`
	User               string `json:"user"`
	Password           string `json:"password"`
	UseCurrentPassword bool   `json:"useCurrentPassword,omitempty"`
	Database           string `json:"database"`
	SSLMode            string `json:"sslMode"`
	Limits             Limits `json:"limits"`

	sshtunnel.Config // to reach Host through; prepared by the caller
}

// TestConnectionResult is returned by POST /api/session/test.
type TestConnectionResult struct {
	OK            bool    `json:"ok"`
	ServerVersion string  `json:"serverVersion,omitempty"`
	DurationMs    float64 `json:"durationMs"`
}

// SessionInfo matches the GET /api/session contract (without defaultTheme, added by API layer).
type SessionInfo struct {
	Connected     bool   `json:"connected"`
	AutoConnected bool   `json:"autoConnected"`
	Host          string `json:"host"`
	Port          int    `json:"port"`
	Database      string `json:"database"`
	User          string `json:"user"`
	SSLMode       string `json:"sslMode"`
	ServerVersion string `json:"serverVersion"`
	Limits        Limits `json:"limits"`

	sshtunnel.Info
}

// SchemaResponse matches GET /api/schema.
type SchemaResponse struct {
	Database       string         `json:"database"`
	ServerVersion  string         `json:"serverVersion"`
	TotalDatabases int            `json:"totalDatabases,omitempty"`
	Databases      []DatabaseInfo `json:"databases"`
	Schemas        []SchemaInfo   `json:"schemas"`
}

// DatabaseInfo is a database of the connected server.
type DatabaseInfo struct {
	Name string `json:"name"`
	// Connectable is false where the database takes no connections or the user may not open one.
	Connectable bool `json:"connectable"`
}

// SequenceInfo describes a PostgreSQL sequence in a schema.
type SequenceInfo struct {
	Name     string `json:"name"`
	DataType string `json:"dataType,omitempty"`
}

// KeyInfo describes a primary, unique, or foreign key constraint on a table.
type KeyInfo struct {
	Name       string   `json:"name"`
	Type       string   `json:"type"` // "primary", "unique", or "foreign"
	Columns    []string `json:"columns"`
	Definition string   `json:"definition"`
	// References is what a foreign key points to.
	References *KeyTarget `json:"references,omitempty"`
}

// KeyTarget is the referenced side of a foreign key; Columns match the key's in order.
type KeyTarget struct {
	Schema  string   `json:"schema"`
	Table   string   `json:"table"`
	Columns []string `json:"columns"`
}

// SchemaInfo describes a PostgreSQL namespace.
type SchemaInfo struct {
	Name      string         `json:"name"`
	IsSystem  bool           `json:"isSystem"`
	Tables    []TableInfo    `json:"tables"`
	Sequences []SequenceInfo `json:"sequences,omitempty"`
	Routines  []RoutineInfo  `json:"routines,omitempty"`
	Types     []TypeObject   `json:"types,omitempty"`
}

// RoutineInfo describes a function, procedure or aggregate.
type RoutineInfo struct {
	// OID tells overloads apart.
	OID       uint32 `json:"oid"`
	Name      string `json:"name"`
	Kind      string `json:"kind"` // "function", "procedure" or "aggregate"
	Arguments string `json:"arguments"`
	Returns   string `json:"returns,omitempty"`
}

// TypeObject describes a type made with CREATE TYPE or CREATE DOMAIN.
type TypeObject struct {
	Name       string `json:"name"`
	Kind       string `json:"kind"` // "enum", "domain", "range" or "composite"
	Definition string `json:"definition"`
}

// TriggerInfo describes a trigger on a relation.
type TriggerInfo struct {
	Name       string `json:"name"`
	Enabled    bool   `json:"enabled"`
	Definition string `json:"definition"`
}

// TableInfo describes a table, view, materialized view, or foreign table.
type TableInfo struct {
	Name          string        `json:"name"`
	Kind          string        `json:"kind"`
	EstimatedRows *int64        `json:"estimatedRows"`
	PrimaryKey    []string      `json:"primaryKey"`
	Columns       []ColumnInfo  `json:"columns"`
	Keys          []KeyInfo     `json:"keys,omitempty"`
	Indexes       []IndexInfo   `json:"indexes"`
	Triggers      []TriggerInfo `json:"triggers,omitempty"`
	// Locked: somebody holds or waits for an exclusive lock. Column defaults and index definitions are
	// missing then, because reading them waits for that lock.
	Locked bool `json:"locked,omitempty"`
}

// ColumnInfo describes a column of a relation.
type ColumnInfo struct {
	Name         string  `json:"name"`
	Type         string  `json:"type"`
	Nullable     bool    `json:"nullable"`
	Default      *string `json:"default"`
	IsPrimaryKey bool    `json:"isPrimaryKey"`
}

// IndexInfo describes an index on a relation.
type IndexInfo struct {
	Name       string   `json:"name"`
	Primary    bool     `json:"primary"`
	Unique     bool     `json:"unique"`
	Method     string   `json:"method"`
	Columns    []string `json:"columns"`
	Definition string   `json:"definition"`
}

// QueryColumn describes a result column returned by POST /api/query.
type QueryColumn struct {
	Name     string `json:"name"`
	DataType string `json:"dataType"`
	TypeOID  uint32 `json:"typeOid"`
	Editable bool   `json:"editable"`
	// Source is the table column the values come from; nil for an expression.
	Source *ColumnSource `json:"source,omitempty"`
}

// ColumnSource names a column of the result's Table, or of one of its Tables.
type ColumnSource struct {
	Table  int    `json:"table"` // index in Tables; 0 where there is only Table
	Column string `json:"column"`
}

// TableColumnMeta describes column constraints/defaults for an editable source table.
type TableColumnMeta struct {
	Name         string  `json:"name"`
	Type         string  `json:"type"`
	Nullable     bool    `json:"nullable"`
	HasDefault   bool    `json:"hasDefault"`
	Default      *string `json:"default"`
	IsPrimaryKey bool    `json:"isPrimaryKey"`
}

// ResultTableMeta describes source table editability metadata returned with POST /api/query.
type ResultTableMeta struct {
	Schema         string            `json:"schema"`
	Name           string            `json:"name"`
	Editable       bool              `json:"editable"`
	ReadOnlyReason *string           `json:"readOnlyReason"`
	PrimaryKey     []string          `json:"primaryKey"`
	Columns        []TableColumnMeta `json:"columns"`
	ForeignKeys    []TableRelation   `json:"foreignKeys"`
	ReferencedBy   []TableRelation   `json:"referencedBy"`
}

// ResultSet is what one statement returned.
type ResultSet struct {
	Columns []QueryColumn    `json:"columns"`
	Table   *ResultTableMeta `json:"table"`
	// Tables are those of a join, where Table is nil.
	Tables    []ResultTableMeta `json:"tables,omitempty"`
	Rows      [][]any           `json:"rows"`
	RowCount  int               `json:"rowCount"`
	Truncated bool              `json:"truncated"`
	// SizeCapped says that the rows end because of maxResultBytes, not of the limit.
	SizeCapped   bool   `json:"sizeCapped,omitempty"`
	CommandTag   string `json:"commandTag"`
	AffectedRows *int64 `json:"affectedRows"`
}

// QueryResponse matches the POST /api/query response body. The ResultSet is the first statement's.
type QueryResponse struct {
	QueryID string `json:"queryId"`
	ResultSet
	// MoreResults are those of the statements after the first, in order.
	MoreResults []ResultSet `json:"moreResults,omitempty"`
	Limit       int         `json:"limit"`
	DurationMs  float64     `json:"durationMs"`
	// QueuedMs is how long the query waited for others to end before it ran.
	QueuedMs float64  `json:"queuedMs,omitempty"`
	Notices  []string `json:"notices"`
	// TxStatus is the state the run left its console in: "idle", "active" or "failed"; empty
	// without a console.
	TxStatus string `json:"txStatus,omitempty"`
}

// QueryStatus matches GET /api/query/{id}.
type QueryStatus struct {
	State    string `json:"state"`              // "queued", "running" or "unknown"
	Position int    `json:"position,omitempty"` // in the queue, from 1
	// Export is how an export ended; State is "done".
	Export *ExportOutcome `json:"export,omitempty"`
}

// ExportOutcome is what an export cannot say in its response, whose status goes out before the rows.
type ExportOutcome struct {
	Rows      int    `json:"rows"`
	Truncated bool   `json:"truncated"` // there were more rows than the limit
	Error     string `json:"error,omitempty"`
	CutCells  int    `json:"cutCells,omitempty"` // texts too long for a cell of Excel
}

// QueryRequest matches the POST /api/query request body.
type QueryRequest struct {
	ConsoleRef
	Database string `json:"database,omitempty"` // "": the connected database
	SQL      string `json:"sql"`
	QueryID  string `json:"queryId"`
	Limit    int    `json:"limit"`
	// Offset is how many rows of each result are read past before the first one returned.
	Offset int `json:"offset,omitempty"`
}

// InsertRow represents a single row insertion in POST /api/data/mutate.
type InsertRow struct {
	Values map[string]any `json:"values"`
}

// UpdateRow represents a single row update keyed by original primary key values.
type UpdateRow struct {
	PK      map[string]any `json:"pk"`
	Changes map[string]any `json:"changes"`
	// Defaults are the columns to set to their DEFAULT.
	Defaults []string `json:"defaults,omitempty"`
}

// DeleteRow represents a single row deletion keyed by original primary key values.
type DeleteRow struct {
	PK map[string]any `json:"pk"`
}

// MutateRequest matches the POST /api/data/mutate request body.
type MutateRequest struct {
	ConsoleRef
	Database string      `json:"database,omitempty"` // "": the connected database
	Schema   string      `json:"schema"`
	Table    string      `json:"table"`
	Inserts  []InsertRow `json:"inserts"`
	Updates  []UpdateRow `json:"updates"`
	Deletes  []DeleteRow `json:"deletes"`
	// Also are the changes of other tables, made in the same transaction. Only their Schema, Table
	// and rows count.
	Also []MutateRequest `json:"also,omitempty"`
}

// MutateResponse matches the POST /api/data/mutate response body.
type MutateResponse struct {
	Inserted   int     `json:"inserted"`
	Updated    int     `json:"updated"`
	Deleted    int     `json:"deleted"`
	DurationMs float64 `json:"durationMs"`
}

// ExportRequest matches the POST /api/export request body.
type ExportRequest struct {
	ConsoleRef
	Database string `json:"database,omitempty"` // "": the connected database
	SQL      string `json:"sql"`
	Format   string `json:"format"`
	Limit    int    `json:"limit"`
	Filename string `json:"filename"`
	// QueryID names the export for Cancel and QueryStatus.
	QueryID string `json:"queryId"`
}

// TypeInfo captures minimal pg_type metadata needed for lossless conversion.
type TypeInfo struct {
	OID      uint32
	Name     string
	Category byte
	ElemOID  uint32
	Delim    byte
}
