package redis

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestWholeRunes(t *testing.T) {
	for in, want := range map[string]string{
		"": "", "abc": "abc", "ağ": "ağ", "ağ"[:2]: "a", "a€"[:3]: "a", "a😀"[:4]: "a", "a😀": "a😀", "\xff\xfe": "\xff\xfe",
	} {
		if got := wholeRunes(in); got != want {
			t.Errorf("wholeRunes(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestReplySizeIsLimited(t *testing.T) {
	var tooLarge *ReplyTooLargeError
	for name, reply := range map[string]string{
		"one value":     fmt.Sprintf("$%d\r\n", maxReplyBytes+1), // the rest is never asked for
		"an array":      "*1000000\r\n",
		"huge array":    "*9223372036854775807\r\n",
		"many together": "*3\r\n" + strings.Repeat(fmt.Sprintf("$%d\r\n%s\r\n", 12<<20, strings.Repeat("x", 12<<20)), 3),
	} {
		if _, err := readReply(bufio.NewReader(strings.NewReader(reply))); !errors.As(err, &tooLarge) {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func realRedis(t *testing.T) *Manager {
	port, _ := strconv.Atoi(os.Getenv("DATACC_TEST_REDIS_PORT"))
	if port == 0 {
		t.Skip("no Redis: set DATACC_TEST_REDIS_PORT")
	}
	m := NewManager(context.Background(), ConnectParams{Host: "127.0.0.1", Port: port, DB: 14})
	if !m.IsConnected() {
		t.Fatal("cannot connect")
	}
	t.Cleanup(m.Close)
	return m
}

func at(window string, db int) context.Context {
	return WithScope(context.Background(), Scope{DB: &db, Window: window})
}

func run(t *testing.T, m *Manager, ctx context.Context, cmd string) CommandResponse {
	t.Helper()
	r, err := m.ExecuteCommand(ctx, cmd, nil)
	if err != nil {
		t.Fatalf("%s: %v", cmd, err)
	}
	return r
}

func TestWindowsDoNotShareTheirDatabase(t *testing.T) {
	m := realRedis(t)
	key := fmt.Sprintf("datacc_test:%d", time.Now().UnixNano())
	a, b := at("a", 14), at("b", 15)
	t.Cleanup(func() { run(t, m, a, "DEL "+key); run(t, m, b, "DEL "+key) })
	for i := range 20 { // in turns
		for ctx, want := range map[context.Context]string{a: "from a", b: "from b"} {
			if _, err := m.MutateKey(ctx, MutateKeyRequest{Key: key, Value: want}); err != nil {
				t.Fatal(err)
			}
			if d, err := m.GetKey(ctx, key); err != nil || *d.StringValue != want {
				t.Fatalf("round %d: %+v, %v, want %q", i, d, err, want)
			}
		}
	}
	// SELECT in one console moves that window only.
	if r := run(t, m, a, "SELECT 15"); r.DB != 15 {
		t.Errorf("after SELECT 15: %+v", r)
	}
	if r := run(t, m, a, "GET "+key); r.Result != "from a" { // the window still says 14
		t.Errorf("a: %+v", r)
	}
	if r := run(t, m, b, "GET "+key); r.Result != "from b" {
		t.Errorf("b: %+v", r)
	}
	if info, err := m.SelectDB(context.Background(), 15); err != nil || info.DB != 15 || m.SessionInfo().DB != 14 {
		t.Errorf("SelectDB: %+v, %v; session is now on %d", info, err, m.SessionInfo().DB)
	}
	// MULTI holds back only its own console.
	run(t, m, a, "MULTI")
	if r := run(t, m, b, "GET "+key); r.Result != "from b" {
		t.Errorf("b during a transaction of a: %+v", r)
	}
	run(t, m, a, "DISCARD")
}

func TestWaitingCommandHoldsUpNobody(t *testing.T) {
	m := realRedis(t)
	done := make(chan struct{})
	go func() {
		defer close(done)
		_, _ = m.ExecuteCommand(at("a", 14), "BLPOP datacc_test_nothing 1.5", nil)
	}()
	time.Sleep(200 * time.Millisecond)
	start := time.Now()
	m.IsConnected()
	run(t, m, at("b", 14), "PING")
	if _, err := m.ScanKeys(at("a", 14), "*", "0", 10); err != nil {
		t.Error(err)
	}
	if took := time.Since(start); took > time.Second {
		t.Errorf("others waited %s", took)
	}
	<-done
	start = time.Now()
	go func() { _, _ = m.ExecuteCommand(at("a", 14), "BLPOP datacc_test_nothing 8", nil) }()
	time.Sleep(200 * time.Millisecond)
	m.Close()
	if took := time.Since(start); took > time.Second {
		t.Errorf("Close took %s", took)
	}
}

func TestLargeValues(t *testing.T) {
	m := realRedis(t)
	ctx := at("a", 14)
	run(t, m, ctx, "DEL datacc_test:big")
	run(t, m, ctx, fmt.Sprintf("SETRANGE datacc_test:big %d x", 40<<20-1)) // zeros, and an x
	t.Cleanup(func() { run(t, m, ctx, "DEL datacc_test:big") })
	d, err := m.GetKey(ctx, "datacc_test:big")
	if err != nil || !d.Truncated || d.IsBinary || d.Size != 40<<20 || len(*d.StringValue) > maxStringBytes || len(*d.StringValue) < maxStringBytes-4 {
		t.Errorf("size %d, truncated %v, binary %v, %v", d.Size, d.Truncated, d.IsBinary, err)
	}
	if r := run(t, m, ctx, "GET datacc_test:big"); r.ResultType != "error" || !strings.Contains(r.Formatted, "larger than 32 MB") {
		t.Errorf("GET of a large value: %.100s", r.Formatted)
	}
	if r := run(t, m, ctx, "PING"); r.Result != "PONG" {
		t.Errorf("the console does not recover: %+v", r)
	}
}

func TestManyWindowsDoNotCloseEachOthersCommands(t *testing.T) {
	m := realRedis(t)
	errs := make(chan error)
	for w := range 3 * maxConsoles {
		go func() {
			ctx := at(fmt.Sprint("window", w), 14)
			for range 50 {
				if _, err := m.ExecuteCommand(ctx, "PING", nil); err != nil {
					errs <- err
					return
				}
			}
			errs <- nil
		}()
	}
	for range 3 * maxConsoles {
		if err := <-errs; err != nil {
			t.Error(err)
		}
	}
	m.consoles.mu.Lock()
	defer m.consoles.mu.Unlock()
	if n := len(m.consoles.byWindow); n > maxConsoles {
		t.Errorf("%d consoles stayed open", n)
	}
}
