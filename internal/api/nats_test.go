package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"

	"datacc/internal/natsstudio"
)

func TestNATSRoutes(t *testing.T) {
	n := natsstudio.NewService(context.Background(), natsstudio.Profile{Host: "127.0.0.1", Port: 1, User: "u", Password: "hunter2"}, nil)
	defer n.Close()
	srv, err := NewServer(&fakeDB{}, Config{NATS: n, DistFS: fstest.MapFS{"index.html": {Data: []byte("app")}}, AuthToken: "secret", DefaultEngine: "nats"})
	if err != nil {
		t.Fatal(err)
	}
	const js, bin = "application/json", "application/octet-stream"
	for _, tc := range []struct {
		method, path, token, kind, body string
		status                          int
		want                            string
	}{
		{"GET", "/x/api/nats/session", "", "", "", 401, ""},
		{"POST", "/api/nats/run", "", js, `{}`, 401, ""},
		{"GET", "/x/api/nats/session", "secret", "", "", 200, `"connected":true,"autoConnected":true,"host":"127.0.0.1","port":1`},
		{"GET", "/api/nats/session/open", "secret", "", "", 405, ""},
		{"POST", "/api/nats/session/open", "secret", "text/plain", `{}`, 415, ""},
		{"POST", "/api/nats/session/open", "secret", js, `{}`, 400, `"connection"`},
		{"POST", "/api/nats/session/connect", "secret", js, `{`, 400, `"invalid"`},
		{"POST", "/api/nats/session/connect", "secret", js, `{"host":"a b","port":1}`, 400, `"invalid"`},
		{"POST", "/api/nats/run", "secret", js, `{"id":"1","command":{"op":"streams"}}`, 400, `"closed"`},
		{"GET", "/api/nats/streams", "", "", "", 401, ""},
		{"GET", "/api/nats/streams", "secret", "", "", 400, `"connection"`},
		{"POST", "/api/nats/text", "secret", js, `{"id":"1","ref":"r"}`, 400, `"closed"`},
		{"POST", "/api/nats/payload", "secret", js, `{"id":"1","ref":"r"}`, 400, `"closed"`},
		{"POST", "/api/nats/archive", "secret", js, `{"id":"1","ref":"r"}`, 400, `"closed"`},
		{"POST", "/api/nats/archive/saved", "secret", js, `{"id":"1","ref":"r"}`, 400, `"closed"`},
		{"POST", "/api/nats/upload", "secret", js, `x`, 415, ""},
		{"POST", "/api/nats/upload", "secret", bin, `x`, 400, `"closed"`},
		{"POST", "/api/nats/nothing", "secret", js, `{}`, 404, ""},
		{"GET", "/api/health", "", "", "", 200, `"natsAutoConnected":true`},
		{"POST", "/api/nats/session/disconnect", "secret", js, `{}`, 200, `"connected":false`},
		{"GET", "/api/session", "secret", "", "", 200, `"defaultEngine":"nats"`},
	} {
		r := newRequest(tc.method, tc.path, strings.NewReader(tc.body))
		r.Header.Set("X-Auth-Token", tc.token)
		r.Header.Set("Content-Type", tc.kind)
		w := httptest.NewRecorder()
		srv.Handler().ServeHTTP(w, r)
		if w.Code != tc.status || !strings.Contains(w.Body.String(), tc.want) || strings.Contains(w.Body.String(), "hunter2") {
			t.Errorf("%s %s: %d %s", tc.method, tc.path, w.Code, w.Body)
		}
	}
	srv, err = NewServer(&fakeDB{}, Config{})
	if err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	srv.Handler().ServeHTTP(w, newRequest(http.MethodGet, "/api/nats/session", nil))
	if w.Code != http.StatusNotFound {
		t.Error("without NATS", w.Code)
	}
}
