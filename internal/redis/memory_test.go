package redis

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"
)

func TestMemoryUsage(t *testing.T) {
	m, ctx, other := guardRedis(t)
	other("EVAL", "for i=1,1500 do redis.call('SET','user:'..i,'x') end", "0")
	other("SET", "big", strings.Repeat("x", 100000), "EX", "500")
	other("HSET", "cart:1", "a", "1")

	read := func(pattern string) (map[string]KeyMemory, int) {
		t.Helper()
		all, cursor, scanned := map[string]KeyMemory{}, "0", 0
		for first := true; first || cursor != "0"; first = false {
			p, err := m.MemoryUsage(ctx, pattern, cursor)
			if err != nil {
				t.Fatal(err)
			}
			if (p.Server != nil) != first {
				t.Errorf("server memory at cursor %s: %+v", cursor, p.Server)
			}
			if first && (p.Server.Used == 0 || p.Server.Policy == "") {
				t.Errorf("server memory: %+v", p.Server)
			}
			if p.DBSize != 1502 {
				t.Errorf("dbSize is %d", p.DBSize)
			}
			for _, k := range p.Keys {
				all[k.Key] = k
			}
			cursor, scanned = p.Cursor, scanned+p.Scanned
		}
		return all, scanned
	}
	all, scanned := read("")
	if len(all) != 1502 || scanned < 1502 {
		t.Errorf("%d keys, %d scanned", len(all), scanned)
	}
	if b := all["big"]; b.Bytes < 100000 || b.Type != "string" || b.TTL < 490 {
		t.Errorf("big: %+v", b)
	}
	if c := all["cart:1"]; c.Type != "hash" || c.TTL != -1 || c.Bytes == 0 {
		t.Errorf("cart: %+v", c)
	}
	if some, _ := read("cart:*"); len(some) != 1 {
		t.Errorf("%d keys match", len(some))
	}
}

func TestMemoryUsageDoesNotTouchKeys(t *testing.T) {
	m, ctx, other := guardRedis(t)
	other("SET", "old", "x")
	time.Sleep(1100 * time.Millisecond)
	if _, err := m.MemoryUsage(ctx, "", ""); err != nil {
		t.Fatal(err)
	}
	if idle := other("OBJECT", "IDLETIME", "old").Int; idle < 1 {
		t.Fatalf("the key counts as used %d s ago", idle)
	}
}

func TestMemoryUsageThatIsNotAllowed(t *testing.T) {
	m, ctx, other := guardRedis(t)
	other("SET", "a", "x")
	other("ACL", "SETUSER", "nomem", "on", ">pw", "~*", "+@all", "-memory")
	t.Cleanup(func() { other("ACL", "DELUSER", "nomem") })
	p := m.SessionInfo()
	limited := NewManager(ctx, ConnectParams{Host: p.Host, Port: p.Port, Username: "nomem", Password: "pw", DB: 14})
	defer limited.Close()
	var cmdErr *RedisCommandError
	if _, err := limited.MemoryUsage(ctx, "", ""); !errors.As(err, &cmdErr) {
		t.Fatalf("got %v", err)
	}
}

func TestPauseGrowsWithTheTimeAPageTook(t *testing.T) {
	for took, want := range map[time.Duration]time.Duration{
		0:                      memoryMinPause,
		20 * time.Millisecond:  60 * time.Millisecond,
		300 * time.Millisecond: 900 * time.Millisecond,
		5 * time.Second:        memoryMaxPause,
	} {
		if got := pauseAfter(took); got != want {
			t.Errorf("pauseAfter(%s) = %s, want %s", took, got, want)
		}
	}
}

func TestPaceHoldsForAllWindows(t *testing.T) {
	var p pace
	begin := time.Now()
	for range 3 {
		done := make(chan error)
		go func() {
			err := p.begin(context.Background())
			if err == nil {
				p.end(10 * time.Millisecond)
			}
			done <- err
		}()
		if err := <-done; err != nil {
			t.Fatal(err)
		}
	}
	if d := time.Since(begin); d < 60*time.Millisecond { // two pauses
		t.Errorf("three pages took only %s", d)
	}

	// Who stops waiting does not hold up the next one.
	p.next = time.Now().Add(time.Hour)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Millisecond)
	defer cancel()
	if err := p.begin(ctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatal(fmt.Sprint(err))
	}
	p.next = time.Time{}
	if err := p.begin(context.Background()); err != nil {
		t.Fatal(err)
	}
	p.end(0)
}
