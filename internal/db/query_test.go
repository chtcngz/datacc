package db

import (
	"context"
	"errors"
	"regexp"
	"strings"
	"testing"
)

func TestClampLimit(t *testing.T) {
	cases := []struct {
		in   int
		want int
	}{
		{-10, DefaultQueryLimit},
		{0, DefaultQueryLimit},
		{1, 1},
		{500, 500},
		{10000, MaxQueryLimit},
		{999999, MaxQueryLimit},
	}
	for _, tc := range cases {
		if got := ClampLimit(tc.in); got != tc.want {
			t.Errorf("ClampLimit(%d) = %d, want %d", tc.in, got, tc.want)
		}
	}
}

func TestGenerateUUIDv4(t *testing.T) {
	re := regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)
	a := GenerateUUIDv4()
	b := GenerateUUIDv4()
	if !re.MatchString(a) {
		t.Fatalf("invalid UUIDv4: %q", a)
	}
	if a == b {
		t.Fatalf("expected unique UUIDs, got duplicate %q", a)
	}
}

func TestNormalizeConnectParams(t *testing.T) {
	p, err := normalizeConnectParams(ConnectParams{Host: "db.local"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if p.Port != 5432 || p.User != "postgres" || p.Database != "postgres" || p.SSLMode != "prefer" {
		t.Fatalf("unexpected defaults: %+v", p)
	}

	if _, err := normalizeConnectParams(ConnectParams{}); err == nil {
		t.Fatal("expected error for empty host")
	}
	if _, err := normalizeConnectParams(ConnectParams{Host: "h", Port: 70000}); err == nil {
		t.Fatal("expected error for invalid port")
	}
	if _, err := normalizeConnectParams(ConnectParams{Host: "h", SSLMode: "bogus"}); err == nil {
		t.Fatal("expected error for invalid sslMode")
	}
}

func TestBuildDSNEscapesSpecialChars(t *testing.T) {
	dsn := buildDSN(ConnectParams{
		Host:     "::1",
		Port:     5433,
		User:     "u@name",
		Password: "p:w/d#1?x",
		Database: "my db",
		SSLMode:  "disable",
	})
	if !strings.HasPrefix(dsn, "postgres://") {
		t.Fatalf("unexpected scheme: %s", dsn)
	}
	if !strings.Contains(dsn, "[::1]:5433") {
		t.Fatalf("expected bracketed IPv6 host in DSN: %s", dsn)
	}
	if !strings.Contains(dsn, "sslmode=disable") {
		t.Fatalf("expected sslmode=disable in DSN: %s", dsn)
	}
}

func TestManagerDisconnectedState(t *testing.T) {
	m := NewManager(context.Background(), ConnectParams{})
	defer m.Close()

	if m.IsConnected() {
		t.Fatal("expected IsConnected=false")
	}
	if m.IsAutoConnected() {
		t.Fatal("expected IsAutoConnected=false")
	}
	if _, err := m.GetSchema(context.Background(), false); !errors.Is(err, ErrNotConnected) {
		t.Fatalf("expected ErrNotConnected from GetSchema, got %v", err)
	}
	if _, err := m.ExecuteQuery(context.Background(), QueryRequest{SQL: "SELECT 1"}); !errors.Is(err, ErrNotConnected) {
		t.Fatalf("expected ErrNotConnected from ExecuteQuery, got %v", err)
	}
	cancelled, err := m.Cancel(context.Background(), "nonexistent")
	if err != nil || cancelled {
		t.Fatalf("expected (false, nil) for unknown query cancel, got (%v, %v)", cancelled, err)
	}
}

func TestQueryRegistryNoticesAndCancel(t *testing.T) {
	reg := newQueryRegistry()
	cancelled := false
	aq := &activeQuery{
		queryID: "q-1",
		pid:     1234,
		cancel:  func() { cancelled = true },
	}
	reg.register(aq)

	reg.addNotice(1234, "NOTICE: hello")
	reg.addNotice(9999, "NOTICE: ignored")

	notices := aq.drainNotices()
	if len(notices) != 1 || notices[0] != "NOTICE: hello" {
		t.Fatalf("unexpected notices: %+v", notices)
	}

	got, ok := reg.get("q-1")
	if !ok || got != aq {
		t.Fatal("expected to find registered query q-1")
	}

	m := &Manager{registry: reg}
	ok, err := m.Cancel(context.Background(), "q-1")
	if err != nil || !ok {
		t.Fatalf("expected cancel (true, nil), got (%v, %v)", ok, err)
	}
	if !cancelled || !aq.wasCancelled() {
		t.Fatal("expected cancel func and cancelled flag to be set")
	}

	reg.unregister(aq)
	if _, ok := reg.get("q-1"); ok {
		t.Fatal("expected query q-1 to be removed after unregister")
	}
}
