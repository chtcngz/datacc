package db

import (
	"context"
	"errors"
	"strings"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// stopAfter is how long the server may take to send the rows beyond the limit before it is told to
// stop: a result that is only a little longer is read to its end.
const stopAfter = 30 * time.Millisecond

const sqlStateCancelled = "57014"

// stopper ends a query that has more rows than are wanted. Reading the rest only to drop it would
// have the server read a whole table for one page of it.
//
// It cancels the statement, which rolls it back. So it does that only where nothing is lost: for a
// single statement in a transaction that has written nothing.
type stopper struct {
	pool      *pgxpool.Pool
	conn      *pgx.Conn
	savepoint bool
	stopped   atomic.Bool
}

// newStopper prepares to end the statement early; nil if that is not possible.
func newStopper(ctx context.Context, pool *pgxpool.Pool, conn *pgx.Conn, sql string) (*stopper, error) {
	if !isSingleRead(sql) {
		return nil, nil
	}
	s := &stopper{pool: pool, conn: conn}
	switch txStatusOf(conn) {
	case TxFailed:
		return nil, nil
	case TxActive:
		if _, err := conn.Exec(ctx, "SAVEPOINT datacc_run", pgx.QueryExecModeSimpleProtocol); err != nil {
			return nil, err
		}
		s.savepoint = true
	}
	return s, nil
}

// drain calls rest, which reads the remaining rows, and has the server stop if it takes long. The
// error is nil if the server did stop.
func (s *stopper) drain(rest func() error) error {
	if s == nil {
		return rest()
	}
	done := make(chan struct{})
	timer := time.AfterFunc(stopAfter, func() {
		defer close(done)
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		pid := s.conn.PgConn().PID()
		var wroteNothing bool
		err := s.pool.QueryRow(ctx, "SELECT backend_xid IS NULL FROM pg_catalog.pg_stat_activity WHERE pid = $1 AND state = 'active'", int64(pid)).Scan(&wroteNothing)
		if err == nil && wroteNothing {
			s.stopped.Store(true)
			_ = s.conn.PgConn().CancelRequest(ctx)
		}
	})
	err := rest()
	if !timer.Stop() {
		<-done // a cancel request must not hit the next statement
	}
	var pgErr *pgconn.PgError
	if s.stopped.Load() && errors.As(err, &pgErr) && pgErr.Code == sqlStateCancelled {
		return nil
	}
	return err
}

func (s *stopper) hasStopped() bool { return s != nil && s.stopped.Load() }

// finish leaves the user's transaction as it was before the statement.
func (s *stopper) finish(ctx context.Context) error {
	if s == nil || s.conn.IsClosed() {
		return nil
	}
	if s.stopped.Load() {
		// A cancel request that came too late for the statement is spent on this.
		_ = s.conn.PgConn().Exec(ctx, "-- end").Close()
	}
	if !s.savepoint {
		return nil
	}
	sql := "RELEASE SAVEPOINT datacc_run"
	switch {
	case s.stopped.Load():
		sql = "ROLLBACK TO SAVEPOINT datacc_run; " + sql
	case txStatusOf(s.conn) != TxActive:
		return nil
	}
	_, err := s.conn.Exec(ctx, sql, pgx.QueryExecModeSimpleProtocol)
	return err
}

// isSingleRead tells whether the SQL is one statement that starts as a read does. It reads text, not
// a parse tree, so it can only err to false for a semicolon in a string or comment.
func isSingleRead(sql string) bool {
	sql = strings.TrimRight(skipComments(sql), "; \t\r\n")
	if strings.Contains(sql, ";") {
		return false
	}
	sql = strings.TrimLeft(sql, "( \t\r\n")
	end := strings.IndexFunc(sql, func(r rune) bool { return (r < 'a' || r > 'z') && (r < 'A' || r > 'Z') })
	if end < 0 {
		end = len(sql)
	}
	switch strings.ToLower(sql[:end]) {
	case "select", "with", "table", "values":
		return true
	}
	return false
}

// endsTransaction tells whether the SQL does nothing but end a transaction. That frees locks and
// must not wait behind queries that may be waiting for them.
func endsTransaction(sql string) bool {
	sql = strings.ToLower(strings.TrimRight(skipComments(sql), "; \t\r\n"))
	if strings.Contains(sql, ";") {
		return false
	}
	switch fields := strings.Fields(sql); {
	case len(fields) == 0:
		return false
	default:
		switch fields[0] {
		case "commit", "end", "rollback", "abort":
			return true
		}
	}
	return false
}
