package db

import (
	"context"
	"errors"
	"io"
	"strings"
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

func TestCalm(t *testing.T) {
	var c calm
	looks := 0
	begin := func(open int) load { return c.begin(open, func() float64 { looks++; return 100 }) }
	if got := begin(5); got != (load{open: 5}) || looks != 0 {
		t.Errorf("the first query: %v", got)
	}
	if got := begin(18); got.open != 5 {
		t.Errorf("next to another query: %v", got)
	}
	c.finish()
	c.finish()
	if got := begin(18); got.open != 5 {
		t.Errorf("right after the others: %v", got)
	}
	if got := begin(3); got.open != 3 {
		t.Errorf("when it became calmer: %v", got)
	}
	c.since = time.Now().Add(-calmMemory)
	if got := begin(18); got != (load{18, 100}) || looks != 1 {
		t.Errorf("after a long time: %v", got)
	}
	if got := begin(19); got != (load{18, 100}) || looks != 1 {
		t.Errorf("the rate is known: %v", got)
	}
	c.running, c.end = 0, time.Now().Add(-calmGap)
	if got := begin(20); got != (load{20, 100}) || looks != 2 {
		t.Errorf("after a pause: %v", got)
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
	f.m.getGuard().calm = calm{}
	f.run("", "SELECT pg_sleep(1.5)")
}

func TestPaceSlowsDownOnlyWhileBusy(t *testing.T) {
	p := &pace{ctx: context.Background()}
	copyAll := func() time.Duration {
		start := time.Now()
		_, _ = io.Copy(pacedWriter{io.Discard, p}, pacedReader{strings.NewReader(strings.Repeat("x", paceBytes)), &pace{ctx: context.Background()}})
		return time.Since(start)
	}
	if took := copyAll(); took > pacePause/2 {
		t.Errorf("not busy: %s", took)
	}
	p.busy.Store(true)
	if took := copyAll(); took < pacePause {
		t.Errorf("busy: %s", took)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	p.ctx = ctx
	if took := copyAll(); took > pacePause/2 {
		t.Errorf("cancelled: %s", took)
	}
}
