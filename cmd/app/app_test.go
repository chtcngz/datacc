package main

import (
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"datacc/internal/keep"
)

type memoryKeys map[string]string

func (m memoryKeys) Get(id string) (string, error) {
	if key, ok := m[id]; ok {
		return key, nil
	}
	return "", keep.ErrNoKey
}

func (m memoryKeys) Set(id, key string) error { m[id] = key; return nil }

// guarded is a guard before a handler that answers with the path it got.
func guarded(t *testing.T) *app {
	t.Helper()
	l, addr, err := listen(keep.Open(t.TempDir(), memoryKeys{}))
	if err != nil {
		t.Fatal(err)
	}
	a := &app{address: addr, windows: make(chan struct{}, 1), quitting: make(chan struct{})}
	srv := &http.Server{Handler: a.guard(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, "inside "+r.URL.Path+"?"+r.URL.RawQuery)
	}))}
	go func() { _ = srv.Serve(l) }()
	t.Cleanup(func() { srv.Close() })
	return a
}

func TestGuard(t *testing.T) {
	a := guarded(t)
	outside := "http://" + a.address.host()
	cases := []struct {
		name, url, host, origin string
		want                    int
	}{
		{"the page", a.address.base(), "", "", 200},
		{"a request of it", a.address.base() + "api/session", "", outside, 200},
		{"without the secret", outside + "/", "", "", 404},
		{"the API without the secret", outside + "/api/session", "", "", 404},
		{"a wrong secret", outside + "/" + strings.Repeat("x", 32) + "/api/session", "", "", 404},
		{"no slash behind the secret", outside + "/" + a.address.Secret, "", "", 404},
		{"a name that points here", a.address.base(), "evil.example", "", 403},
		{"localhost by name", a.address.base(), "localhost:" + strings.Split(a.address.host(), ":")[1], "", 403},
		{"another site", a.address.base() + "api/session", "", "https://evil.example", 403},
		{"a wrong ticket", outside + "/open/x", "", "", 404},
	}
	for _, c := range cases {
		req, _ := http.NewRequest(http.MethodGet, c.url, nil)
		req.Host = c.host
		if c.origin != "" {
			req.Header.Set("Origin", c.origin)
		}
		resp, err := http.DefaultTransport.RoundTrip(req)
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if resp.StatusCode != c.want || (c.want != 200) == strings.Contains(string(body), "inside") {
			t.Errorf("%s: %d %s, want %d", c.name, resp.StatusCode, body, c.want)
		}
		if strings.Contains(string(body), a.address.Secret) {
			t.Errorf("%s: the answer holds the secret: %s", c.name, body)
		}
	}
	resp, err := http.Get(a.address.base() + "api/schema?x=1")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if body, _ := io.ReadAll(resp.Body); string(body) != "inside /api/schema?x=1" {
		t.Errorf("passed on: %s", body)
	}
}

func TestTicketOpensOnce(t *testing.T) {
	a := guarded(t)
	url := a.address.ticketURL()
	if strings.Contains(url, a.address.Secret) {
		t.Fatal("the browser's command line shows the secret")
	}
	open := func(url string) *http.Response {
		req, _ := http.NewRequest(http.MethodGet, url, nil)
		resp, err := http.DefaultTransport.RoundTrip(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		return resp
	}
	if resp := open(url); resp.StatusCode != http.StatusSeeOther || resp.Header.Get("Location") != "/"+a.address.Secret+"/" {
		t.Errorf("first: %d to %s", resp.StatusCode, resp.Header.Get("Location"))
	}
	if resp := open(url); resp.StatusCode != http.StatusNotFound {
		t.Errorf("second: %d", resp.StatusCode)
	}
	late := a.address.ticketURL()
	for ticket := range a.address.tickets {
		a.address.tickets[ticket] = time.Now().Add(-time.Second)
	}
	if resp := open(late); resp.StatusCode != http.StatusNotFound {
		t.Errorf("late: %d", resp.StatusCode)
	}
}

// A page left open goes on after a restart, unless something else has taken the port.
func TestAddressStays(t *testing.T) {
	dir, keys := t.TempDir(), memoryKeys{}
	store := keep.Open(dir, keys)
	l, first, err := listen(store)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(l.Addr().String(), "127.0.0.1:") {
		t.Errorf("reachable from elsewhere: %s", l.Addr())
	}
	store.Flush()

	taken, second, err := listen(keep.Open(dir, keys))
	if err != nil {
		t.Fatal(err)
	}
	taken.Close()
	if second.Port == first.Port || second.Secret != first.Secret {
		t.Errorf("port taken: %s after %s", second.base(), first.base())
	}
	l.Close()

	again, third, err := listen(keep.Open(dir, keys))
	if err != nil {
		t.Fatal(err)
	}
	again.Close()
	if third.base() != first.base() {
		t.Errorf("%s after %s", third.base(), first.base())
	}
}

func TestSecondStart(t *testing.T) {
	home := t.TempDir()
	release, err := takeOver(home, showBrowser)
	if err != nil || release == nil {
		t.Fatal(err)
	}
	if _, err := lock(filepath.Join(home, lockFile)); !errors.Is(err, errLocked) {
		t.Fatalf("two at once: %v", err)
	}
	asked := make(chan string, 1)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked <- r.Method + " " + r.URL.String()
		w.WriteHeader(http.StatusNoContent)
	}))
	defer srv.Close()
	if err := writeRunning(home, running{URL: srv.URL + "/secret/", Version: Version}); err != nil {
		t.Fatal(err)
	}
	if info, err := os.Stat(filepath.Join(home, runningFile)); err != nil || (runtime.GOOS != "windows" && info.Mode().Perm() != 0o600) {
		t.Errorf("others can read where datacc runs: %v %v", info.Mode(), err)
	}
	second, err := takeOver(home, showWindow)
	if err != nil || second != nil {
		t.Fatalf("the second start: %v", err)
	}
	if got := <-asked; got != "POST /secret/app/show?where=window" {
		t.Errorf("asked %s", got)
	}

	release()
	third, err := takeOver(home, showBrowser)
	if err != nil || third == nil {
		t.Fatalf("after the first ended: %v", err)
	}
	third()
}

func TestHomeDir(t *testing.T) {
	want := filepath.Join(t.TempDir(), "here")
	t.Setenv("DATACC_HOME", want)
	got, err := homeDir()
	if err != nil || got != want {
		t.Errorf("%s, %v", got, err)
	}
	if info, err := os.Stat(want); err != nil || !info.IsDir() {
		t.Error(err)
	}
}
