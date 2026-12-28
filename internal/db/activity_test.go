package db

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
)

func TestActivityNotConnected(t *testing.T) {
	m := NewManager(context.Background(), ConnectParams{})
	if _, err := m.Activity(context.Background()); !errors.Is(err, ErrNotConnected) {
		t.Errorf("Activity: %v, want ErrNotConnected", err)
	}
	if _, err := m.StopBackend(context.Background(), StopRequest{PID: 1, How: "cancel"}); !errors.Is(err, ErrNotConnected) {
		t.Errorf("StopBackend: %v, want ErrNotConnected", err)
	}
	if _, err := m.Sizes(context.Background()); !errors.Is(err, ErrNotConnected) {
		t.Errorf("Sizes: %v, want ErrNotConnected", err)
	}
}

// other opens a connection of its own to the server, as another program would.
func other(t *testing.T, p ConnectParams, app string) *pgx.Conn {
	t.Helper()
	cfg, err := pgx.ParseConfig(buildDSN(p))
	if err != nil {
		t.Fatal(err)
	}
	cfg.RuntimeParams["application_name"] = app
	c, err := pgx.ConnectConfig(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = c.Close(context.Background()) })
	return c
}

func mustExec(t *testing.T, c *pgx.Conn, sql string) {
	t.Helper()
	if _, err := c.Exec(context.Background(), sql, pgx.QueryExecModeSimpleProtocol); err != nil {
		t.Fatalf("%s: %v", sql, err)
	}
}

// backend waits until the connection of app looks as it should.
func backend(t *testing.T, m *Manager, app string, ok func(PGBackend) bool) PGBackend {
	t.Helper()
	var last Activity
	for end := time.Now().Add(5 * time.Second); time.Now().Before(end); time.Sleep(50 * time.Millisecond) {
		var err error
		if last, err = m.Activity(context.Background()); err != nil {
			t.Fatal(err)
		}
		for _, b := range last.Backends {
			if b.App == app && ok(b) {
				return b
			}
		}
	}
	for _, b := range last.Backends {
		t.Logf("%s: %s, %q, blocked by %v", b.App, b.State, b.Query, b.BlockedBy)
	}
	t.Fatalf("no such connection of %s", app)
	return PGBackend{}
}

func TestActivityShowsAndStops(t *testing.T) {
	params := realServerParams(t)
	ctx := context.Background()
	m := NewManager(ctx, params)
	defer m.Close()

	t.Cleanup(func() { mustExec(t, other(t, params, "act clean"), "DROP TABLE IF EXISTS act_lock") }) // after the others are closed
	holder, waiter := other(t, params, "act holder"), other(t, params, "act waiter")
	pid := func(c *pgx.Conn) int32 { return int32(c.PgConn().PID()) }
	mustExec(t, holder, "DROP TABLE IF EXISTS act_lock; CREATE TABLE act_lock(id int PRIMARY KEY, n int); INSERT INTO act_lock VALUES (1, 0)")
	mustExec(t, holder, "BEGIN; UPDATE act_lock SET n = 1")

	h := backend(t, m, "act holder", func(b PGBackend) bool { return b.State == "idle in transaction" })
	if h.PID != pid(holder) || h.TxMs == nil || h.StateMs == nil || h.Kind != "client" || h.User != "postgres" || !h.MayStop || h.Hidden {
		t.Errorf("holder: %+v", h)
	}

	run := func(sql string) chan error {
		done := make(chan error, 1)
		go func() { _, err := waiter.Exec(ctx, sql); done <- err }()
		return done
	}
	// A row that another transaction changed.
	done := run("UPDATE act_lock SET n = 2 WHERE id = 1")
	w := backend(t, m, "act waiter", func(b PGBackend) bool { return len(b.BlockedBy) > 0 })
	if !slices.Equal(w.BlockedBy, []int32{pid(holder)}) || !w.LockRow || w.LockOn != "act_lock" || w.State != "active" || !strings.HasPrefix(w.Query, "UPDATE act_lock") {
		t.Errorf("waiter for a row: %+v", w)
	}

	// What was shown is over: nothing is stopped.
	stale := *w.QueryStarted - 1
	for _, req := range []StopRequest{
		{PID: w.PID, Started: w.Started, QueryStarted: &stale, How: "cancel"},
		{PID: w.PID, Started: &stale, QueryStarted: w.QueryStarted, How: "cancel"},
		{PID: w.PID, Started: &stale, How: "terminate"},
	} {
		if ok, err := m.StopBackend(ctx, req); ok || err != nil {
			t.Errorf("stale %s: %v, %v", req.How, ok, err)
		}
	}
	if ok, err := m.StopBackend(ctx, StopRequest{PID: w.PID, Started: w.Started, QueryStarted: w.QueryStarted, How: "cancel"}); !ok || err != nil {
		t.Fatalf("cancel: %v, %v", ok, err)
	}
	if err := <-done; err == nil || !strings.Contains(err.Error(), sqlStateCancelled) {
		t.Errorf("the query was not cancelled: %v", err)
	}

	// A whole table.
	done = run("TRUNCATE act_lock")
	w = backend(t, m, "act waiter", func(b PGBackend) bool { return len(b.BlockedBy) > 0 })
	if w.LockRow || w.LockOn != "act_lock" || w.LockMode != "AccessExclusiveLock" {
		t.Errorf("waiter for a table: %+v", w)
	}
	// Ending the one in the way lets the waiter go on.
	if ok, err := m.StopBackend(ctx, StopRequest{PID: h.PID, Started: h.Started, How: "terminate"}); !ok || err != nil {
		t.Fatalf("terminate: %v, %v", ok, err)
	}
	select {
	case err := <-done:
		if err != nil {
			t.Errorf("the waiter: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Error("the waiter still waits")
	}

	for _, req := range []StopRequest{{}, {PID: 1}, {PID: 1, How: "kill"}} {
		if _, err := m.StopBackend(ctx, req); !errors.Is(err, ErrBadStop) {
			t.Errorf("%+v: %v, want ErrBadStop", req, err)
		}
	}
}

// An ordinary role sees that others are there, and may stop only what is its own.
func TestActivityOrdinaryRole(t *testing.T) {
	params := realServerParams(t)
	ctx := context.Background()
	admin := other(t, params, "act admin")
	mustExec(t, admin, "DROP ROLE IF EXISTS act_plain; CREATE ROLE act_plain LOGIN PASSWORD 'secret'")
	t.Cleanup(func() { mustExec(t, other(t, params, "act clean"), "DROP ROLE IF EXISTS act_plain") })
	plain := params
	plain.User, plain.Password = "act_plain", "secret"
	m := NewManager(ctx, plain)
	defer m.Close()
	own := other(t, plain, "act own")

	a := backend(t, m, "act admin", func(PGBackend) bool { return true })
	if !a.Hidden || a.MayStop || a.Query != "" || a.User != "postgres" {
		t.Errorf("another's: %+v", a)
	}
	if ok, err := m.StopBackend(ctx, StopRequest{PID: a.PID, How: "terminate"}); ok || err == nil {
		t.Errorf("stopped a superuser: %v, %v", ok, err)
	}
	mustExec(t, own, "SELECT 1")
	o := backend(t, m, "act own", func(b PGBackend) bool { return b.State == "idle" })
	if o.Hidden || !o.MayStop {
		t.Errorf("own: %+v", o)
	}
	act, err := m.Activity(ctx)
	if err != nil || act.User != "act_plain" || act.Hidden == 0 || act.MaxConnections == 0 || act.Connections == 0 {
		t.Errorf("%+v, %v", act, err)
	}
}
