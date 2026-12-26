package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type fakeKeeper map[string]json.RawMessage

func (f fakeKeeper) Get(name string) json.RawMessage    { return f[name] }
func (f fakeKeeper) Put(name string, v json.RawMessage) { f[name] = v }
func (f fakeKeeper) Problem() string                    { return "" }

func keepServer(t *testing.T, database DB, k Keeper) *Server {
	t.Helper()
	s, err := NewServer(database, Config{Keep: k})
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func ask(s *Server, method, path, body string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	s.Handler().ServeHTTP(w, r)
	return w
}

const savedPG = `{"engine":"postgres","name":"shop","used":true,"data":{"host":"db","port":5432,"user":"ann","password":"hunter2","database":"shop"}}`

func TestKeptConnections(t *testing.T) {
	k := fakeKeeper{}
	s := keepServer(t, &fakeDB{}, k)
	if w := ask(s, http.MethodPut, "/api/keep/connections/one", savedPG); w.Code != http.StatusOK {
		t.Fatal(w.Code, w.Body)
	}
	w := ask(s, http.MethodGet, "/api/keep", "")
	if body := w.Body.String(); strings.Contains(body, "hunter2") || !strings.Contains(body, `"secrets":["password"]`) || !strings.Contains(body, `"name":"shop"`) {
		t.Errorf("the page is told: %s", body)
	}

	// A change of the name keeps the password; another server's does not get it.
	ask(s, http.MethodPut, "/api/keep/connections/one", `{"engine":"postgres","name":"store","keep":["password"],"data":{"host":"db","port":5432,"user":"ann","password":""}}`)
	if !strings.Contains(string(k[keptConnections]), "hunter2") {
		t.Error("the password is lost with a rename")
	}
	ask(s, http.MethodPut, "/api/keep/connections/one", `{"engine":"postgres","name":"store","keep":["password"],"data":{"host":"evil","port":5432,"user":"ann","password":""}}`)
	if strings.Contains(string(k[keptConnections]), "hunter2") {
		t.Error("the password moved to another host")
	}

	// A copy has the password of what it was made from.
	ask(s, http.MethodPut, "/api/keep/connections/one", savedPG)
	ask(s, http.MethodPut, "/api/keep/connections/two", `{"engine":"postgres","name":"copy","from":"one","keep":["password"],"data":{"host":"db","port":5432,"user":"ann","password":""}}`)
	if strings.Count(string(k[keptConnections]), "hunter2") != 2 {
		t.Error("the copy has no password")
	}
	ask(s, http.MethodDelete, "/api/keep/connections/two", "")
	ask(s, http.MethodPut, "/api/keep/connections/one", `{"engine":"postgres","name":"store","data":{}}`)

	if ask(s, http.MethodDelete, "/api/keep/connections/one", ""); strings.Contains(string(k[keptConnections]), "store") {
		t.Error("not deleted")
	}
	for _, bad := range []string{`{}`, `{"engine":"mysql","data":{}}`, `nonsense`} {
		if w := ask(s, http.MethodPut, "/api/keep/connections/x", bad); w.Code != http.StatusBadRequest {
			t.Errorf("%s: %d", bad, w.Code)
		}
	}
}

func TestWithKept(t *testing.T) {
	s := keepServer(t, &fakeDB{}, fakeKeeper{})
	ask(s, http.MethodPut, "/api/keep/connections/one", savedPG)
	cases := []struct{ name, engine, body, want, absent string }{
		{"the same place", "postgres", `{"keptId":"one","keptSecrets":["password"],"host":"db","port":5432,"user":"ann","password":"","useCurrentPassword":true}`, "hunter2", "useCurrentPassword"},
		{"typed", "postgres", `{"keptId":"one","keptSecrets":["password"],"host":"db","port":5432,"user":"ann","password":"new"}`, `"new"`, "hunter2"},
		{"another host", "postgres", `{"keptId":"one","keptSecrets":["password"],"host":"evil","port":5432,"user":"ann","useCurrentPassword":true}`, "evil", "hunter2"},
		{"another port", "postgres", `{"keptId":"one","keptSecrets":["password"],"host":"db","port":5433,"user":"ann"}`, "5433", "hunter2"},
		{"another user", "postgres", `{"keptId":"one","keptSecrets":["password"],"host":"db","port":5432,"user":"bob"}`, "bob", "hunter2"},
		{"another engine", "redis", `{"keptId":"one","keptSecrets":["password"],"host":"db","port":5432}`, "db", "hunter2"},
		{"not asked for", "postgres", `{"keptId":"one","host":"db","port":5432,"user":"ann"}`, "ann", "hunter2"},
		{"no id", "postgres", `{"host":"db","port":5432,"user":"ann","useCurrentPassword":true}`, "useCurrentPassword", "hunter2"},
	}
	for _, c := range cases {
		r := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(c.body))
		s.withKept(c.engine, r)
		var got json.RawMessage
		if err := json.NewDecoder(r.Body).Decode(&got); err != nil {
			t.Fatal(c.name, err)
		}
		if !strings.Contains(string(got), c.want) || strings.Contains(string(got), c.absent) {
			t.Errorf("%s: %s", c.name, got)
		}
	}
}

func TestKeepOutlivesARun(t *testing.T) {
	k := fakeKeeper{}
	s := keepServer(t, &fakeDB{}, k)
	var opened struct{ Window string }
	_ = json.Unmarshal(ask(s, http.MethodPost, "/api/workspace?window=", "").Body.Bytes(), &opened)
	ask(s, http.MethodPut, "/api/workspace?window="+opened.Window, `{"tabs":["select 1"]}`)
	ask(s, http.MethodPut, "/api/http/store", `{"collections":["c"]}`)
	ask(s, http.MethodPut, "/api/keep/theme", `{"theme":"light"}`)

	s = keepServer(t, &fakeDB{}, k)
	for path, want := range map[string]string{"/api/http/store": `["c"]`, "/api/health": `"defaultTheme":"light"`, "/api/session": `"keeps":true`} {
		if got := ask(s, http.MethodGet, path, "").Body.String(); !strings.Contains(got, want) {
			t.Errorf("%s: %s", path, got)
		}
	}
	if got := ask(s, http.MethodPost, "/api/workspace?window=", "").Body.String(); !strings.Contains(got, "select 1") {
		t.Errorf("the tabs did not come back: %s", got)
	}
}

// The datacc of a server, and the one in Rıhtım, neither keeps anything nor lets a page end it.
func TestServerKeepsNothing(t *testing.T) {
	s, err := NewServer(&fakeDB{}, Config{})
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"/api/keep", "/api/keep/connections/one", "/api/keep/theme", "/api/app/quit"} {
		if w := ask(s, http.MethodPost, path, "{}"); w.Code != http.StatusNotFound {
			t.Errorf("%s: %d", path, w.Code)
		}
	}
	if got := ask(s, http.MethodGet, "/api/session", "").Body.String(); strings.Contains(got, "keeps") || strings.Contains(got, "canQuit") {
		t.Errorf("session: %s", got)
	}
}

func TestQuit(t *testing.T) {
	done := false
	s, err := NewServer(&fakeDB{}, Config{Quit: func() { done = true }})
	if err != nil {
		t.Fatal(err)
	}
	if w := ask(s, http.MethodGet, "/api/app/quit", ""); done || w.Code != http.StatusNotFound {
		t.Error("a GET ends it")
	}
	if ask(s, http.MethodPost, "/api/app/quit", ""); !done {
		t.Error("it does not end")
	}
}
