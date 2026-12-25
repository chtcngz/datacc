package kafka

import (
	"net/http/httptest"
	"strings"
	"testing"
)

func TestPosition(t *testing.T) {
	for _, tc := range []struct {
		raw              string
		start, end, want int64
	}{
		{"first", 42, 100, 42}, {"last", 42, 100, 50}, {"last", 88, 100, 88}, {"last", 10, 10, 10}, {"9007199254740993", 0, 9007199254740994, 9007199254740993},
	} {
		got, err := position(tc.raw, tc.start, tc.end)
		if err != nil || got != tc.want {
			t.Errorf("%+v: %d %v", tc, got, err)
		}
	}
	for _, v := range []string{"", "x", "-1", "9", "101", "9223372036854775808"} {
		if _, err := position(v, 10, 100); err == nil {
			t.Errorf("accepted %q", v)
		}
	}
}

func TestServe(t *testing.T) {
	m, err := NewManager(Params{Brokers: "127.0.0.1:1"})
	if err != nil {
		t.Fatal(err)
	}
	defer m.Close()
	for _, tc := range []struct {
		method, path string
		status       int
	}{
		{"POST", "/records", 405}, {"GET", "/manage", 405}, {"GET", "/produce", 404}, {"GET", "/", 404}, {"GET", "/records", 502},
	} {
		w := httptest.NewRecorder()
		m.Serve(w, httptest.NewRequest(tc.method, tc.path, nil), tc.path)
		if w.Code != tc.status {
			t.Errorf("%+v got %d %s", tc, w.Code, w.Body)
		}
	}
	m.Close()
	w := httptest.NewRecorder()
	if m.Serve(w, httptest.NewRequest("GET", "/cluster", nil), "/cluster"); w.Code != 409 {
		t.Errorf("without a connection: %d", w.Code)
	}
}

func TestOptions(t *testing.T) {
	for _, tc := range []struct {
		p    Params
		want string // in the error; "": accepted
	}{
		{Params{Brokers: "a:1, b:2 ,"}, ""}, {Params{Brokers: "[::1]:9092"}, ""},
		{Params{}, "required"}, {Params{Brokers: "http://a:1"}, "no broker address"}, {Params{Brokers: "a"}, "no broker address"}, {Params{Brokers: "u@a:1"}, "no broker address"},
		{Params{Brokers: "a:1", Mechanism: "PLAIN", Username: "u"}, ""}, {Params{Brokers: "a:1", Mechanism: "SCRAM-SHA-256"}, ""}, {Params{Brokers: "a:1", Mechanism: "SCRAM-SHA-512"}, ""},
		{Params{Brokers: "a:1", Mechanism: "UNKNOWN"}, "unsupported"}, {Params{Brokers: "a:1", Username: "u"}, "mechanism"},
		{Params{Brokers: "a:1", Cert: "x"}, "needs TLS"},
		{Params{Brokers: "a:1", Registry: "http://r:8081"}, ""}, {Params{Brokers: "a:1", Registry: "http://u:p@r"}, "without a login"}, {Params{Brokers: "a:1", Registry: "file:///etc"}, "http or https"},
		{Params{Brokers: "a:1", Registry: "http://r", RegistryCA: "x"}, "https"}, {Params{Brokers: "a:1", RegistryUser: "u"}, "enter the Schema Registry URL"},
	} {
		_, err := tc.p.options()
		if tc.want == "" && err != nil || tc.want != "" && (err == nil || !strings.Contains(err.Error(), tc.want)) {
			t.Errorf("%+v: %v", tc.p, err)
		}
	}
}

// What the form leaves empty is taken from the connection before only for the same place and user:
// otherwise a password would go to another server.
func TestKeepSecrets(t *testing.T) {
	old := Params{Brokers: "a:1", TLS: true, CA: "ca", Cert: "c", Key: "k", Mechanism: "PLAIN", Username: "u", Password: "p", Registry: "https://r", RegistryUser: "ru", RegistryPassword: "rp", RegistryCA: "rca", Own: "1=x:1"}
	same := Params{Brokers: "a:1", TLS: true, Mechanism: "PLAIN", Username: "u", Registry: "https://r", RegistryUser: "ru"}
	if got := same.keepSecrets(old); got != old {
		t.Errorf("%+v", got)
	}
	typed := same
	typed.Password = "new"
	if got := typed.keepSecrets(old); got.Password != "new" {
		t.Error("the typed password was lost")
	}
	plain := same
	plain.NoClientCert = true
	if got := plain.keepSecrets(old); got.Cert != "" || got.Key != "" || got.CA != "ca" {
		t.Errorf("the certificate came back: %+v", got)
	}
	for name, p := range map[string]Params{
		"other broker": {Brokers: "b:1", TLS: true, Mechanism: "PLAIN", Username: "u"},
		"other user":   {Brokers: "a:1", Mechanism: "PLAIN", Username: "x", Registry: "https://other", RegistryUser: "ru"},
	} {
		if got := p.keepSecrets(old); got.Password != "" || got.CA != "" || got.Key != "" || got.RegistryPassword != "" || got.RegistryCA != "" {
			t.Errorf("%s: %+v", name, got)
		}
	}
}

// A connection that does not work leaves the one before in place, and no secret is ever told.
func TestConnectKeepsTheWorkingConnection(t *testing.T) {
	m, err := NewManager(Params{Brokers: "first:9092", Mechanism: "PLAIN", Username: "u", Password: "hunter2"})
	if err != nil {
		t.Fatal(err)
	}
	defer m.Close()
	before := m.session()
	if _, err := m.Connect(t.Context(), Params{Brokers: "127.0.0.1:1"}); err == nil || strings.Contains(err.Error(), "hunter2") {
		t.Fatal(err)
	}
	if m.session() != before {
		t.Fatal("the working connection was replaced")
	}
	if i := m.Info(); !i.Connected || !i.AutoConnected || i.Brokers != "first:9092" || i.Username != "u" {
		t.Errorf("%+v", i)
	}
}
