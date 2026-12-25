package api

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestHTTPClientRoutes(t *testing.T) {
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Auth-Token") != "" {
			t.Error("datacc's own token went to another server")
		}
		b, _ := io.ReadAll(r.Body)
		w.WriteHeader(418)
		w.Write(b)
	}))
	defer other.Close()
	on, err := NewServer(&fakeDB{}, Config{AuthToken: "secret", DefaultEngine: "http"})
	if err != nil {
		t.Fatal(err)
	}
	off, err := NewServer(&fakeDB{}, Config{NoHTTPClient: true})
	if err != nil {
		t.Fatal(err)
	}
	const js = "application/json"
	for _, tc := range []struct {
		srv                             *Server
		method, path, token, kind, body string
		status                          int
		want                            string
	}{
		{on, "POST", "/api/http/send", "", js, `{}`, 401, ""},
		{on, "POST", "/x/api/http/send", "secret", js, `{"method":"POST","url":"` + other.URL + `","text":"tea"}`, 200, `"status":418`},
		{on, "POST", "/api/http/send", "secret", "text/plain", `{"url":"` + other.URL + `"}`, 415, ""},
		{on, "POST", "/api/http/send", "secret", js, `{"url":"http://169.254.169.254/"}`, 502, "link-local"},
		{on, "POST", "/api/http/send", "secret", js, `{`, 400, "invalid"},
		{on, "POST", "/api/http/send", "secret", js, `{"text":"` + strings.Repeat("x", maxHTTPRequest) + `"}`, 400, "too large"},
		{on, "GET", "/api/http/send", "secret", "", "", 405, ""},
		{on, "GET", "/api/http/store", "secret", "", "", 200, "null"},
		{on, "PUT", "/api/http/store", "secret", js, `{"a":1}`, 204, ""},
		{on, "PUT", "/api/http/store", "secret", js, `{"a"`, 400, ""},
		{on, "GET", "/api/http/store", "secret", "", "", 200, `{"a":1}`},
		{on, "GET", "/api/http/other", "secret", "", "", 404, ""},
		{on, "GET", "/api/session", "secret", "", "", 200, `"defaultEngine":"http","httpClient":true`},
		{off, "POST", "/api/http/send", "", js, `{"url":"` + other.URL + `"}`, 403, "HTTP_CLIENT"},
		{off, "GET", "/api/session", "", "", "", 200, `"httpClient":false`},
	} {
		r := httptest.NewRequest(tc.method, tc.path, strings.NewReader(tc.body))
		r.Header.Set("X-Auth-Token", tc.token)
		r.Header.Set("Content-Type", tc.kind)
		w := httptest.NewRecorder()
		tc.srv.Handler().ServeHTTP(w, r)
		if w.Code != tc.status || !strings.Contains(w.Body.String(), tc.want) {
			t.Errorf("%s %s: %d %.200s", tc.method, tc.path, w.Code, w.Body)
		}
	}
}
