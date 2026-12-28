package db

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"
)

// consoleFixture is a manager on a real server with a table t (id, name) of its own.
type consoleFixture struct {
	*testing.T
	m     *Manager
	table string
}

func newConsoleFixture(t *testing.T) *consoleFixture {
	return newConsoleFixtureWith(t, realServerParams(t))
}

func newConsoleFixtureWith(t *testing.T, params ConnectParams) *consoleFixture {
	f := &consoleFixture{T: t, m: NewManager(context.Background(), params), table: fmt.Sprintf("console_test_%d", time.Now().UnixNano())}
	f.run("", "CREATE TABLE "+f.table+" (id int PRIMARY KEY, name text); INSERT INTO "+f.table+" VALUES (1, 'a'), (2, 'b')")
	t.Cleanup(func() {
		f.m.closeAllConsoles()
		f.run("", "DROP TABLE "+f.table)
		f.m.Close()
	})
	return f
}

func (f *consoleFixture) try(console string, inTx bool, sql string) (QueryResponse, error) {
	return f.m.ExecuteQuery(context.Background(), QueryRequest{
		ConsoleRef: ConsoleRef{ConsoleID: console, InTransaction: inTx}, SQL: strings.ReplaceAll(sql, "{t}", f.table), Limit: 10,
	})
}

func (f *consoleFixture) run(console, sql string) QueryResponse {
	f.Helper()
	r, err := f.try(console, false, sql)
	if err != nil {
		f.Fatalf("%s: %v", sql, err)
	}
	return r
}

func (f *consoleFixture) name(console string, id int) string {
	f.Helper()
	return fmt.Sprint(f.run(console, fmt.Sprintf("SELECT name FROM {t} WHERE id = %d", id)).Rows[0][0])
}

func txStatusOfErr(err error) string {
	var ce *ConsoleError
	if errors.As(err, &ce) {
		return ce.TxStatus
	}
	return ""
}

func TestConsoleKeepsItsTransaction(t *testing.T) {
	f := newConsoleFixture(t)
	if r := f.run("c1", "BEGIN; UPDATE {t} SET name = 'x' WHERE id = 1"); r.TxStatus != TxActive {
		t.Errorf("after BEGIN: %q", r.TxStatus)
	}
	if in, out := f.name("c1", 1), f.name("c2", 1); in != "x" || out != "a" {
		t.Errorf("before COMMIT the console sees %q, another %q", in, out)
	}
	if r := f.run("c1", "COMMIT"); r.TxStatus != TxIdle {
		t.Errorf("after COMMIT: %q", r.TxStatus)
	}
	if got := f.name("c2", 1); got != "x" {
		t.Errorf("after COMMIT: %q", got)
	}

	f.run("c1", "BEGIN")
	if _, err := f.try("c1", true, "SELECT 1/0"); txStatusOfErr(err) != TxFailed {
		t.Errorf("error in a transaction: %v, status %q", err, txStatusOfErr(err))
	}
}

func TestConsoleClosedTransactionIsReported(t *testing.T) {
	f := newConsoleFixture(t)
	f.run("c1", "BEGIN; UPDATE {t} SET name = 'x' WHERE id = 1")
	f.m.CloseConsole("c1")
	if _, err := f.try("c1", true, "COMMIT"); !errors.Is(err, ErrTransactionLost) || txStatusOfErr(err) != TxIdle {
		t.Errorf("COMMIT of a lost transaction: %v", err)
	}
	// The next run starts afresh, and the lock of the closed transaction is gone.
	f.run("c1", "SET lock_timeout = '5s'; UPDATE {t} SET name = 'y' WHERE id = 1")
}

func TestIdleConsoleIsClosed(t *testing.T) {
	f := newConsoleFixture(t)
	defer func(a, b time.Duration) { consoleIdleTime, consoleTxIdleTime = a, b }(consoleIdleTime, consoleTxIdleTime)
	consoleIdleTime, consoleTxIdleTime = 50*time.Millisecond, time.Hour
	f.run("idle", "SELECT 1")
	f.run("tx", "BEGIN")
	time.Sleep(400 * time.Millisecond)
	f.m.consoles.mu.Lock()
	idle, tx := f.m.consoles.byID["idle"], f.m.consoles.byID["tx"]
	f.m.consoles.mu.Unlock()
	if idle != nil || tx == nil {
		t.Errorf("idle console kept: %v, console in a transaction kept: %v", idle != nil, tx != nil)
	}
}

func TestSessionSettingsStayInTheirConsole(t *testing.T) {
	f := newConsoleFixture(t)
	before := fmt.Sprint(f.run("", "SHOW search_path").Rows[0][0])
	f.run("c1", "SET search_path = pg_catalog; CREATE TEMP TABLE mine (i int)")
	f.run("", "SET search_path = pg_catalog; CREATE TEMP TABLE pooled (i int)")
	if got := f.run("c1", "SHOW search_path").Rows[0][0]; got != "pg_catalog" {
		t.Errorf("the console lost its search_path: %v", got)
	}
	f.run("c1", "SELECT * FROM mine")
	for _, other := range []string{"", "c2"} {
		if got := f.run(other, "SHOW search_path").Rows[0][0]; got != before {
			t.Errorf("console %q: search_path = %v, want %v", other, got, before)
		}
	}
	if _, err := f.try("", false, "SELECT * FROM pooled"); err == nil {
		t.Error("a temporary table outlived its pooled request")
	}
}

func TestErrorOfALaterStatementIsReported(t *testing.T) {
	f := newConsoleFixture(t)
	for _, console := range []string{"", "c1"} {
		if _, err := f.try(console, false, "SELECT id FROM {t}; SELECT 1/0"); err == nil || !strings.Contains(err.Error(), "division by zero") {
			t.Errorf("console %q: err = %v", console, err)
		}
	}
}

func TestCancelKeepsTheTransaction(t *testing.T) {
	f := newConsoleFixture(t)
	f.run("c1", "BEGIN; UPDATE {t} SET name = 'x' WHERE id = 1; SAVEPOINT s")
	done := make(chan error, 1)
	go func() {
		_, err := f.m.ExecuteQuery(context.Background(), QueryRequest{ConsoleRef: ConsoleRef{ConsoleID: "c1", InTransaction: true}, QueryID: "slow", SQL: "SELECT pg_sleep(20)"})
		done <- err
	}()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) { // the server has it, else there is nothing yet that fails the transaction
		if got := f.run("", "SELECT count(*) FROM pg_stat_activity WHERE state = 'active' AND query = 'SELECT pg_sleep(20)'").Rows[0][0]; fmt.Sprint(got) == "1" {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if ok, err := f.m.Cancel(context.Background(), "slow"); !ok || err != nil {
		t.Fatalf("cancel: %v, %v", ok, err)
	}
	if err := <-done; !errors.Is(err, ErrQueryCancelled) || txStatusOfErr(err) != TxFailed {
		t.Fatalf("cancel: %v, status %q", err, txStatusOfErr(err))
	}
	if _, err := f.try("c1", true, "ROLLBACK TO s; COMMIT"); err != nil {
		t.Fatal(err)
	}
	if got := f.name("", 1); got != "x" {
		t.Errorf("name = %q", got)
	}
}

func TestCancelBeforeTheQueryRuns(t *testing.T) {
	f := newConsoleFixture(t)
	f.run("c1", "BEGIN; UPDATE {t} SET name = 'x' WHERE id = 1")
	for i := range 100 {
		done := make(chan error, 1)
		start := time.Now()
		go func() {
			_, err := f.m.ExecuteQuery(context.Background(), QueryRequest{ConsoleRef: ConsoleRef{ConsoleID: "c1", InTransaction: true}, QueryID: "early", SQL: "SAVEPOINT s; SELECT pg_sleep(20)"})
			done <- err
		}()
		time.Sleep(time.Duration(i) * 50 * time.Microsecond) // each step before the query is met once
		for ok := false; !ok && time.Since(start) < 5*time.Second; {
			ok, _ = f.m.Cancel(context.Background(), "early")
		}
		err := <-done
		if !errors.Is(err, ErrQueryCancelled) {
			t.Fatalf("round %d: %v", i, err)
		}
		if took := time.Since(start); took > cancelGrace {
			t.Fatalf("round %d: took %v", i, took)
		}
		if txStatusOfErr(err) == TxFailed { // it had begun after all
			f.run("c1", "ROLLBACK; BEGIN; UPDATE {t} SET name = 'x' WHERE id = 1")
		}
	}
	if _, err := f.try("c1", true, "COMMIT"); err != nil {
		t.Fatal(err)
	}
	if got := f.name("", 1); got != "x" {
		t.Errorf("name = %q", got)
	}
}

func TestEditInsideAConsoleTransaction(t *testing.T) {
	f := newConsoleFixture(t)
	edit := func(id int, name string) error {
		_, err := f.m.MutateData(context.Background(), MutateRequest{
			ConsoleRef: ConsoleRef{ConsoleID: "c1", InTransaction: true}, Schema: "public", Table: f.table,
			Updates: []UpdateRow{{PK: map[string]any{"id": id}, Changes: map[string]any{"name": name}}},
		})
		return err
	}
	f.run("c1", "BEGIN; UPDATE {t} SET name = 'x' WHERE id = 1") // locks the row
	if err := edit(1, "edited"); err != nil {
		t.Fatal(err)
	}
	// A failed edit undoes itself, not the user's transaction.
	if err := edit(99, "nobody"); !errors.Is(err, ErrRowConflict) || txStatusOfErr(err) != TxActive {
		t.Errorf("edit of a missing row: %v, status %q", err, txStatusOfErr(err))
	}
	if in, out := f.name("c1", 1), f.name("", 1); in != "edited" || out != "a" {
		t.Errorf("the console sees %q, others %q", in, out)
	}
	f.run("c1", "ROLLBACK")
	if got := f.name("", 1); got != "a" {
		t.Errorf("after ROLLBACK: %q", got)
	}
}

func TestEveryStatementHasAResult(t *testing.T) {
	f := newConsoleFixture(t)
	r := f.run("", "UPDATE {t} SET name = 'z' WHERE id = 1; SELECT * FROM {t} ORDER BY id; SELECT 1 AS one, 2 AS two; -- end")
	if r.CommandTag != "UPDATE 1" || r.AffectedRows == nil || *r.AffectedRows != 1 || len(r.MoreResults) != 2 {
		t.Fatalf("unexpected results: %+v", r)
	}
	rows, constants := r.MoreResults[0], r.MoreResults[1]
	if rows.RowCount != 2 || rows.Table == nil || !rows.Table.Editable || !rows.Columns[1].Editable {
		t.Errorf("table result: %+v", rows)
	}
	if constants.Table != nil || fmt.Sprint(constants.Rows) != "[[1 2]]" {
		t.Errorf("constant result: %+v", constants)
	}
	if r := f.run("", "-- nothing"); r.Columns == nil || r.Rows == nil || r.CommandTag != "" {
		t.Errorf("only a comment: %+v", r)
	}
	if r := f.run("", strings.Repeat("SELECT 1;", maxResults+5)); len(r.MoreResults) != maxResults-1 || len(r.Notices) != 1 {
		t.Errorf("long script: %d results, notices %v", len(r.MoreResults)+1, r.Notices)
	}
	big := f.run("", "SELECT * FROM generate_series(1, 11); SELECT 2")
	if !big.Truncated || big.RowCount != 10 || big.CommandTag != "SELECT 11" || len(big.MoreResults) != 1 {
		t.Errorf("a truncated first result: %+v", big)
	}
}

func TestPagesOfAResult(t *testing.T) {
	f := newConsoleFixture(t)
	f.run("c1", "CREATE TEMP TABLE numbers AS SELECT generate_series(1, 25) AS n")
	page := func(offset int) QueryResponse {
		t.Helper()
		r, err := f.m.ExecuteQuery(context.Background(), QueryRequest{
			ConsoleRef: ConsoleRef{ConsoleID: "c1"}, SQL: "SELECT n FROM numbers ORDER BY n -- all", Limit: 10, Offset: offset,
		})
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	for _, c := range []struct {
		offset, rows int
		first        string
		more         bool
	}{{0, 10, "1", true}, {10, 10, "11", true}, {15, 10, "16", false}, {20, 5, "21", false}, {30, 0, "", false}} {
		r := page(c.offset)
		if r.RowCount != c.rows || r.Truncated != c.more || c.rows > 0 && fmt.Sprint(r.Rows[0][0]) != c.first {
			t.Errorf("from row %d: %d rows, more %v, %v", c.offset, r.RowCount, r.Truncated, r.Rows)
		}
	}
}

func TestManualTransactionMode(t *testing.T) {
	f := newConsoleFixture(t)
	manual := ConsoleRef{ConsoleID: "c1", ManualTx: true}
	run := func(sql string) QueryResponse {
		t.Helper()
		r, err := f.m.ExecuteQuery(context.Background(), QueryRequest{ConsoleRef: manual, SQL: strings.ReplaceAll(sql, "{t}", f.table)})
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	if r := run("UPDATE {t} SET name = 'x' WHERE id = 1"); r.TxStatus != TxActive || r.CommandTag != "UPDATE 1" {
		t.Errorf("first statement: %+v", r)
	}
	if r := run("ROLLBACK"); r.TxStatus != TxIdle || len(r.Notices) != 0 {
		t.Errorf("ROLLBACK: %+v", r)
	}
	if got := f.name("", 1); got != "a" {
		t.Errorf("after ROLLBACK: %q", got)
	}

	if _, err := f.m.MutateData(context.Background(), MutateRequest{
		ConsoleRef: manual, Schema: "public", Table: f.table,
		Updates: []UpdateRow{{PK: map[string]any{"id": 1}, Changes: map[string]any{"name": "edited"}}},
	}); err != nil {
		t.Fatal(err)
	}
	if in, out := f.name("c1", 1), f.name("", 1); in != "edited" || out != "a" {
		t.Errorf("edit before COMMIT: the console sees %q, others %q", in, out)
	}
	if r := run("/* a /* b */ */ -- c\n COMMIT"); r.TxStatus != TxIdle || f.name("", 1) != "edited" {
		t.Errorf("COMMIT: %+v", r)
	}
}

func TestControlsTransaction(t *testing.T) {
	cases := map[string]bool{
		"BEGIN": true, "  start transaction;": true, "commit;": true, "-- x\nROLLBACK TO s": true,
		"/* a /* b */ c */ end": true, "": true, "SELECT 1; COMMIT": false, "update t set a=1": false, "beginning": false,
	}
	for in, want := range cases {
		if got := controlsTransaction(in); got != want {
			t.Errorf("controlsTransaction(%q) = %v, want %v", in, got, want)
		}
	}
}

func TestCellIsSetToItsDefault(t *testing.T) {
	f := newConsoleFixture(t)
	f.run("", "ALTER TABLE {t} ALTER name SET DEFAULT 'none'")
	edit := func(column string) error {
		_, err := f.m.MutateData(context.Background(), MutateRequest{
			Schema: "public", Table: f.table,
			Updates: []UpdateRow{{PK: map[string]any{"id": 1}, Defaults: []string{column}}},
		})
		return err
	}
	if err := edit("name"); err != nil {
		t.Fatal(err)
	}
	if got := f.name("", 1); got != "none" {
		t.Errorf("name = %q, want its default", got)
	}
	if err := edit("nope"); err == nil {
		t.Error("an unknown column was accepted")
	}
}
