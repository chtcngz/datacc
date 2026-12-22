package db

import (
	"context"
	"errors"
	"io"
	"testing"
	"time"
)

func TestIsPileUp(t *testing.T) {
	for _, c := range []struct {
		before, now int
		want        bool
	}{{0, 5, false}, {0, 6, true}, {3, 8, false}, {3, 9, true}, {20, 30, false}, {20, 40, true}} {
		if got := isPileUp(c.before, c.now); got != c.want {
			t.Errorf("from %d to %d: %v", c.before, c.now, got)
		}
	}
}

func TestMonitorStopsLongQueriesAndPausesShortOnes(t *testing.T) {
	g := monitor{before: load{open: 4}, since: time.Now()}
	stopped := map[string]int{}
	query := func(name string, age time.Duration) (done func()) {
		q := &activeQuery{queryID: name}
		done = g.track(q, func(why BusyError) { stopped[name] = why.Now })
		r := g.queries[q]
		r.start = r.start.Add(-age)
		g.queries[q] = r
		return done
	}
	query("long", time.Second)
	short := query("short", 0)
	high := g.compare(load{open: 20}, 0)
	if high != 1 || g.busy() || len(stopped) != 0 {
		t.Fatalf("after one bad check: %d, %v", high, stopped)
	}
	high = g.compare(load{open: 20}, high)
	if !g.busy() || len(stopped) != 1 || stopped["long"] != 20 {
		t.Fatalf("after two: %d, %v", high, stopped)
	}
	time.Sleep(50 * time.Millisecond)
	short()
	start := time.Now()
	if err := g.rest(context.Background(), &activeQuery{}); err != nil || time.Since(start) < 150*time.Millisecond {
		t.Errorf("paused %s: %v", time.Since(start), err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	g.nextAt = time.Now().Add(time.Minute)
	if err := g.rest(ctx, &activeQuery{}); err == nil {
		t.Error("a cancelled query went on")
	}
	q := &activeQuery{cancelled: true}
	if err := g.rest(context.Background(), q); !errors.Is(err, ErrQueryCancelled) {
		t.Errorf("cancelled by the user: %v", err)
	}
	if high = g.compare(load{open: 5}, high); high != 0 || !g.busy() {
		t.Errorf("after a good check: %d", high)
	}
	g.busyUntil = time.Now()
	if err := g.rest(ctx, &activeQuery{}); err != nil {
		t.Errorf("not busy any more: %v", err)
	}
	// What lasts is the new normal.
	g.since = time.Now().Add(-calmMemory - time.Second)
	g.compare(load{open: 20}, 0)
	if high = g.compare(load{open: 20}, 0); high != 0 {
		t.Error("measured against an old state")
	}
}

func TestQueriesStartOneByOneOnAFullServer(t *testing.T) {
	ctx := context.Background()
	took := func(g *monitor) time.Duration {
		start := time.Now()
		if err := g.rest(ctx, &activeQuery{}); err != nil {
			t.Error(err)
		}
		return time.Since(start)
	}
	quiet := &monitor{watching: true, before: load{open: 2}}
	if a, b := took(quiet), took(quiet); a+b > firstLook/4 {
		t.Errorf("waited on a server with room: %s", a+b)
	}
	full := &monitor{watching: true, before: load{open: fullServer}}
	if a, b := took(full), took(full); a > firstLook/4 || b < firstLook*3/4 {
		t.Errorf("the first waited %s, the second %s", a, b)
	}
	// Done at once: the next need not wait.
	full.track(&activeQuery{}, nil)()
	if a := took(full); a > firstLook/4 {
		t.Errorf("after a quick one: %s", a)
	}
}

func TestSlowdown(t *testing.T) {
	for _, c := range []struct {
		before, now load
		want        int
	}{
		{load{20, 100}, load{20, 75}, 25},
		{load{20, 100}, load{20, 120}, 0},
		{load{20, 100}, load{10, 50}, 0}, // less to do
		{load{5, 100}, load{5, 50}, 0},   // not full: they would pile up
		{load{20, 0}, load{20, 50}, 0},
		{load{20, 100}, load{20, -1}, 0},
	} {
		if got := slowdown(c.before, c.now); got != c.want {
			t.Errorf("from %v to %v: %d%%", c.before, c.now, got)
		}
	}
}

func TestRateSince(t *testing.T) {
	now := time.Now()
	a := sample{now, map[string]int64{"1": 10, "2": 20, "3": 30, "4": 40, "5": 7}}
	b := sample{now.Add(500 * time.Millisecond), map[string]int64{"1": 60, "2": 70, "3": 80, "4": 40, "9": 1}}
	if got := b.rateSince(a); got != 100 {
		t.Errorf("rate %v", got)
	}
	if got := (sample{b.at, map[string]int64{"1": 60}}).rateSince(a); got != -1 {
		t.Errorf("rate of one connection %v", got)
	}
}

// crowd opens transactions of an application on the server until the test ends.
func crowd(t *testing.T, n int) {
	t.Helper()
	params := realServerParams(t)
	params.Limits = Limits{MaxConnections: ptr(n + consoleReserve), GiveWay: ptr(false)}
	app := NewManager(context.Background(), params)
	t.Cleanup(app.Close)
	for i := range n {
		id := string(rune('a' + i))
		if _, err := app.ExecuteQuery(context.Background(), QueryRequest{ConsoleRef: ConsoleRef{ConsoleID: id}, SQL: "SET application_name = 'app'; BEGIN; SELECT 1"}); err != nil {
			t.Fatal(err)
		}
	}
}

func TestQueryGivesWay(t *testing.T) {
	f := newConsoleFixture(t)
	const long = "SELECT count(*) FROM generate_series(1, 200000000)"
	done := make(chan error, 1)
	start := time.Now()
	go func() {
		_, err := f.try("", false, long)
		done <- err
	}()
	time.Sleep(200 * time.Millisecond)
	crowd(t, 10)
	var busy *BusyError
	if err := <-done; !errors.As(err, &busy) || busy.Now < busy.Before+6 {
		t.Fatalf("after %s: %v", time.Since(start), err)
	}
	if took := time.Since(start); took > 4*time.Second {
		t.Errorf("stopped only after %s", took)
	}
	begin := time.Now()
	if _, err := f.try("", false, long); !errors.As(err, &busy) || busy.Ago == 0 || time.Since(begin) > 100*time.Millisecond {
		t.Errorf("run again at once: %v", err)
	}
	// Others being there is no reason, only that they became more.
	time.Sleep(calmGap + 2*loadPoll)
	f.run("", "SELECT pg_sleep(1.5)")
}

// endless are rows that keep coming.
type endless struct{}

func (endless) Read(b []byte) (int, error) {
	time.Sleep(time.Millisecond)
	return copy(b, "5,x\n"), nil
}

func TestImportGivesWay(t *testing.T) {
	f := newConsoleFixture(t)
	made := f.table + "_big"
	done := make(chan error, 1)
	start := time.Now()
	go func() {
		_, err := f.m.ImportRows(context.Background(), ImportRequest{Schema: "public", Table: made, Columns: []string{"id", "name"},
			CreateSQL: "CREATE TABLE " + made + " (id int, name text)"}, endless{})
		done <- err
	}()
	time.Sleep(300 * time.Millisecond)
	crowd(t, 10)
	var busy *BusyError
	if err := <-done; !errors.As(err, &busy) || busy.Now < busy.Before+6 {
		t.Fatalf("after %s: %v", time.Since(start), err)
	}
	// The connection of the import is closed, and the server may need a moment to notice.
	for range 50 {
		if f.run("", "SELECT to_regclass('"+made+"')::text").Rows[0][0] == nil {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Error("the table of a stopped import stayed")
}

func TestExportGivesWay(t *testing.T) {
	f := newConsoleFixture(t)
	done := make(chan error, 1)
	go func() {
		done <- f.m.ExportQuery(context.Background(), io.Discard, ExportRequest{Format: "csv", QueryID: "big",
			SQL: "SELECT i, pg_sleep(0.01) FROM generate_series(1, 100000) i"}, nil)
	}()
	time.Sleep(300 * time.Millisecond)
	crowd(t, 10)
	var busy *BusyError
	if err := <-done; !errors.As(err, &busy) {
		t.Fatal(err)
	}
	if out := f.m.QueryStatus("big").Export; out == nil || out.Error != busy.Error() {
		t.Errorf("outcome: %+v", out)
	}
}
