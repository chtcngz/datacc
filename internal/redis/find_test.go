package redis

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestContainsPattern(t *testing.T) {
	for text, want := range map[string]string{
		"Us:1":  "*[uU][sS]:1*",
		"a*b":   "*[aA]*[bB]*",
		`[x]?\`: `*\[[xX]\]\?\\*`,
		"ğ9":    "*ğ9*",
	} {
		if got := containsPattern(text); got != want {
			t.Errorf("containsPattern(%q) = %q, want %q", text, got, want)
		}
	}
}

func TestFindKeys(t *testing.T) {
	m, ctx, other := guardRedis(t)
	other("EVAL", "for i=1,3000 do redis.call('SET','other:'..i,'x') end", "0")
	other("HSET", "Cart:7", "f", "v")
	other("SET", "old-cart:7:x", "v", "EX", "500")
	other("SET", "a[1]?", "v")

	find := func(text string) (KeysResponse, map[string]string) {
		t.Helper()
		found, cursor := map[string]string{}, "0"
		var first KeysResponse
		for i := 0; ; i++ {
			res, err := m.FindKeys(ctx, text, cursor)
			if err != nil {
				t.Fatal(err)
			}
			if i == 0 {
				first = res
			}
			for _, k := range res.Keys {
				found[k.Key] = k.Type
			}
			if cursor = res.Cursor; !res.HasMore {
				return first, found
			}
		}
	}
	if _, got := find("cart:7"); len(got) != 2 || got["Cart:7"] != "hash" || got["old-cart:7:x"] != "string" {
		t.Errorf("in both cases: %v", got)
	}
	if _, got := find("[1]?"); len(got) != 1 {
		t.Errorf("signs of a glob: %v", got)
	}
	if _, got := find("c*:x"); len(got) != 1 {
		t.Errorf("a * stands for anything: %v", got)
	}
	if first, got := find("nothing"); len(got) != 0 || first.Keys == nil || first.DBSize != 3003 {
		t.Errorf("%+v", first)
	}
	// The name typed in full comes first, before the keys that contain it.
	if first, _ := find("other:7"); first.Keys[0].Key != "other:7" || first.Keys[0].TTL != -1 {
		t.Errorf("%+v", first.Keys[:1])
	}
	if first, _ := find("other"); len(first.Keys) < findCount || !first.HasMore {
		t.Errorf("%d keys, more: %v", len(first.Keys), first.HasMore)
	}
	if res, err := m.FindKeys(ctx, " ", ""); err != nil || res.HasMore || len(res.Keys) != 0 {
		t.Errorf("nothing typed: %+v, %v", res, err)
	}
}

func TestFindKeysRestsBetweenRequests(t *testing.T) {
	m, ctx, _ := guardRedis(t)
	m.findPace.begin(ctx)
	m.findPace.end(50 * time.Millisecond)
	// What is typed on meanwhile gives up its place, and the next one still waits for the pause.
	gone, cancel := context.WithTimeout(ctx, 5*time.Millisecond)
	defer cancel()
	if _, err := m.FindKeys(gone, "k", "0"); !errors.Is(err, context.DeadlineExceeded) {
		t.Error(err)
	}
	began := time.Now()
	if _, err := m.FindKeys(ctx, "k", "0"); err != nil || time.Since(began) < 100*time.Millisecond {
		t.Errorf("waited %v, %v", time.Since(began), err)
	}
}
