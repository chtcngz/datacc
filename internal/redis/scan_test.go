package redis

import (
	"slices"
	"testing"
)

func TestScanKeysGoesOnUntilItFindsMatches(t *testing.T) {
	m, ctx, other := guardRedis(t)
	other("EVAL", "for i=1,20000 do redis.call('SET','other:'..i,'x') end", "0")
	for _, k := range []string{"t:1", "t:2", "t:3"} {
		other("HSET", k, "f", "v")
	}
	var found []string
	scanned, calls, cursor := 0, 0, "0"
	for first := true; first || cursor != "0"; first = false {
		res, err := m.ScanKeys(ctx, "t:*", cursor, 200)
		if err != nil {
			t.Fatal(err)
		}
		if res.HasMore != (res.Cursor != "0") || res.DBSize != 20003 {
			t.Errorf("%+v", res)
		}
		for _, k := range res.Keys {
			if k.Type != "hash" || k.TTL != -1 {
				t.Errorf("%+v", k)
			}
			found = append(found, k.Key)
		}
		cursor, scanned, calls = res.Cursor, scanned+res.Scanned, calls+1
	}
	slices.Sort(found)
	if !slices.Equal(slices.Compact(found), []string{"t:1", "t:2", "t:3"}) {
		t.Errorf("found %v", found)
	}
	// One SCAN of 200 keys an answer took a hundred.
	if scanned < 19000 || calls > 10 {
		t.Errorf("%d keys looked at in %d answers", scanned, calls)
	}
}

func TestScanKeysStopsAtTheCount(t *testing.T) {
	m, ctx, other := guardRedis(t)
	other("EVAL", "for i=1,5000 do redis.call('SET','k:'..i,'x') end", "0")
	for _, pattern := range []string{"*", "k:*"} {
		res, err := m.ScanKeys(ctx, pattern, "0", 200)
		if err != nil || len(res.Keys) < 200 || len(res.Keys) > 1500 || !res.HasMore {
			t.Errorf("%s: %d keys, more: %v, %v", pattern, len(res.Keys), res.HasMore, err)
		}
	}
}
