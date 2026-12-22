package db

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
)

// Limits keep datacc from being a burden on the server it is connected to. In a connect request a
// nil field takes the default; 0 turns a time limit off.
type Limits struct {
	// StatementTimeoutSec ends a statement that runs longer.
	StatementTimeoutSec *int `json:"statementTimeoutSec,omitempty"`
	// LockTimeoutSec ends a statement that waits longer for a lock. While an ALTER waits for its
	// lock, everyone else's queries of the table queue up behind it. An open transaction in which
	// nothing runs may not keep others waiting for longer either.
	LockTimeoutSec *int `json:"lockTimeoutSec,omitempty"`
	// IdleTxTimeoutSec rolls back an open transaction that is not used.
	IdleTxTimeoutSec *int `json:"idleTxTimeoutSec,omitempty"`
	// MaxConnections is the total for the server: all databases, consoles included.
	MaxConnections *int `json:"maxConnections,omitempty"`
	// MaxQueries is how many queries run at once; more of them wait their turn.
	MaxQueries *int `json:"maxQueries,omitempty"`
	// ReadOnly makes transactions read-only, unless one asks for writing itself.
	ReadOnly *bool `json:"readOnly,omitempty"`
	// GiveWay stops or slows down what makes the transactions of others pile up.
	GiveWay *bool `json:"giveWay,omitempty"`
	// Live marks a server that others depend on. It has tighter defaults for the rest.
	Live *bool `json:"live,omitempty"`
}

// DefaultLimits returns the limits of a connection that asks for none.
func DefaultLimits() Limits {
	return Limits{
		StatementTimeoutSec: ptr(30), LockTimeoutSec: ptr(5), IdleTxTimeoutSec: ptr(300),
		MaxConnections: ptr(10), MaxQueries: ptr(3), ReadOnly: ptr(false), GiveWay: ptr(true), Live: ptr(false),
	}
}

// LiveLimits returns the same for a live server.
func LiveLimits() Limits {
	return Limits{
		StatementTimeoutSec: ptr(10), LockTimeoutSec: ptr(2), IdleTxTimeoutSec: ptr(60),
		MaxConnections: ptr(5), MaxQueries: ptr(1), ReadOnly: ptr(true), GiveWay: ptr(true), Live: ptr(true),
	}
}

func ptr[T any](v T) *T { return &v }

const (
	minConnections = 3
	maxConnections = 100
	maxTimeoutSec  = 7 * 24 * 3600
)

// over fills the fields that l leaves out from base and checks the rest.
func (l Limits) over(base Limits) (Limits, error) {
	if l.Live != nil && *l.Live && !*base.Live {
		base = LiveLimits()
	}
	if l.Live == nil {
		l.Live = base.Live
	}
	if l.ReadOnly == nil {
		l.ReadOnly = base.ReadOnly
	}
	if l.GiveWay == nil {
		l.GiveWay = base.GiveWay
	}
	for _, f := range []struct {
		name     string
		v        **int
		base     *int
		min, max int
	}{
		{"statementTimeoutSec", &l.StatementTimeoutSec, base.StatementTimeoutSec, 0, maxTimeoutSec},
		{"lockTimeoutSec", &l.LockTimeoutSec, base.LockTimeoutSec, 0, maxTimeoutSec},
		{"idleTxTimeoutSec", &l.IdleTxTimeoutSec, base.IdleTxTimeoutSec, 0, maxTimeoutSec},
		{"maxConnections", &l.MaxConnections, base.MaxConnections, minConnections, maxConnections},
		{"maxQueries", &l.MaxQueries, base.MaxQueries, 1, maxConnections},
	} {
		if *f.v == nil {
			*f.v = f.base
		}
		if n := **f.v; n < f.min || n > f.max {
			return Limits{}, fmt.Errorf("%s must be between %d and %d", f.name, f.min, f.max)
		}
	}
	return l, nil
}

// idleTxGrace lets datacc close an idle transaction before the server does; the server's limit is
// for when datacc cannot.
const idleTxGrace = 30 * time.Second

// sessionSQL sets the time limits of a connection. It never loosens a stricter one of the server,
// the database or the role. SET and not a startup parameter, which PgBouncer refuses.
func (l Limits) sessionSQL() string {
	var values []string
	add := func(name string, sec *int, extra time.Duration) {
		if sec != nil && *sec > 0 {
			ms := (time.Duration(*sec)*time.Second + extra).Milliseconds()
			values = append(values, fmt.Sprintf("('%s', '%d')", name, ms))
		}
	}
	add("statement_timeout", l.StatementTimeoutSec, 0)
	add("lock_timeout", l.LockTimeoutSec, 0)
	add("idle_in_transaction_session_timeout", l.IdleTxTimeoutSec, idleTxGrace)
	var sql string
	if *l.ReadOnly {
		sql = "SET default_transaction_read_only = on; "
	}
	// One process for each query: otherwise MaxQueries would not say what they may take.
	sql += "SET max_parallel_workers_per_gather = 0; "
	if len(values) == 0 {
		return sql
	}
	return sql + "SELECT set_config(n, v, false) FROM (VALUES " + strings.Join(values, ", ") + ") AS l(n, v)" +
		" WHERE current_setting(n)::interval = '0' OR current_setting(n)::interval > (v || 'ms')::interval"
}

// apply sets the time limits on a connection. A server that does not know them is used without.
func (l Limits) apply(ctx context.Context, c *pgconn.PgConn) {
	if sql := l.sessionSQL(); sql != "" {
		_, _ = c.Exec(ctx, sql).ReadAll()
	}
}

// tightenTimeout gives the next statements of a connection a shorter time limit until restore.
func tightenTimeout(ctx context.Context, c *pgconn.PgConn, d time.Duration) (restore func(), err error) {
	return changeTimeout(ctx, c, d, func(now string) string {
		return fmt.Sprintf("'%s'::interval = '0' OR '%s'::interval > '%dms'::interval", now, now, d.Milliseconds())
	})
}

// raiseTimeout gives them a longer one, if the limit is datacc's own and not one of the server or of
// the user.
func (l Limits) raiseTimeout(ctx context.Context, c *pgconn.PgConn, d time.Duration) (restore func(), err error) {
	own := time.Duration(*l.StatementTimeoutSec) * time.Second
	if own == 0 || own >= d {
		return func() {}, nil
	}
	return changeTimeout(ctx, c, d, func(now string) string {
		return fmt.Sprintf("'%s'::interval = '%dms'::interval", now, own.Milliseconds())
	})
}

func changeTimeout(ctx context.Context, c *pgconn.PgConn, d time.Duration, where func(now string) string) (restore func(), err error) {
	res, err := c.Exec(ctx, "SELECT current_setting('statement_timeout')").ReadAll()
	if err != nil {
		return nil, err
	}
	if len(res) != 1 || len(res[0].Rows) != 1 {
		return nil, fmt.Errorf("cannot read statement_timeout")
	}
	before := strings.ReplaceAll(string(res[0].Rows[0][0]), "'", "''")
	set := fmt.Sprintf("SELECT set_config('statement_timeout', '%d', false) WHERE %s", d.Milliseconds(), where(before))
	if _, err = c.Exec(ctx, set).ReadAll(); err != nil {
		return nil, err
	}
	return func() {
		if c.IsClosed() || c.TxStatus() == 'E' { // the rollback of the transaction undoes it
			return
		}
		rCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_, _ = c.Exec(rCtx, "SELECT set_config('statement_timeout', '"+before+"', false)").ReadAll()
	}, nil
}
