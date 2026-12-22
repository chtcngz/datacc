package main

import (
	"net/url"
	"testing"
)

func TestPercentile(t *testing.T) {
	v := []float64{1, 2, 3, 4, 5, 6, 7, 8, 9, 10}
	for p, want := range map[float64]float64{0: 1, 50: 5, 95: 10, 100: 10} {
		if got := percentile(v, p); got != want {
			t.Errorf("percentile(%v) = %v, want %v", p, got, want)
		}
	}
	if got := percentile(nil, 50); got != 0 {
		t.Errorf("percentile of nothing = %v, want 0", got)
	}
}

func TestMedianLeavesItsInputAlone(t *testing.T) {
	v := []float64{3, 1, 2}
	if got := median(v); got != 2 || v[0] != 3 {
		t.Errorf("median = %v, input now %v", got, v)
	}
}

// The load must never reach a server other than the local test one.
func TestPostgresIsAlwaysLocal(t *testing.T) {
	u, err := url.Parse(pgURL("app", "perf"))
	if err != nil {
		t.Fatal(err)
	}
	if u.Hostname() != "127.0.0.1" {
		t.Errorf("host = %q, want 127.0.0.1", u.Hostname())
	}
}
