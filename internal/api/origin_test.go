package api

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestOwnPageOnly(t *testing.T) {
	type h map[string]string
	cases := []struct {
		name, host string
		headers    h
		want       int
	}{
		{"curl", "localhost:8080", nil, 200},
		{"own page", "localhost:8080", h{"Sec-Fetch-Site": "same-origin", "Origin": "http://localhost:8080"}, 200},
		{"address bar", "127.0.0.1:8080", h{"Sec-Fetch-Site": "none"}, 200},
		{"another site", "localhost:8080", h{"Sec-Fetch-Site": "cross-site", "Origin": "https://evil.example"}, 403},
		{"another program on this computer", "localhost:8080", h{"Sec-Fetch-Site": "same-site", "Origin": "http://localhost:3000"}, 403},
		{"another site, old browser", "localhost:8080", h{"Origin": "https://evil.example"}, 403},
		{"another port, old browser", "localhost:8080", h{"Origin": "http://localhost:3000"}, 403},
		{"no origin of its own", "localhost:8080", h{"Origin": "null"}, 403},
		{"own page over http", "192.168.1.5:8080", h{"Origin": "http://192.168.1.5:8080"}, 200},
		{"a name made to point here", "evil.example:8080", h{"Sec-Fetch-Site": "same-origin", "Origin": "http://evil.example:8080"}, 403},
		{"such a name, no browser headers", "evil.example", nil, 403},
		{"IPv6", "[::1]:8080", nil, 200},
		{"Docker service", "datacc:8080", nil, 200},
		{"Docker host", "host.docker.internal:8080", nil, 200},
		{"looks like localhost", "localhost.evil.example", nil, 403},
		{"no host", "", nil, 403},
		{"allowed name", "db.example.com", h{"Sec-Fetch-Site": "same-origin"}, 200},
		{"allowed name, another case", "DB.example.com.:443", nil, 200},
		{"behind a proxy", "datacc:8080", h{"X-Forwarded-Host": "db.example.com", "Origin": "http://db.example.com"}, 200},
		{"behind a proxy, another name", "datacc:8080", h{"X-Forwarded-Host": "evil.example", "Origin": "http://evil.example"}, 403},
		{"behind a proxy that drops the port", "192.168.1.5", h{"Origin": "http://192.168.1.5:9000"}, 200},
	}
	open, err := NewServer(&fakeDB{}, Config{AllowedHosts: []string{"", " DB.example.com:443 ", "x; script-src *"}})
	if err != nil {
		t.Fatal(err)
	}
	locked, err := NewServer(&fakeDB{}, Config{AuthToken: "secret"})
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range cases {
		for _, path := range []string{"/api/session", "/sub/api/session/connect"} {
			method, body := http.MethodGet, ""
			if strings.HasSuffix(path, "connect") {
				method, body = http.MethodPost, `{"host":"db"}`
			}
			r := httptest.NewRequest(method, path, strings.NewReader(body))
			r.Host = c.host
			for k, v := range c.headers {
				r.Header.Set(k, v)
			}
			rec := httptest.NewRecorder()
			open.Handler().ServeHTTP(rec, r)
			if rec.Code != c.want {
				t.Errorf("%s, %s: %d, want %d", c.name, path, rec.Code, c.want)
			}
		}
		// With a token, the token alone decides, and nothing is said of frames.
		r := httptest.NewRequest(http.MethodGet, "/api/session", nil)
		r.Host = c.host
		r.Header.Set("X-Auth-Token", "secret")
		rec := httptest.NewRecorder()
		locked.Handler().ServeHTTP(rec, r)
		if rec.Code != 200 || rec.Header().Get("Content-Security-Policy") != "" {
			t.Errorf("%s with a token: %d, %v", c.name, rec.Code, rec.Header())
		}
	}

	get := func(host, path string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodGet, path, nil)
		r.Host = host
		r.Header.Set("Sec-Fetch-Site", "cross-site") // a link on another page
		rec := httptest.NewRecorder()
		open.Handler().ServeHTTP(rec, r)
		return rec
	}
	const framing = "frame-ancestors 'self' http://db.example.com:* https://db.example.com:*"
	if rec := get("localhost:8080", "/"); rec.Code != 200 || rec.Header().Get("Content-Security-Policy") != framing {
		t.Errorf("a link to datacc: %d, %v", rec.Code, rec.Header())
	}
	if rec := get("evil.example", "/"); rec.Code != 403 {
		t.Errorf("the page by another name: %d", rec.Code)
	}
	if rec := get("evil.example", "/api/health"); rec.Code != 200 {
		t.Errorf("health: %d", rec.Code)
	}
}

// newRequest is one to the address datacc is opened by.
func newRequest(method, target string, body io.Reader) *http.Request {
	r := httptest.NewRequest(method, target, body)
	r.Host = "localhost:8080"
	return r
}
