package redis

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"
)

func ptr[T any](v T) *T { return &v }

// guardRedis returns a manager, and a function that runs commands as somebody else.
func guardRedis(t *testing.T) (*Manager, context.Context, func(args ...string) RESPValue) {
	m := realRedis(t)
	ctx := at("guard", 14)
	other := func(args ...string) RESPValue {
		t.Helper()
		c, done := m.consoleOf(at("other", 14))
		defer done()
		v, err := c.doLocked(context.Background(), true, args...)
		if err != nil {
			t.Fatalf("%v: %v", args, err)
		}
		return v
	}
	other("FLUSHDB")
	t.Cleanup(func() { other("FLUSHDB") })
	return m, ctx, other
}

func TestChangesThatOthersMadeAreNotOverwritten(t *testing.T) {
	m, ctx, other := guardRedis(t)
	seed := func() {
		other("FLUSHDB")
		other("SET", "s", "new")
		other("HSET", "h", "f", "new", "g", "1")
		other("RPUSH", "l", "new", "b")
		other("SADD", "set", "here", "x")
		other("ZADD", "z", "2", "m", "1", "n")
		other("XADD", "x", "5-1", "a", "1")
		other("XADD", "x", "5-2", "a", "2")
	}
	old := ptr("old")
	cases := []struct {
		name    string
		req     MutateKeyRequest
		reason  string
		current string
	}{
		{"string", MutateKeyRequest{Key: "s", Op: "set", Value: "mine", Expected: &Expected{Type: "string", Value: old}}, ConflictChanged, "new"},
		{"string is a hash now", MutateKeyRequest{Key: "h", Op: "set", Value: "mine", Expected: &Expected{Type: "string", Value: old}}, ConflictType, ""},
		{"string is gone", MutateKeyRequest{Key: "no", Op: "set", Value: "mine", Expected: &Expected{Type: "string", Value: old}}, ConflictKeyGone, ""},
		{"new key exists", MutateKeyRequest{Key: "s", Op: "set", Value: "mine", Expected: &Expected{Type: "none"}}, ConflictKeyExists, ""},
		{"hash field", MutateKeyRequest{Key: "h", Op: "hset", Field: "f", Value: "mine", Expected: &Expected{Type: "hash", Value: old}}, ConflictChanged, "new"},
		{"new hash field exists", MutateKeyRequest{Key: "h", Op: "hset", Field: "f", Value: "mine", Expected: &Expected{Type: "hash", Absent: true}}, ConflictElementExists, "new"},
		{"hash field is gone", MutateKeyRequest{Key: "h", Op: "hset", Field: "no", Value: "mine", Expected: &Expected{Type: "hash", Value: old}}, ConflictElementGone, ""},
		{"delete a changed hash field", MutateKeyRequest{Key: "h", Op: "hdel", Field: "f", Expected: &Expected{Type: "hash", Value: old}}, ConflictChanged, "new"},
		{"hash is gone", MutateKeyRequest{Key: "no", Op: "hset", Field: "f", Expected: &Expected{Type: "hash", Absent: true}}, ConflictKeyGone, ""},
		{"list element", MutateKeyRequest{Key: "l", Op: "lset", Index: 0, Value: "mine", Expected: &Expected{Type: "list", Value: old}}, ConflictChanged, "new"},
		{"delete a moved list element", MutateKeyRequest{Key: "l", Op: "lrem_index", Index: 0, Expected: &Expected{Type: "list", Value: old}}, ConflictChanged, "new"},
		{"list element is gone", MutateKeyRequest{Key: "l", Op: "lset", Index: 9, Value: "mine", Expected: &Expected{Type: "list", Value: old}}, ConflictElementGone, ""},
		{"push to a list that is gone", MutateKeyRequest{Key: "no", Op: "rpush", Value: "mine", Expected: &Expected{Type: "list"}}, ConflictKeyGone, ""},
		{"set is gone", MutateKeyRequest{Key: "no", Op: "sadd", Value: "mine", Expected: &Expected{Type: "set"}}, ConflictKeyGone, ""},
		{"set member is gone", MutateKeyRequest{Key: "set", Op: "srem", Value: "no", Expected: &Expected{Type: "set"}}, ConflictElementGone, ""},
		{"new zset member exists", MutateKeyRequest{Key: "z", Op: "zadd", Score: "9", Value: "m", Expected: &Expected{Type: "zset", Absent: true}}, ConflictElementExists, "2"},
		{"delete a member with another score", MutateKeyRequest{Key: "z", Op: "zrem", Value: "m", Expected: &Expected{Type: "zset", Value: ptr("1")}}, ConflictChanged, "2"},
		{"stream is gone", MutateKeyRequest{Key: "no", Op: "xadd", HashEntries: []HashEntry{{"a", "1"}}, Expected: &Expected{Type: "stream"}}, ConflictKeyGone, ""},
		{"stream entry is gone", MutateKeyRequest{Key: "x", Op: "xdel", Field: "7-7", Expected: &Expected{Type: "stream"}}, ConflictElementGone, ""},
		{"TTL of a key that is gone", MutateKeyRequest{Key: "no", Op: "set_ttl", TTL: ptr(int64(60)), Expected: &Expected{Type: "string"}}, ConflictKeyGone, ""},
		{"rename a key that is gone", MutateKeyRequest{Key: "no", Op: "rename", NewKey: "no2", Expected: &Expected{Type: "string"}}, ConflictKeyGone, ""},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			seed()
			before := other("DUMP", c.req.Key)
			_, err := m.MutateKey(ctx, c.req)
			var conflict *ConflictError
			if !errors.As(err, &conflict) || conflict.Reason != c.reason {
				t.Fatalf("got %v, want a conflict with reason %s", err, c.reason)
			}
			current := ""
			if conflict.Current != nil {
				current = *conflict.Current
			}
			if current != c.current {
				t.Errorf("current is %q, want %q", current, c.current)
			}
			if after := other("DUMP", c.req.Key); after.Str != before.Str || after.Kind != before.Kind {
				t.Error("the key was changed")
			}
			if n := other("DBSIZE").Int; n != 6 {
				t.Errorf("there are %d keys, want 6", n)
			}
		})
	}
}

func TestExpectedChangesAreWritten(t *testing.T) {
	m, ctx, other := guardRedis(t)
	other("SET", "s", "old", "EX", "500")
	other("HSET", "h", "f", "old", "bin", "a\xff\xfeb")
	other("RPUSH", "l", "a", "b", "b")
	other("SADD", "set", "a", "b")
	other("ZADD", "z", "1.5", "m", "1", "n")
	other("XADD", "x", "5-1", "a", "1")
	other("XADD", "x", "5-2", "a", "2")

	do := func(req MutateKeyRequest) KeyDetailResponse {
		t.Helper()
		d, err := m.MutateKey(ctx, req)
		if err != nil {
			t.Fatalf("%s %s: %v", req.Op, req.Key, err)
		}
		return d
	}
	if d := do(MutateKeyRequest{Key: "s", Op: "set", Value: "mine", Expected: &Expected{Type: "string", Value: ptr("old")}}); *d.StringValue != "mine" || d.TTL < 490 {
		t.Errorf("string: %+v", d)
	}
	do(MutateKeyRequest{Key: "h", Op: "hset", Field: "f", Value: "mine", Expected: &Expected{Type: "hash", Value: ptr("old")}})
	do(MutateKeyRequest{Key: "h", Op: "hset", Field: "g", Value: "2", Expected: &Expected{Type: "hash", Absent: true}})
	// The browser got a replacement character for each byte that is not UTF-8.
	d := do(MutateKeyRequest{Key: "h", Op: "hdel", Field: "bin", Expected: &Expected{Type: "hash", Value: ptr("a\ufffd\ufffdb")}})
	if fmt.Sprint(d.HashEntries) != "[{f mine} {g 2}]" {
		t.Errorf("hash: %v", d.HashEntries)
	}
	do(MutateKeyRequest{Key: "l", Op: "lset", Index: 0, Value: "A", Expected: &Expected{Type: "list", Value: ptr("a")}})
	if d := do(MutateKeyRequest{Key: "l", Op: "lrem_index", Index: 2, Expected: &Expected{Type: "list", Value: ptr("b")}}); fmt.Sprint(d.ListEntries) != "[{0 A} {1 b}]" {
		t.Errorf("list: %v", d.ListEntries)
	}
	do(MutateKeyRequest{Key: "set", Op: "sadd", Value: "c", Expected: &Expected{Type: "set"}})
	if d := do(MutateKeyRequest{Key: "set", Op: "srem", Value: "a", Expected: &Expected{Type: "set"}}); fmt.Sprint(d.SetMembers) != "[b c]" {
		t.Errorf("set: %v", d.SetMembers)
	}
	do(MutateKeyRequest{Key: "z", Op: "zadd", Score: "7", Value: "new", Expected: &Expected{Type: "zset", Absent: true}})
	if d := do(MutateKeyRequest{Key: "z", Op: "zrem", Value: "m", Expected: &Expected{Type: "zset", Value: ptr("1.5")}}); fmt.Sprint(d.ZSetEntries) != "[{n 1} {new 7}]" {
		t.Errorf("zset: %v", d.ZSetEntries)
	}
	if d := do(MutateKeyRequest{Key: "x", Op: "xdel", Field: "5-1", Expected: &Expected{Type: "stream"}}); len(d.StreamEntries) != 1 {
		t.Errorf("stream: %v", d.StreamEntries)
	}
	if d := do(MutateKeyRequest{Key: "h2", Op: "set", Type: "hash", HashEntries: []HashEntry{{"a", "1"}}, TTL: ptr(int64(90)), Expected: &Expected{Type: "none"}}); d.TTL != 90 {
		t.Errorf("new hash: %+v", d)
	}
	// The last element takes the key with it.
	if d := do(MutateKeyRequest{Key: "h2", Op: "hdel", Field: "a", Expected: &Expected{Type: "hash", Value: ptr("1")}}); d.Type != "none" {
		t.Errorf("emptied hash: %+v", d)
	}
}

func TestExpiredKeyDoesNotComeBack(t *testing.T) {
	m, ctx, other := guardRedis(t)
	other("SET", "session", "a", "PX", "50")
	time.Sleep(80 * time.Millisecond)
	_, err := m.MutateKey(ctx, MutateKeyRequest{Key: "session", Op: "set", Value: "b", Expected: &Expected{Type: "string", Value: ptr("a")}})
	var conflict *ConflictError
	if !errors.As(err, &conflict) || conflict.Reason != ConflictKeyGone {
		t.Fatalf("got %v", err)
	}
	if other("EXISTS", "session").Int != 0 {
		t.Fatal("the key is back")
	}
}

func TestLargeReplacementIsNotRead(t *testing.T) {
	m, ctx, other := guardRedis(t)
	other("SETRANGE", "s", fmt.Sprint(40<<20), "x") // more than a reply may have
	_, err := m.MutateKey(ctx, MutateKeyRequest{Key: "s", Op: "set", Value: "b", Expected: &Expected{Type: "string", Value: ptr("a")}})
	var conflict *ConflictError
	if !errors.As(err, &conflict) || conflict.Reason != ConflictChanged || conflict.Current != nil {
		t.Fatalf("got %v", err)
	}
}

// Every writer adds 1 to what it has read, and tries again after a conflict. No step may be lost.
func TestConcurrentWritersLoseNothing(t *testing.T) {
	m, _, other := guardRedis(t)
	other("HSET", "h", "n", "0", "noise", "0")
	port := m.SessionInfo().Port
	const writers, steps = 4, 25
	var wg sync.WaitGroup
	for w := range writers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			mine := NewManager(context.Background(), ConnectParams{Host: "127.0.0.1", Port: port, DB: 14})
			defer mine.Close()
			for done := 0; done < steps; {
				d, err := mine.GetKey(context.Background(), "h")
				if err != nil {
					t.Error(err)
					return
				}
				var n int
				_, _ = fmt.Sscan(d.HashEntries[0].Value, &n)
				_, err = mine.MutateKey(context.Background(), MutateKeyRequest{Key: "h", Op: "hset", Field: "n", Value: fmt.Sprint(n + 1),
					Expected: &Expected{Type: "hash", Value: &d.HashEntries[0].Value}})
				var conflict *ConflictError
				switch {
				case err == nil:
					done++
				case !errors.As(err, &conflict):
					t.Errorf("writer %d: %v", w, err)
					return
				}
			}
		}()
	}
	wg.Wait()
	if got := other("HGET", "h", "n").Str; got != fmt.Sprint(writers*steps) {
		t.Fatalf("n is %s, want %d", got, writers*steps)
	}
}

func TestConflictLeavesTheConnectionUsable(t *testing.T) {
	m, ctx, other := guardRedis(t)
	other("SET", "s", "new")
	_, err := m.MutateKey(ctx, MutateKeyRequest{Key: "s", Op: "set", Value: "b", Expected: &Expected{Type: "string", Value: ptr("old")}})
	if err == nil || !strings.Contains(err.Error(), "changed by someone else") {
		t.Fatalf("got %v", err)
	}
	other("SET", "s", "newer") // would fail the next transaction if the key was still watched
	other("SET", "t", "1")
	if _, err := m.MutateKey(ctx, MutateKeyRequest{Key: "t", Op: "set", Value: "2", Expected: &Expected{Type: "string", Value: ptr("1")}}); err != nil {
		t.Fatal(err)
	}
	// An error inside the transaction is reported, and is no conflict.
	other("ZADD", "z", "1", "m")
	_, err = m.MutateKey(ctx, MutateKeyRequest{Key: "z", Op: "zadd", Score: "abc", Value: "k", Expected: &Expected{Type: "zset", Absent: true}})
	var cmdErr *RedisCommandError
	if !errors.As(err, &cmdErr) || !strings.Contains(cmdErr.Message, "float") {
		t.Fatalf("got %v", err)
	}
}

func TestNewStream(t *testing.T) {
	m, ctx, other := guardRedis(t)
	create := MutateKeyRequest{Key: "x", Op: "set", Type: "stream", Field: " 5-1 ", TTL: ptr(int64(90)), Expected: &Expected{Type: "none"},
		HashEntries: []HashEntry{{"type", "order"}, {"id", ""}}}
	d, err := m.MutateKey(ctx, create)
	if err != nil || d.Type != "stream" || d.TTL != 90 || fmt.Sprint(d.StreamEntries) != "[{5-1 map[id: type:order]}]" {
		t.Errorf("%+v %v", d, err)
	}
	var conflict *ConflictError
	if _, err := m.MutateKey(ctx, create); !errors.As(err, &conflict) || conflict.Reason != ConflictKeyExists {
		t.Errorf("it exists already: %v", err)
	}
	create.Key, create.Field, create.TTL = "y", "", nil
	if d, err := m.MutateKey(ctx, create); err != nil || d.TTL != -1 || len(d.StreamEntries) != 1 || len(d.StreamEntries[0].ID) < 15 {
		t.Errorf("an ID from the time: %+v %v", d, err)
	}
	create.Key, create.Field = "z", "not-an-id"
	var refused *RedisCommandError
	if _, err := m.MutateKey(ctx, create); !errors.As(err, &refused) || other("EXISTS", "z").Int != 0 {
		t.Errorf("a wrong ID: %v", err)
	}
	for _, entries := range [][]HashEntry{nil, {{"", "1"}}} {
		create.HashEntries = entries
		var bad *BadRequestError
		if _, err := m.MutateKey(ctx, create); !errors.As(err, &bad) {
			t.Errorf("%v: %v", entries, err)
		}
	}
}
