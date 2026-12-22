package db

import (
	"context"
	"io"
	"log"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// Session runs operations against one database of the connected server.
type Session interface {
	GetSchema(ctx context.Context, includeSystem bool) (SchemaResponse, error)
	GetTableDDL(ctx context.Context, schemaName, tableName string) (TableDDLResponse, error)
	ExecuteQuery(ctx context.Context, req QueryRequest) (QueryResponse, error)
	MutateData(ctx context.Context, req MutateRequest) (MutateResponse, error)
	ImportRows(ctx context.Context, req ImportRequest, rows io.Reader) (ImportResponse, error)
	ExportQuery(ctx context.Context, w io.Writer, req ExportRequest, setHeaders func(filename, contentType string)) error
}

// siblingIdleTime is how long an unused connection to a database other than the connected one is
// kept: an open connection blocks DROP DATABASE, so it is shorter than the main pool's.
const siblingIdleTime = time.Minute

// InDatabase returns the Session of another database on the connected server, opened with the
// current credentials the first time it is asked for. A PostgreSQL connection is bound to one
// database, so each has its own pool and pg_type cache; running queries share one registry, so
// Cancel works on all of them. An empty name is the connected database.
func (m *Manager) InDatabase(ctx context.Context, name string) (Session, error) {
	m.mu.RLock()
	mainPool, params, guard, sibling := m.pool, m.params, m.guard, m.siblings[name]
	m.mu.RUnlock()

	if strings.TrimSpace(name) == "" || name == params.Database {
		return m, nil
	}
	if mainPool == nil {
		return nil, ErrNotConnected
	}
	if sibling != nil {
		return sibling, nil
	}

	params.Database = name
	sibling = &Manager{params: params, typeCache: NewTypeCache(), registry: m.registry, consoles: m.consoles, guard: guard}
	pool, err := sibling.newPool(ctx, params, siblingIdleTime, guard)
	if err != nil {
		return nil, err
	}
	sibling.pool = pool
	openCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if err := sibling.probeConnection(openCtx, pool); err != nil {
		pool.Close()
		return nil, err
	}

	m.mu.Lock()
	if m.pool != mainPool { // connected elsewhere, or closed, meanwhile
		m.mu.Unlock()
		pool.Close()
		return nil, ErrNotConnected
	}
	if first := m.siblings[name]; first != nil { // another request opened it first
		m.mu.Unlock()
		pool.Close()
		return first, nil
	}
	if m.siblings == nil {
		m.siblings = make(map[string]*Manager)
	}
	m.siblings[name] = sibling
	m.mu.Unlock()
	log.Printf("db: opened database %q at %s:%d", name, params.Host, params.Port)
	return sibling, nil
}

func closeSiblings(siblings map[string]*Manager) {
	for _, s := range siblings {
		s.pool.Close()
	}
}

// listDatabases returns the server's non-template databases, sorted by name.
func listDatabases(ctx context.Context, pool *pgxpool.Pool) ([]DatabaseInfo, error) {
	rows, err := pool.Query(ctx, `
		SELECT datname, datallowconn AND has_database_privilege(oid, 'CONNECT')
		FROM pg_catalog.pg_database
		WHERE NOT datistemplate
		ORDER BY datname
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]DatabaseInfo, 0)
	for rows.Next() {
		var d DatabaseInfo
		if err := rows.Scan(&d.Name, &d.Connectable); err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}
