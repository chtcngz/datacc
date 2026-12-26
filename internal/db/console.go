package db

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// ErrTransactionLost means that the caller's open transaction is gone with its connection: running
// the statement anyway would do it outside of that transaction.
var ErrTransactionLost = errors.New("the open transaction was rolled back because its connection was closed")

// ErrTransactionBlocking is an ErrTransactionLost of a transaction that datacc ended for others.
var ErrTransactionBlocking error = transactionBlocking{}

type transactionBlocking struct{}

func (transactionBlocking) Error() string { return "the open transaction was rolled back" }
func (transactionBlocking) Unwrap() error { return ErrTransactionLost }

// Transaction states of a console (TxStatus fields of the API).
const (
	TxIdle   = "idle"
	TxActive = "active"
	TxFailed = "failed"
)

// How long an unused console connection is kept. The time with an open transaction, which holds
// locks, is Limits.IdleTxTimeoutSec, or this where that is off.
var (
	consoleIdleTime   = 10 * time.Minute
	consoleTxIdleTime = 30 * time.Minute
)

// ConsoleRef names the console a request comes from. A console has a connection of its own, so its
// transaction, SET values and temporary tables last from one run to the next and reach no other
// tab. An empty ID runs on a pooled connection that is reset after use.
type ConsoleRef struct {
	ConsoleID string `json:"consoleId,omitempty"`
	// InTransaction says that the caller believes a transaction is open; see ErrTransactionLost.
	InTransaction bool `json:"inTransaction,omitempty"`
	// ManualTx opens a transaction before the request if none is open, for the user to end.
	ManualTx bool `json:"manualTx,omitempty"`
}

// ConsoleError is an error of a request made in a console, with the transaction state it left.
type ConsoleError struct {
	Err      error
	TxStatus string
}

func (e *ConsoleError) Error() string { return e.Err.Error() }
func (e *ConsoleError) Unwrap() error { return e.Err }

type console struct {
	owner *Manager
	busy  chan struct{} // holds one token while the console is in use; guards the fields below
	conn  *pgx.Conn
	gone  bool // closed: a waiting request must start over
	timer *time.Timer
	until time.Time
	used  time.Time
}

// consoleRegistry holds the consoles of all databases of the connected server.
type consoleRegistry struct {
	mu   sync.Mutex
	byID map[string]*console
	lost map[string]error // why a console's transaction was rolled back, until it asks
}

func newConsoleRegistry() *consoleRegistry {
	return &consoleRegistry{byID: make(map[string]*console), lost: make(map[string]error)}
}

// remove takes c out if it is still the console of that id.
func (r *consoleRegistry) remove(id string, c *console) {
	r.mu.Lock()
	if r.byID[id] == c {
		delete(r.byID, id)
	}
	r.mu.Unlock()
}

// CloseConsole ends the connection of a console, which rolls back its open transaction.
func (m *Manager) CloseConsole(id string) {
	r := m.consoles
	r.mu.Lock()
	c := r.byID[id]
	delete(r.byID, id)
	r.mu.Unlock()
	if c != nil {
		go c.close()
	}
}

func (m *Manager) closeAllConsoles() {
	r := m.consoles
	r.mu.Lock()
	all := r.byID
	r.byID = make(map[string]*console)
	r.mu.Unlock()
	for _, c := range all {
		go c.close()
	}
}

func (c *console) close() {
	c.busy <- struct{}{}
	c.shut()
	<-c.busy
}

// shut is close for a caller that holds the console.
func (c *console) shut() {
	c.gone = true
	if c.timer != nil {
		c.timer.Stop()
	}
	if c.conn != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = c.conn.Close(ctx)
		c.conn = nil
	}
}

func (c *console) txStatus() string {
	if c.conn == nil || c.conn.IsClosed() {
		return TxIdle
	}
	return txStatusOf(c.conn)
}

func txStatusOf(conn *pgx.Conn) string {
	switch conn.PgConn().TxStatus() {
	case 'T':
		return TxActive
	case 'E':
		return TxFailed
	}
	return TxIdle
}

// controlsTransaction tells whether the SQL starts by opening or ending a transaction itself.
func controlsTransaction(sqlText string) bool {
	first, _, _ := strings.Cut(skipComments(sqlText), ";")
	fields := strings.Fields(strings.ToLower(first))
	if len(fields) == 0 {
		return true
	}
	switch fields[0] {
	case "begin", "start", "commit", "end", "rollback", "abort":
		return true
	}
	return false
}

// skipComments drops the blanks and comments that SQL starts with.
func skipComments(s string) string {
	for {
		s = strings.TrimSpace(s)
		switch {
		case strings.HasPrefix(s, "--"):
			_, s, _ = strings.Cut(s, "\n")
		case strings.HasPrefix(s, "/*"):
			depth, i := 1, 2
			for i < len(s) && depth > 0 {
				switch {
				case strings.HasPrefix(s[i:], "/*"):
					depth, i = depth+1, i+2
				case strings.HasPrefix(s[i:], "*/"):
					depth, i = depth-1, i+2
				default:
					i++
				}
			}
			s = s[i:]
		default:
			return s
		}
	}
}

// lease is a connection in use by one request.
type lease struct {
	conn    *pgx.Conn
	console *console // nil: pooled
	release func()
}

// fail adds the console's transaction state to err.
func (l *lease) fail(err error) error {
	if l.console == nil || err == nil {
		return err
	}
	return &ConsoleError{Err: err, TxStatus: l.console.txStatus()}
}

func (l *lease) txStatus() string {
	if l.console == nil {
		return ""
	}
	return l.console.txStatus()
}

// lease returns the connection a request runs on; the caller must release it.
func (m *Manager) lease(ctx context.Context, ref ConsoleRef) (*lease, error) {
	if strings.TrimSpace(ref.ConsoleID) != "" {
		return m.leaseConsole(ctx, ref)
	}
	pool, err := m.getPool()
	if err != nil {
		return nil, err
	}
	pooled, err := pool.Acquire(ctx)
	if err != nil {
		return nil, err
	}
	limits := m.getGuard().limits
	return &lease{conn: pooled.Conn(), release: func() {
		resetSession(pooled.Conn().PgConn(), limits)
		pooled.Release() // drops a connection that is still in a transaction
	}}, nil
}

// resetSession undoes SET, SET ROLE and temporary tables, so that a pooled connection does not
// carry them to the next request. (DISCARD ALL would also drop the statements pgx has prepared.)
func resetSession(c *pgconn.PgConn, limits Limits) {
	if c.IsClosed() || c.TxStatus() != 'I' {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	_, _ = c.Exec(ctx, "RESET SESSION AUTHORIZATION; RESET ALL; DISCARD TEMP; "+limits.sessionSQL()).ReadAll()
}

func (m *Manager) leaseConsole(ctx context.Context, ref ConsoleRef) (*lease, error) {
	r := m.consoles
	for {
		r.mu.Lock()
		c := r.byID[ref.ConsoleID]
		if c != nil && c.owner != m { // the console moved to another database
			go c.close()
			c = nil
		}
		if c == nil {
			c = &console{owner: m, busy: make(chan struct{}, 1)}
			r.byID[ref.ConsoleID] = c
		}
		r.mu.Unlock()

		select {
		case c.busy <- struct{}{}:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
		if c.gone {
			<-c.busy
			continue
		}
		if c.timer != nil {
			c.timer.Stop()
		}
		if err := c.open(ctx, ref); err != nil {
			c.shut()
			r.remove(ref.ConsoleID, c)
			<-c.busy
			return nil, err
		}
		return &lease{conn: c.conn, console: c, release: func() {
			c.park(ref.ConsoleID)
			<-c.busy
		}}, nil
	}
}

// open makes sure that the console has a live connection, and the transaction the caller counts on.
func (c *console) open(ctx context.Context, ref ConsoleRef) error {
	if c.conn != nil && !c.conn.IsClosed() && c.conn.PgConn().CheckConn() != nil {
		closeSoon(c.conn.PgConn()) // the server ended it meanwhile
	}
	why := c.owner.consoles.whyLost(ref.ConsoleID)
	if ref.InTransaction && c.txStatus() == TxIdle {
		return &ConsoleError{Err: why, TxStatus: TxIdle}
	}
	if c.conn != nil && !c.conn.IsClosed() {
		return nil
	}
	pool, err := c.owner.getPool()
	if err != nil {
		return err
	}
	cfg := pool.Config().ConnConfig
	// No named prepared statements: the user's own DISCARD ALL or DEALLOCATE ALL would drop them.
	cfg.DefaultQueryExecMode = pgx.QueryExecModeDescribeExec
	g := c.owner.getGuard()
	keepEncrypted(ctx, &cfg.Config)
	g.budget.govern(&cfg.Config, consoleReserve)
	if c.conn, err = pgx.ConnectConfig(ctx, cfg); err != nil {
		return err
	}
	g.limits.apply(ctx, c.conn.PgConn())
	return nil
}

func (r *consoleRegistry) whyLost(id string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if err := r.lost[id]; err != nil {
		delete(r.lost, id)
		return err
	}
	return ErrTransactionLost
}

// blockerPoll is how often an open transaction is checked for others that wait for it.
const blockerPoll = time.Second

// watchBlocking ends an open transaction in which nothing runs once others have waited for its locks
// for the given time: whoever left it open may not be there.
func (c *console) watchBlocking(id string, pid uint32, parked time.Time, limit time.Duration) {
	var since time.Time // others wait at every check since then
	for ; ; time.Sleep(blockerPoll) {
		pool, err := c.owner.getPool()
		if err != nil {
			return
		}
		var blocks bool
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		err = pool.QueryRow(ctx, `
			SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_stat_activity
			WHERE CASE WHEN wait_event_type = 'Lock' THEN $1 = ANY (pg_catalog.pg_blocking_pids(pid)) ELSE false END)
		`, int32(pid)).Scan(&blocks)
		cancel()
		if err != nil || !blocks {
			since = time.Time{}
		} else if since.IsZero() {
			since = time.Now()
		}
		select {
		case c.busy <- struct{}{}:
		default:
			return // in use again; park starts anew
		}
		if c.gone || c.used != parked {
			<-c.busy
			return
		}
		if since.IsZero() || time.Since(since) < limit-blockerPoll {
			<-c.busy
			continue
		}
		r := c.owner.consoles
		r.remove(id, c)
		r.mu.Lock()
		r.lost[id] = fmt.Errorf("%w: others had been waiting for its locks for %d s", ErrTransactionBlocking, int(limit.Seconds()))
		r.mu.Unlock()
		c.shut()
		<-c.busy
		return
	}
}

// park starts the idle time of a console that its holder is about to let go of.
func (c *console) park(id string) {
	keep := consoleIdleTime
	if c.txStatus() != TxIdle {
		keep = consoleTxIdleTime
		if sec := *c.owner.getGuard().limits.IdleTxTimeoutSec; sec > 0 {
			keep = time.Duration(sec) * time.Second
		}
	}
	c.used = time.Now()
	if sec := *c.owner.getGuard().limits.LockTimeoutSec; sec > 0 && c.txStatus() != TxIdle {
		go c.watchBlocking(id, c.conn.PgConn().PID(), c.used, time.Duration(sec)*time.Second)
	}
	c.until = c.used.Add(keep)
	c.timer = time.AfterFunc(keep, func() {
		select {
		case c.busy <- struct{}{}:
		default:
			return // in use again
		}
		defer func() { <-c.busy }()
		if c.gone || time.Now().Before(c.until) {
			return
		}
		c.owner.consoles.remove(id, c)
		c.shut()
	})
}

// begin starts the transaction of a data edit. Inside the user's own transaction it is a savepoint,
// so that only the user commits it.
func (l *lease) begin(ctx context.Context, manual bool) (editTx, error) {
	if manual && l.console != nil && txStatusOf(l.conn) == TxIdle {
		if _, err := l.conn.Exec(ctx, "BEGIN"); err != nil {
			return nil, err
		}
	}
	if txStatusOf(l.conn) == TxIdle {
		return l.conn.Begin(ctx)
	}
	if _, err := l.conn.Exec(ctx, "SAVEPOINT datacc_edit"); err != nil {
		return nil, err
	}
	return &savepoint{Conn: l.conn}, nil
}

type editTx interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
	Commit(ctx context.Context) error
	Rollback(ctx context.Context) error
}

type savepoint struct {
	*pgx.Conn
	done bool
}

func (s *savepoint) Commit(ctx context.Context) error {
	_, err := s.Exec(ctx, "RELEASE SAVEPOINT datacc_edit")
	s.done = err == nil
	return err
}

func (s *savepoint) Rollback(ctx context.Context) error {
	if s.done {
		return nil
	}
	s.done = true
	_, err := s.Exec(ctx, "ROLLBACK TO SAVEPOINT datacc_edit; RELEASE SAVEPOINT datacc_edit", pgx.QueryExecModeSimpleProtocol)
	return err
}
