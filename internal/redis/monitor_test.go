package redis

import (
	"bufio"
	"context"
	"errors"
	"strings"
	"testing"
	"time"
)

func TestMonitorLines(t *testing.T) {
	const from = `+1700000000.123456 [3 10.0.0.7:50000] `
	cases := []struct{ line, name, args string }{
		{`"get" "user:1"`, "GET", `user:1`},
		{`"PING"`, "PING", ``},
		{`"set" "k" ""`, "SET", `k ""`},
		{`"set" "a b" "say \"hi\"\n"`, "SET", `"a b" "say \"hi\"\n"`},
		{`"set" "k" "\xc5\x9feyd \xc3\xa7ay"`, "SET", `k "şeyd çay"`},
		{`"set" "\xc5\x9f" "\xff\x00"`, "SET", `ş "\xff\x00"`},
		{`"set" "k" "\\xc5\\x9f"`, "SET", `k "\\xc5\\x9f"`}, // the text \xc5, not a letter
		{`"set" "k" "] \"x"`, "SET", `k "] \"x"`},
	}
	for _, c := range cases {
		got, ok := parseMonitorLine(from+c.line, false)
		if !ok || got.Name != c.name || got.Args != c.args || got.DB != 3 || got.Client != "10.0.0.7:50000" || got.Time != 1700000000123 || got.Truncated {
			t.Errorf("%s: %+v %t", c.line, got, ok)
		}
	}
	for line, client := range map[string]string{`+1.5 [0 lua] "get" "a"`: "lua", `+1.5 [0 unix:/tmp/r.sock] "get" "a"`: "unix:/tmp/r.sock", `+1.5 [0 [::1]:5000] "get" "a"`: "[::1]:5000"} {
		if got, ok := parseMonitorLine(line, false); !ok || got.Client != client || got.Args != "a" {
			t.Errorf("%s: %+v %t", line, got, ok)
		}
	}
	for _, line := range []string{"+OK", "", "+x [0 lua] \"get\"", "+1.5 [0 lua]"} {
		if got, ok := parseMonitorLine(line, false); ok {
			t.Errorf("%q: %+v", line, got)
		}
	}
	long, ok := parseMonitorLine(from+`"set" "k" "`+strings.Repeat(`\xc3\xa9`, maxCommandBytes), true)
	if !ok || !long.Truncated || len(long.Args) > maxCommandBytes || !strings.HasPrefix(long.Args, `k "éé`) {
		t.Errorf("long: %d %+v", len(long.Args), long)
	}
}

func TestLongLinesAreNotKept(t *testing.T) {
	r := bufio.NewReaderSize(strings.NewReader("abc\r\n"+strings.Repeat("x", 1000)+"\r\nabcd\r\n\r\nrest"), 16)
	for _, want := range []struct {
		line string
		size int
	}{{"abc", 3}, {"xxxx", 1000}, {"abcd", 4}, {"", 0}} {
		if line, size, err := readLongLine(r, 4); line != want.line || size != want.size || err != nil {
			t.Errorf("got %q %d %v, want %+v", line, size, err, want)
		}
	}
	if _, _, err := readLongLine(r, 4); err == nil {
		t.Error("a line without an end was taken")
	}
}

type watcher struct {
	batches chan MonitorBatch
	err     chan error
	stop    context.CancelFunc
}

func watch(t *testing.T, m *Manager, seconds int) *watcher {
	t.Helper()
	ctx, stop := context.WithCancel(context.Background())
	w := &watcher{make(chan MonitorBatch, 1000), make(chan error, 1), stop}
	t.Cleanup(stop)
	go func() {
		w.err <- m.Monitor(ctx, MonitorRequest{Seconds: seconds}, func(b MonitorBatch) error { w.batches <- b; return nil })
	}()
	select {
	case b := <-w.batches:
		if len(b.Commands) != 0 {
			t.Fatalf("first batch: %+v", b)
		}
	case err := <-w.err:
		t.Fatal(err)
	}
	return w
}

func (w *watcher) ended(t *testing.T) error {
	t.Helper()
	select {
	case err := <-w.err:
		return err
	case <-time.After(8 * time.Second):
		t.Fatal("it did not end")
		return nil
	}
}

// calm waits until Redis has forgotten what the tests before made it do.
func calm(t *testing.T, m *Manager) {
	t.Helper()
	for range 100 {
		m.mu.Lock()
		err := m.conn.refuseIfBusy(context.Background())
		m.unlock()
		if err == nil {
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
	t.Fatal("Redis stays busy")
}

func monitors(other func(...string) RESPValue) int {
	return strings.Count(other("CLIENT", "LIST").Str, " cmd=monitor ")
}

func TestMonitor(t *testing.T) {
	m, _, other := guardRedis(t)
	calm(t, m)
	w := watch(t, m, 0)
	var bad *BadRequestError
	if err := m.Monitor(context.Background(), MonitorRequest{}, nil); !errors.As(err, &bad) {
		t.Errorf("a second one: %v", err)
	}
	other("SET", "greeting", "hello world")
	other("SET", "big", strings.Repeat("x", 300000))
	var got []MonitorCommand
	for timeout := time.After(5 * time.Second); len(got) < 2; {
		select {
		case b := <-w.batches:
			for _, c := range b.Commands {
				if c.Name == "SET" && c.DB == 14 {
					got = append(got, c)
				}
			}
		case <-timeout:
			t.Fatalf("got %+v", got)
		}
	}
	if c := got[0]; c.Args != `greeting "hello world"` || c.Truncated || time.Since(time.UnixMilli(c.Time)) > time.Minute {
		t.Errorf("%+v", c)
	}
	if c := got[1]; !c.Truncated || len(c.Args) != maxCommandBytes {
		t.Errorf("%d bytes, truncated %t", len(c.Args), c.Truncated)
	}
	w.stop()
	if err := w.ended(t); !errors.Is(err, context.Canceled) {
		t.Errorf("ended with %v", err)
	}
	for i := 0; monitors(other) != 0; i++ {
		if i == 50 {
			t.Fatal("Redis still has the monitor")
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func TestMonitorEndsByItself(t *testing.T) {
	m, ctx, other := guardRedis(t)
	calm(t, m)
	w := watch(t, m, 1)
	if err := w.ended(t); err != nil {
		t.Errorf("after its time: %v", err)
	}
	var last MonitorBatch
	for len(w.batches) > 0 {
		last = <-w.batches
	}
	if !last.Done {
		t.Errorf("last batch: %+v", last)
	}

	w = watch(t, m, 60)
	p := m.SessionInfo()
	if _, err := m.Connect(ctx, ConnectParams{Host: p.Host, Port: p.Port, DB: p.DB}); err != nil {
		t.Fatal(err)
	}
	if err := w.ended(t); !errors.Is(err, errSubscriptionClosed) {
		t.Errorf("after another connection: %v", err)
	}

	for _, seconds := range []int{-1, 301} {
		var bad *BadRequestError
		if err := m.Monitor(ctx, MonitorRequest{Seconds: seconds}, nil); !errors.As(err, &bad) {
			t.Errorf("%d seconds: %v", seconds, err)
		}
	}
	if n := monitors(other); n != 0 {
		t.Errorf("%d monitors are left", n)
	}
}

func TestMonitorSparesABusyRedis(t *testing.T) {
	m, ctx, other := guardRedis(t)
	protected := func(err error) bool {
		var cmdErr *RedisCommandError
		return errors.As(err, &cmdErr) && strings.Contains(cmdErr.Message, "to protect Redis")
	}
	const flood = "for i=1,20000 do redis.call('GET','a') end"

	calm(t, m)
	w := watch(t, m, 60)
	other("EVAL", flood, "0")
	if err := w.ended(t); !protected(err) {
		t.Errorf("many commands: %v", err)
	}
	calm(t, m)
	w = watch(t, m, 60)
	other("SET", "big", strings.Repeat("x", 3<<20))
	if err := w.ended(t); !protected(err) {
		t.Errorf("many bytes: %v", err)
	}

	// Redis measures itself over 1.6 s, so it is kept busy until it says so.
	calm(t, m)
	for range 100 {
		m.mu.Lock()
		busy := m.conn.refuseIfBusy(ctx)
		m.unlock()
		if busy != nil {
			break
		}
		cmds := make([][]string, 2000)
		for i := range cmds {
			cmds[i] = []string{"PING"}
		}
		m.mu.Lock()
		_, _ = m.pipelineLocked(ctx, cmds)
		m.unlock()
		time.Sleep(20 * time.Millisecond)
	}
	err := m.Monitor(ctx, MonitorRequest{}, func(MonitorBatch) error { t.Error("it began"); return nil })
	if !protected(err) {
		t.Errorf("a busy Redis: %v", err)
	}
}
