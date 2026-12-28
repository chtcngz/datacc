package db

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
)

// activityTimeout bounds a look at the server's connections: a screen asks for it every few seconds.
const activityTimeout = 5 * time.Second

// ErrBadStop means that a request to stop something does not say what.
var ErrBadStop = errors.New("pid, and cancel or terminate as how, are required")

// Activity is what the connections of the whole server are doing.
type Activity struct {
	User string `json:"user"` // that datacc is connected as
	// Hidden is how many connections of others show nothing but their existence to this user.
	Hidden         int `json:"hidden"`
	Connections    int `json:"connections"`
	MaxConnections int `json:"maxConnections"`
	// Prepared is how many transactions are prepared for a two-phase commit: they hold locks with no connection.
	Prepared int         `json:"prepared"`
	Backends []PGBackend `json:"backends"`
}

// PGBackend is one connection, or a cleaning process of the server. Times are nil where they do not apply or
// are hidden.
type PGBackend struct {
	PID int32 `json:"pid"`
	// Started and QueryStarted, in microseconds, tell a later connection with the same pid, or the next
	// query of this one, from what was shown.
	Started      *int64 `json:"started"`
	QueryStarted *int64 `json:"queryStarted"`

	User     string `json:"user"`
	Database string `json:"database"`
	App      string `json:"app"`
	Client   string `json:"client"` // "" is a local socket, or hidden
	Kind     string `json:"kind"`   // client, or autovacuum
	State    string `json:"state"`  // of pg_stat_activity
	WaitType string `json:"waitType,omitempty"`
	Wait     string `json:"wait,omitempty"`
	Query    string `json:"query"`
	QueryCut bool   `json:"queryCut,omitempty"` // the server kept only its beginning
	Hidden   bool   `json:"hidden,omitempty"`

	QueryMs *int64 `json:"queryMs"` // since the last query began
	TxMs    *int64 `json:"txMs"`    // since the open transaction began
	StateMs *int64 `json:"stateMs"` // since the state is what it is

	// BlockedBy are the pids it waits for; 0 is a prepared transaction.
	BlockedBy []int32 `json:"blockedBy,omitempty"`
	LockMode  string  `json:"lockMode,omitempty"`
	// LockOn is the table or index waited for, if it is in the connected database.
	LockOn string `json:"lockOn,omitempty"`
	// LockRow tells that it waits for a row, or for the end of a transaction, not for the whole table.
	LockRow bool `json:"lockRow,omitempty"`
	MayStop bool `json:"mayStop"`
}

// pg_locks is what every role may read whole, so who waits is taken from there. pg_blocking_pids holds up the
// server's lock tables for a moment: it is asked only for those.
const activitySQL = `
WITH waiting AS (
	SELECT DISTINCT ON (l.pid) l.pid, l.mode, l.locktype, l.database, l.relation
	FROM pg_catalog.pg_locks l WHERE NOT l.granted ORDER BY l.pid
), me AS (
	SELECT r.rolsuper AS super, pg_catalog.pg_has_role('pg_signal_backend', 'USAGE') AS signals,
	       (SELECT d.oid FROM pg_catalog.pg_database d WHERE d.datname = current_database()) AS db,
	       current_setting('track_activity_query_size') AS size
	FROM pg_catalog.pg_roles r WHERE r.rolname = current_user
)
SELECT a.pid,
       (extract(epoch FROM a.backend_start) * 1000000)::bigint,
       (extract(epoch FROM a.query_start) * 1000000)::bigint,
       coalesce(a.usename, ''), coalesce(a.datname, ''), coalesce(a.application_name, ''),
       coalesce(host(a.client_addr), ''),
       CASE WHEN a.backend_type = 'autovacuum worker' THEN 'autovacuum' ELSE 'client' END,
       coalesce(a.state, ''), coalesce(a.wait_event_type, ''), coalesce(a.wait_event, ''),
       CASE WHEN h.hidden THEN '' ELSE coalesce(a.query, '') END,
       octet_length(coalesce(a.query, '')) >= pg_catalog.pg_size_bytes(me.size) - 4,
       h.hidden,
       (extract(epoch FROM clock_timestamp() - a.query_start) * 1000)::bigint,
       (extract(epoch FROM clock_timestamp() - a.xact_start) * 1000)::bigint,
       (extract(epoch FROM clock_timestamp() - a.state_change) * 1000)::bigint,
       CASE WHEN w.pid IS NOT NULL THEN ARRAY(SELECT DISTINCT unnest(pg_catalog.pg_blocking_pids(a.pid)) ORDER BY 1) END,
       coalesce(w.mode, ''),
       coalesce(CASE WHEN w.relation IS NOT NULL THEN CASE WHEN w.database = me.db THEN w.relation::regclass::text END
            ELSE (SELECT t.relation::regclass::text FROM pg_catalog.pg_locks t
                  WHERE t.pid = w.pid AND t.locktype = 'tuple' AND t.granted AND t.database = me.db LIMIT 1) END, ''),
       coalesce(w.locktype IN ('transactionid', 'tuple'), false),
       me.super OR coalesce(NOT o.rolsuper AND (me.signals OR pg_catalog.pg_has_role(a.usesysid, 'USAGE')), false)
FROM pg_catalog.pg_stat_activity a
CROSS JOIN me
CROSS JOIN LATERAL (SELECT coalesce(a.query = '<insufficient privilege>', false) AS hidden) h
LEFT JOIN waiting w ON w.pid = a.pid
LEFT JOIN pg_catalog.pg_roles o ON o.oid = a.usesysid
WHERE a.pid <> pg_backend_pid()
  AND (a.backend_type IN ('client backend', 'autovacuum worker') OR (a.backend_type IS NULL AND a.datname IS NOT NULL))
ORDER BY a.query_start NULLS LAST, a.pid`

// Activity reads what all connections of the server do, but the one it asks with.
func (m *Manager) Activity(ctx context.Context) (Activity, error) {
	pool, err := m.getPool()
	if err != nil {
		return Activity{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, activityTimeout)
	defer cancel()

	out := Activity{Backends: make([]PGBackend, 0)}
	rows, err := pool.Query(ctx, activitySQL)
	if err != nil {
		return Activity{}, err
	}
	defer rows.Close()
	for rows.Next() {
		var b PGBackend
		if err := rows.Scan(&b.PID, &b.Started, &b.QueryStarted, &b.User, &b.Database, &b.App, &b.Client, &b.Kind,
			&b.State, &b.WaitType, &b.Wait, &b.Query, &b.QueryCut, &b.Hidden, &b.QueryMs, &b.TxMs, &b.StateMs,
			&b.BlockedBy, &b.LockMode, &b.LockOn, &b.LockRow, &b.MayStop); err != nil {
			return Activity{}, err
		}
		if b.Hidden {
			out.Hidden++
		}
		out.Backends = append(out.Backends, b)
	}
	if err := rows.Err(); err != nil {
		return Activity{}, err
	}
	// numbackends counts connections alone, and every role may read it.
	err = pool.QueryRow(ctx, `
		SELECT current_user, current_setting('max_connections')::int,
		       (SELECT coalesce(sum(numbackends), 0)::int FROM pg_catalog.pg_stat_database WHERE datid <> 0),
		       (SELECT count(*)::int FROM pg_catalog.pg_prepared_xacts)
	`).Scan(&out.User, &out.MaxConnections, &out.Connections, &out.Prepared)
	if err != nil {
		return Activity{}, err
	}
	m.markConnected(ctx, pool)
	return out, nil
}

// StopRequest names a connection as Activity showed it.
type StopRequest struct {
	PID     int32  `json:"pid"`
	Started *int64 `json:"started"`
	// QueryStarted is asked for by cancel only: another query of the connection is left alone.
	QueryStarted *int64 `json:"queryStarted"`
	How          string `json:"how"` // cancel stops the query, terminate ends the connection
}

// StopBackend stops the query of a connection, or ends the connection. It is false if what was shown is over.
func (m *Manager) StopBackend(ctx context.Context, req StopRequest) (bool, error) {
	pool, err := m.getPool()
	if err != nil {
		return false, err
	}
	var sql string
	args := []any{req.PID, req.Started}
	// A WHERE is looked at before the function is called, so it hits only what was meant.
	const same = ` FROM pg_catalog.pg_stat_activity a WHERE a.pid = $1
		AND (extract(epoch FROM a.backend_start) * 1000000)::bigint IS NOT DISTINCT FROM $2::bigint`
	switch {
	case req.PID <= 0:
		return false, ErrBadStop
	case req.How == "cancel":
		sql = "SELECT pg_catalog.pg_cancel_backend(a.pid)" + same +
			" AND (extract(epoch FROM a.query_start) * 1000000)::bigint IS NOT DISTINCT FROM $3::bigint AND a.state IS DISTINCT FROM 'idle'"
		args = append(args, req.QueryStarted)
	case req.How == "terminate":
		sql = "SELECT pg_catalog.pg_terminate_backend(a.pid)" + same
	default:
		return false, ErrBadStop
	}
	ctx, cancel := context.WithTimeout(ctx, activityTimeout)
	defer cancel()
	var stopped bool
	err = pool.QueryRow(ctx, sql, args...).Scan(&stopped)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	return stopped, err
}
