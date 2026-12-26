package db

import (
	"archive/zip"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgconn"

	"datacc/internal/xlsx"
)

func TestLimitsOver(t *testing.T) {
	n := func(v int) *int { return &v }
	got, err := Limits{StatementTimeoutSec: n(0), MaxQueries: n(7)}.over(DefaultLimits())
	if err != nil || *got.StatementTimeoutSec != 0 || *got.MaxQueries != 7 || *got.LockTimeoutSec != 5 || *got.MaxConnections != 10 {
		t.Errorf("%+v, %v", got, err)
	}
	for _, bad := range []Limits{{StatementTimeoutSec: n(-1)}, {MaxQueries: n(0)}, {MaxConnections: n(2)}, {MaxConnections: n(1000)}} {
		if _, err := bad.over(DefaultLimits()); err == nil {
			t.Errorf("%+v passed", bad)
		}
	}
	none, _ := Limits{StatementTimeoutSec: n(0), LockTimeoutSec: n(0), IdleTxTimeoutSec: n(0)}.over(DefaultLimits())
	if sql := none.sessionSQL(); strings.Contains(sql, "timeout") {
		t.Errorf("no limits, but %q", sql)
	}
	live, _ := Limits{Live: ptr(true), MaxQueries: n(2)}.over(DefaultLimits())
	if !*live.ReadOnly || *live.StatementTimeoutSec != 10 || *live.MaxQueries != 2 {
		t.Errorf("live: %+v", live)
	}
	if off, _ := (Limits{Live: ptr(false), ReadOnly: ptr(false)}).over(LiveLimits()); *off.Live || *off.ReadOnly {
		t.Errorf("live turned off: %+v", off)
	}
}

func TestIsSingleRead(t *testing.T) {
	for sql, want := range map[string]bool{
		"SELECT 1": true, " -- x\n select 1 ;\n": true, "(SELECT 1) UNION (SELECT 2)": true, "WITH a AS (SELECT 1) TABLE a": true,
		"VALUES (1)": true, "select*from t": true, "SELECT 1; SELECT 2": false, "INSERT INTO t VALUES (1) RETURNING *": false,
		"EXPLAIN ANALYZE SELECT 1": false, "": false, "-- only": false, "selected": false, "CALL p()": false,
	} {
		if got := isSingleRead(sql); got != want {
			t.Errorf("isSingleRead(%q) = %v", sql, got)
		}
	}
	for sql, want := range map[string]bool{"COMMIT": true, " rollback;": true, "END": true, "COMMIT; SELECT 1": false, "BEGIN": false, "": false} {
		if got := endsTransaction(sql); got != want {
			t.Errorf("endsTransaction(%q) = %v", sql, got)
		}
	}
}

func limitsFixture(t *testing.T, l Limits) *consoleFixture {
	params := realServerParams(t)
	params.Limits = l
	return newConsoleFixtureWith(t, params)
}

func sqlState(err error) string {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) {
		return pgErr.Code
	}
	return ""
}

func TestTimeLimits(t *testing.T) {
	one := 1
	f := limitsFixture(t, Limits{StatementTimeoutSec: &one, LockTimeoutSec: &one, MaxQueries: &one})

	for _, console := range []string{"", "c1"} {
		if _, err := f.try(console, false, "SELECT pg_sleep(20)"); sqlState(err) != "57014" {
			t.Errorf("console %q: long query: %v", console, err)
		}
	}
	// A reset connection has them again.
	f.run("", "SET statement_timeout = 0")
	for range 3 {
		if got := fmt.Sprint(f.run("", "SHOW statement_timeout").Rows[0][0]); got != "1s" {
			t.Errorf("after a reset: %s", got)
		}
	}
	// In a console the user can raise it.
	f.run("c1", "SET statement_timeout = '5s'")
	f.run("c1", "SELECT pg_sleep(1.2)")

	// Saving a row that someone else holds gives up.
	other := NewManager(context.Background(), realServerParams(t))
	defer other.Close()
	if _, err := other.ExecuteQuery(context.Background(), QueryRequest{ConsoleRef: ConsoleRef{ConsoleID: "o"}, SQL: "BEGIN; UPDATE " + f.table + " SET name = 'x' WHERE id = 1"}); err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	_, err := f.m.MutateData(context.Background(), MutateRequest{Schema: "public", Table: f.table, Updates: []UpdateRow{{PK: map[string]any{"id": 1}, Changes: map[string]any{"name": "y"}}}})
	if state := sqlState(err); state != "55P03" && state != "57014" || time.Since(start) > 3*time.Second {
		t.Errorf("save of a locked row after %s: %v", time.Since(start), err)
	}
}

func TestStricterServerLimitStays(t *testing.T) {
	f := limitsFixture(t, Limits{})
	role := "strict_" + f.table
	f.run("", "CREATE ROLE "+role+" LOGIN SUPERUSER PASSWORD 'p'; ALTER ROLE "+role+" SET statement_timeout = '7s'")
	t.Cleanup(func() { f.run("", "DROP ROLE "+role) })
	params := realServerParams(t)
	params.User, params.Password = role, "p"
	m := NewManager(context.Background(), params)
	defer m.Close()
	r, err := m.ExecuteQuery(context.Background(), QueryRequest{SQL: "SELECT current_setting('statement_timeout'), current_setting('lock_timeout')"})
	if err != nil || fmt.Sprint(r.Rows[0]) != "[7s 5s]" {
		t.Errorf("%v %v", r.Rows, err)
	}
}

func TestIdleTransactionIsClosed(t *testing.T) {
	one := 1
	f := limitsFixture(t, Limits{IdleTxTimeoutSec: &one})
	f.run("c1", "BEGIN; UPDATE {t} SET name = 'x' WHERE id = 1")
	time.Sleep(1500 * time.Millisecond)
	if _, err := f.try("c1", true, "COMMIT"); !errors.Is(err, ErrTransactionLost) {
		t.Errorf("after the idle limit: %v", err)
	}
	// The same when the server was the one to end it.
	f.run("c2", "SET idle_in_transaction_session_timeout = '200ms'; BEGIN")
	time.Sleep(500 * time.Millisecond)
	if _, err := f.try("c2", true, "COMMIT"); !errors.Is(err, ErrTransactionLost) {
		t.Errorf("ended by the server: %v", err)
	}
	f.run("c2", "SELECT 1")
}

func (f *consoleFixture) connections() int {
	f.Helper()
	n := f.run("", "SELECT count(*) FROM pg_stat_activity WHERE application_name = 'datacc' AND backend_type = 'client backend'").Rows[0][0]
	return int(n.(int64))
}

func TestConnectionBudget(t *testing.T) {
	max := 5
	f := limitsFixture(t, Limits{MaxConnections: &max})
	// Idle consoles make room, other databases count too.
	for i := range 12 {
		f.run(fmt.Sprintf("c%d", i), "SELECT 1")
	}
	other, err := f.m.InDatabase(context.Background(), "template1")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := other.ExecuteQuery(context.Background(), QueryRequest{SQL: "SELECT 1"}); err != nil {
		t.Fatal(err)
	}
	if n := f.connections(); n > max {
		t.Errorf("%d connections, limit %d", n, max)
	}
	// Open transactions are kept, and leave room for the rest of datacc.
	for i := range max - consoleReserve {
		f.run(fmt.Sprintf("tx%d", i), "BEGIN; SELECT 1")
	}
	start := time.Now()
	if _, err := f.try("one more", false, "SELECT 1"); !errors.Is(err, ErrConnectionLimit) {
		t.Errorf("beyond the budget after %s: %v", time.Since(start), err)
	}
	f.name("", 1)
	for i := range max - consoleReserve {
		if _, err := f.try(fmt.Sprintf("tx%d", i), true, "COMMIT"); err != nil {
			t.Errorf("transaction %d: %v", i, err)
		}
	}
	f.run("one more", "SELECT 1")
}

func TestQueryQueue(t *testing.T) {
	one := 1
	f := limitsFixture(t, Limits{MaxQueries: &one})
	ctx := context.Background()
	run := func(id, sql string) chan error {
		done := make(chan error, 1)
		go func() {
			_, err := f.m.ExecuteQuery(ctx, QueryRequest{SQL: sql, QueryID: id, Limit: 10})
			done <- err
		}()
		return done
	}
	status := func(id, state string, position int) {
		t.Helper()
		for range 400 {
			if s := f.m.QueryStatus(id); s.State == state && s.Position == position {
				return
			}
			time.Sleep(10 * time.Millisecond)
		}
		t.Fatalf("%s: %+v, want %s %d", id, f.m.QueryStatus(id), state, position)
	}
	long := run("long", "SELECT pg_sleep(60)")
	status("long", "running", 0)
	// Another long one is tried in the fast lane and then queues; a short one passes it.
	second := run("second", "SELECT pg_sleep(60), 2")
	status("second", "queued", 1)
	if err := <-run("short", "SELECT 1"); err != nil {
		t.Error(err)
	}
	third := run("third", "UPDATE "+f.table+" SET name = 'never' WHERE id = 1")
	status("third", "queued", 2)
	if ok, _ := f.m.Cancel(ctx, "third"); !ok {
		t.Error("a waiting query cannot be cancelled")
	}
	if err := <-third; !errors.Is(err, ErrQueryCancelled) {
		t.Errorf("cancelled while waiting: %v", err)
	}
	status("second", "queued", 1)
	_, _ = f.m.Cancel(ctx, "long")
	if err := <-long; !errors.Is(err, ErrQueryCancelled) {
		t.Errorf("cancelled: %v", err)
	}
	status("second", "running", 0)
	_, _ = f.m.Cancel(ctx, "second")
	<-second
	if got := f.name("", 1); got != "a" {
		t.Errorf("a cancelled query ran: %q", got)
	}
}

func TestStopsAtTheLimit(t *testing.T) {
	f := newConsoleFixture(t)
	const endless = "SELECT g, repeat('x', 100) FROM generate_series(1, 200000000) g"
	quick := func(what string, run func() (QueryResponse, error)) {
		t.Helper()
		start := time.Now()
		r, err := run()
		if err != nil || len(r.Rows) != 10 || !r.Truncated || time.Since(start) > 3*time.Second {
			t.Errorf("%s: %d rows in %s, %v", what, len(r.Rows), time.Since(start), err)
		}
	}
	// generate_series in FROM is spooled first, so the rows come from a join that streams.
	streaming := strings.Replace(endless, "generate_series(1, 200000000) g", "(SELECT a.oid::int8 AS g FROM pg_proc a, pg_proc b, pg_proc c) s", 1)
	quick("pooled", func() (QueryResponse, error) { return f.try("", false, streaming) })
	quick("console", func() (QueryResponse, error) { return f.try("c1", false, streaming) })
	f.run("c1", "BEGIN")
	quick("in a transaction", func() (QueryResponse, error) { return f.try("c1", true, streaming) })
	if r, err := f.try("c1", true, "UPDATE {t} SET name = 'kept' WHERE id = 1"); err != nil || r.TxStatus != TxActive {
		t.Fatalf("the transaction did not survive: %v %q", err, r.TxStatus)
	}
	f.run("c1", "COMMIT")

	// What a statement writes is not thrown away.
	f.run("", "CREATE SEQUENCE {t}_s; CREATE FUNCTION {t}_f(i int) RETURNS int LANGUAGE sql AS 'INSERT INTO {t} VALUES (i, pg_sleep(0.002)::text) RETURNING id'")
	t.Cleanup(func() { f.run("", "DROP FUNCTION {t}_f; DROP SEQUENCE {t}_s") })
	f.run("", "SELECT {t}_f(i) FROM generate_series(100, 300) i")
	if n := fmt.Sprint(f.run("", "SELECT count(*) FROM {t} WHERE id >= 100").Rows[0][0]); n != "201" {
		t.Errorf("%s of 201 rows were written", n)
	}
}

func TestResultSizeIsCapped(t *testing.T) {
	f := newConsoleFixture(t)
	r, err := f.m.ExecuteQuery(context.Background(), QueryRequest{SQL: "SELECT repeat('x', 1000000) FROM generate_series(1, 500)", Limit: 10000})
	if err != nil || !r.SizeCapped || !r.Truncated || len(r.Rows) < 20 || len(r.Rows) > 33 || len(r.Notices) != 1 {
		t.Errorf("%d rows, capped %v, notices %v, %v", len(r.Rows), r.SizeCapped, r.Notices, err)
	}
}

func TestExportStopsAtTheLimit(t *testing.T) {
	f := newConsoleFixture(t)
	start := time.Now()
	var wg sync.WaitGroup
	for range 3 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			var out strings.Builder
			err := f.m.ExportQuery(context.Background(), &out, ExportRequest{SQL: "SELECT a.oid FROM pg_proc a, pg_proc b, pg_proc c", Format: "csv", Limit: 1000}, nil)
			if n := strings.Count(out.String(), "\n"); err != nil || n != 1001 {
				t.Errorf("%d lines, %v", n, err)
			}
		}()
	}
	wg.Wait()
	if time.Since(start) > 5*time.Second {
		t.Errorf("took %s", time.Since(start))
	}
}

func TestLiveServerIsReadOnly(t *testing.T) {
	f := newConsoleFixture(t)
	params := realServerParams(t)
	params.Limits = Limits{Live: ptr(true)}
	m := NewManager(context.Background(), params)
	defer m.Close()
	run := func(console, sql string) (QueryResponse, error) {
		return m.ExecuteQuery(context.Background(), QueryRequest{ConsoleRef: ConsoleRef{ConsoleID: console}, SQL: strings.ReplaceAll(sql, "{t}", f.table), Limit: 10})
	}
	for _, console := range []string{"", "", "c1"} { // the second run is on a reset connection
		r, err := run(console, "SELECT * FROM {t}")
		if err != nil || r.Table.Editable || r.Columns[0].Editable || r.Table.ReadOnlyReason == nil {
			t.Errorf("console %q: %+v, %v", console, r.Table, err)
		}
		if _, err := run(console, "DELETE FROM {t}"); sqlState(err) != "25006" {
			t.Errorf("console %q: DELETE: %v", console, err)
		}
		if r, err := run(console, "SHOW max_parallel_workers_per_gather"); err != nil || fmt.Sprint(r.Rows[0][0]) != "0" {
			t.Errorf("console %q: %v %v", console, r.Rows, err)
		}
	}
	_, err := m.MutateData(context.Background(), MutateRequest{Schema: "public", Table: f.table, Deletes: []DeleteRow{{PK: map[string]any{"id": 1}}}})
	if sqlState(err) != "25006" {
		t.Errorf("save: %v", err)
	}
	if got := f.name("", 1); got != "a" {
		t.Errorf("row 1 is now %q", got)
	}
}

func TestBlockingTransactionEnds(t *testing.T) {
	f := limitsFixture(t, Limits{LockTimeoutSec: ptr(2)})
	other := NewManager(context.Background(), realServerParams(t)) // someone else, with more patience
	defer other.Close()
	f.run("c1", "BEGIN; UPDATE {t} SET name = 'x' WHERE id = 1")
	f.run("c2", "BEGIN; UPDATE {t} SET name = 'y' WHERE id = 2")
	start := time.Now()
	if _, err := other.ExecuteQuery(context.Background(), QueryRequest{SQL: "SET lock_timeout = '20s'; UPDATE " + f.table + " SET name = 'z' WHERE id = 1"}); err != nil {
		t.Errorf("the other: %v", err)
	}
	if took := time.Since(start); took > 4*time.Second {
		t.Errorf("the other waited %s", took)
	}
	_, err := f.try("c1", true, "COMMIT")
	if !errors.Is(err, ErrTransactionLost) || !strings.Contains(err.Error(), "waiting") {
		t.Errorf("the blocking one: %v", err)
	}
	if r, err := f.try("c2", true, "COMMIT"); err != nil || r.TxStatus != TxIdle { // it was in nobody's way
		t.Errorf("the harmless one: %v", err)
	}
	if got := f.name("", 1) + f.name("", 2); got != "zy" {
		t.Errorf("rows are now %q", got)
	}
}

// abortable is a client that takes nothing until it is aborted.
type stuckClient struct{ aborted chan struct{} }

func (c *stuckClient) Write([]byte) (int, error) {
	<-c.aborted
	return 0, errors.New("client is gone")
}
func (c *stuckClient) Abort() { close(c.aborted) }

func TestConnectAndCloseDoNotWaitForExports(t *testing.T) {
	params := realServerParams(t)
	m := NewManager(context.Background(), params)
	start := func(id string) chan error {
		done := make(chan error, 1)
		go func() {
			done <- m.ExportQuery(context.Background(), &stuckClient{make(chan struct{})}, ExportRequest{SQL: "SELECT repeat('x', 100000) FROM generate_series(1, 1000)", Format: "json", QueryID: id}, nil)
		}()
		time.Sleep(300 * time.Millisecond)
		return done
	}
	quick := func(what string, f func()) {
		t.Helper()
		begin := time.Now()
		f()
		if took := time.Since(begin); took > 2*time.Second {
			t.Errorf("%s took %s", what, took)
		}
	}
	first := start("e1")
	quick("connect", func() {
		if _, err := m.Connect(context.Background(), params); err != nil {
			t.Error(err)
		}
		if err := <-first; !errors.Is(err, ErrQueryCancelled) {
			t.Errorf("export: %v", err)
		}
	})
	if s := m.QueryStatus("e1"); s.State != "done" || s.Export == nil || s.Export.Error == "" {
		t.Errorf("status of the cut export: %+v", s)
	}
	second := start("e2")
	quick("close", m.Close)
	<-second
}

func TestExportOutcome(t *testing.T) {
	f := newConsoleFixture(t)
	export := func(id, sql string, limit int) ExportOutcome {
		t.Helper()
		var out strings.Builder
		_ = f.m.ExportQuery(context.Background(), &out, ExportRequest{SQL: sql, Format: "csv", Limit: limit, QueryID: id}, nil)
		s := f.m.QueryStatus(id)
		if s.State != "done" || s.Export == nil {
			t.Fatalf("%s: %+v", id, s)
		}
		return *s.Export
	}
	if o := export("all", "SELECT generate_series(1, 5)", 5); o != (ExportOutcome{Rows: 5}) {
		t.Errorf("whole: %+v", o)
	}
	if o := export("cut", "SELECT generate_series(1, 6)", 5); o != (ExportOutcome{Rows: 5, Truncated: true}) {
		t.Errorf("over the limit: %+v", o)
	}
	if o := export("fails", "SELECT 1/(i-4000) FROM generate_series(1, 9000) i", 0); o.Rows == 0 || !strings.Contains(o.Error, "division by zero") {
		t.Errorf("failed on the way: %+v", o)
	}
}

func TestExportFormats(t *testing.T) {
	f := newConsoleFixture(t)
	const sql = `SELECT 1 AS id, '' AS empty, NULL::text AS none, 'a "b", ş' AS note, 12.50::numeric AS n UNION ALL SELECT 2, ' x', 'y', E'1\n2', NULL ORDER BY 1`
	export := func(format string) (string, string, string) {
		t.Helper()
		var out strings.Builder
		var name, contentType string
		err := f.m.ExportQuery(context.Background(), &out, ExportRequest{SQL: sql, Format: format, Filename: "t"}, func(n, c string) { name, contentType = n, c })
		if err != nil {
			t.Fatalf("%s: %v", format, err)
		}
		return out.String(), name, contentType
	}
	// NULL is an empty field and an empty text a quoted one, so an import tells them apart.
	csv, name, _ := export("csv")
	if want := "id,empty,none,note,n\n1,\"\",,\"a \"\"b\"\", ş\",12.50\n2,\" x\",y,\"1\n2\",\n"; csv != want || name != "t.csv" {
		t.Errorf("%s: %q, want %q", name, csv, want)
	}
	file, name, contentType := export("xlsx")
	if name != "t.xlsx" || contentType != xlsx.ContentType {
		t.Errorf("%s %s", name, contentType)
	}
	z, err := zip.NewReader(strings.NewReader(file), int64(len(file)))
	if err != nil {
		t.Fatal(err)
	}
	sheet, err := fs.ReadFile(z, "xl/worksheets/sheet1.xml")
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{`<c r="A2"><v>1</v></c>`, `a "b", ş</t>`, `<c r="E2"><v>12.50</v></c>`, `<row r="3">`} {
		if !strings.Contains(string(sheet), want) {
			t.Errorf("no %s in %s", want, sheet)
		}
	}
	if err := f.m.ExportQuery(context.Background(), io.Discard, ExportRequest{SQL: sql, Format: "xml"}, nil); err == nil {
		t.Error("an unknown format is taken")
	}
}
