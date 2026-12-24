package redis

import (
	"errors"
	"strings"
	"testing"
	"time"
)

// fieldTTLRedis is guardRedis on a server whose hash fields can expire (Redis 7.4 and later).
func fieldTTLRedis(t *testing.T) (*Manager, func(req MutateKeyRequest) error, func(args ...string) RESPValue) {
	m, ctx, other := guardRedis(t)
	if v := other("COMMAND", "INFO", "HPEXPIREAT"); len(v.Array) == 0 || v.Array[0].Kind != RESPArray {
		t.Skip("this Redis has no TTL for hash fields")
	}
	return m, func(req MutateKeyRequest) error {
		_, err := m.MutateKey(ctx, req)
		return err
	}, other
}

func TestEditedHashFieldKeepsItsTTL(t *testing.T) {
	_, mutate, other := fieldTTLRedis(t)
	expireTime := func(field string) int64 {
		t.Helper()
		return other("HPEXPIRETIME", "h", "FIELDS", "1", field).Array[0].Int
	}
	cases := map[string]MutateKeyRequest{
		"checked":   {Key: "h", Op: "hset", Field: "f", Value: "new", Expected: &Expected{Type: "hash", Value: ptr("old")}},
		"overwrite": {Key: "h", Op: "hset", Field: "f", Value: "new"},
		"several":   {Key: "h", Op: "set", Type: "hash", HashEntries: []HashEntry{{"plain", "new"}, {"f", "new"}, {"added", "new"}}},
	}
	for name, req := range cases {
		t.Run(name, func(t *testing.T) {
			other("FLUSHDB")
			other("HSET", "h", "f", "old", "plain", "old", "untouched", "old")
			other("EXPIRE", "h", "5000")
			other("HPEXPIRE", "h", "500000", "FIELDS", "1", "f")
			other("HPEXPIRE", "h", "600000", "FIELDS", "1", "untouched")
			before, untouched := expireTime("f"), expireTime("untouched")
			if err := mutate(req); err != nil {
				t.Fatal(err)
			}
			if got := other("HGET", "h", "f").Str; got != "new" {
				t.Errorf("value is %q", got)
			}
			if got := expireTime("f"); got != before {
				t.Errorf("the field expires at %d, want %d", got, before)
			}
			if got := expireTime("untouched"); got != untouched {
				t.Errorf("the other field expires at %d, want %d", got, untouched)
			}
			if got := expireTime("plain"); got != -1 {
				t.Errorf("a field without a TTL got one: %d", got)
			}
			if ttl := other("TTL", "h").Int; ttl < 4900 {
				t.Errorf("the key's TTL is %d", ttl)
			}
		})
	}
}

func TestExpiredHashFieldDoesNotComeBack(t *testing.T) {
	_, mutate, other := fieldTTLRedis(t)
	other("HSET", "h", "f", "old", "g", "1")
	other("HPEXPIRE", "h", "50", "FIELDS", "1", "f")
	time.Sleep(80 * time.Millisecond)
	err := mutate(MutateKeyRequest{Key: "h", Op: "hset", Field: "f", Value: "new", Expected: &Expected{Type: "hash", Value: ptr("old")}})
	var conflict *ConflictError
	if !errors.As(err, &conflict) || conflict.Reason != ConflictElementGone {
		t.Fatalf("got %v", err)
	}
	if other("HEXISTS", "h", "f").Int != 0 {
		t.Fatal("the field is back")
	}
}

// A user who may not see the field's TTL must hear of it: the edit would remove the TTL.
func TestHashFieldTTLThatMayNotBeReadStopsTheEdit(t *testing.T) {
	m, _, other := fieldTTLRedis(t)
	other("HSET", "h", "f", "old")
	other("HPEXPIRE", "h", "500000", "FIELDS", "1", "f")
	other("ACL", "SETUSER", "nottl", "reset", "on", ">pw", "~*", "+@all", "-hpexpiretime")
	t.Cleanup(func() { other("ACL", "DELUSER", "nottl") })
	limited := NewManager(t.Context(), ConnectParams{Host: "127.0.0.1", Port: m.SessionInfo().Port, Username: "nottl", Password: "pw", DB: 14})
	defer limited.Close()
	for _, expected := range []*Expected{nil, {Type: "hash", Value: ptr("old")}} {
		_, err := limited.MutateKey(at("limited", 14), MutateKeyRequest{Key: "h", Op: "hset", Field: "f", Value: "new", Expected: expected})
		var cmdErr *RedisCommandError
		if !errors.As(err, &cmdErr) || !strings.HasPrefix(cmdErr.Message, "NOPERM") {
			t.Errorf("got %v", err)
		}
	}
	if got := other("HGET", "h", "f").Str; got != "old" {
		t.Errorf("value is %q", got)
	}
}
