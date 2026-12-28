package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"datacc/internal/db"
)

func TestServerInfoEndpoints(t *testing.T) {
	fake := &fakeDB{
		connected: true,
		activity:  db.Activity{User: "postgres", MaxConnections: 100, Backends: []db.PGBackend{{PID: 7, BlockedBy: []int32{8}}}},
		sizes:     db.Sizes{Database: "shop", Tables: []db.TableSize{{Name: "orders", TotalBytes: 42}}},
	}
	srv, err := NewServer(fake, Config{AuthToken: "t"})
	if err != nil {
		t.Fatal(err)
	}
	ask := func(method, path, body, token string) (int, map[string]any) {
		r := httptest.NewRequest(method, "/explorer/x"+path, strings.NewReader(body))
		r.Header.Set("X-Auth-Token", token)
		w := httptest.NewRecorder()
		srv.Handler().ServeHTTP(w, r)
		var out map[string]any
		_ = json.Unmarshal(w.Body.Bytes(), &out)
		return w.Code, out
	}

	if code, _ := ask("POST", "/api/activity/stop", `{"pid":7,"how":"terminate"}`, "wrong"); code != http.StatusUnauthorized || fake.lastStop.PID != 0 {
		t.Errorf("without the token: %d, %+v", code, fake.lastStop)
	}
	for path, method := range map[string]string{"/api/activity": "POST", "/api/activity/stop": "GET", "/api/sizes": "POST"} {
		if code, _ := ask(method, path, "", "t"); code != http.StatusMethodNotAllowed {
			t.Errorf("%s %s: %d", method, path, code)
		}
	}
	if code, out := ask("GET", "/api/activity", "", "t"); code != 200 || out["maxConnections"] != 100.0 || len(out["backends"].([]any)) != 1 {
		t.Errorf("activity: %d %v", code, out)
	}
	if code, out := ask("POST", "/api/activity/stop", `{"pid":7,"started":5,"queryStarted":6,"how":"cancel"}`, "t"); code != 200 || out["stopped"] != true ||
		*fake.lastStop.Started != 5 || *fake.lastStop.QueryStarted != 6 || fake.lastStop.How != "cancel" {
		t.Errorf("stop: %d %v %+v", code, out, fake.lastStop)
	}
	if code, out := ask("POST", "/api/activity/stop", `{"pid":9,"how":"cancel"}`, "t"); code != 200 || out["stopped"] != false {
		t.Errorf("what is over: %d %v", code, out)
	}
	if code, out := ask("GET", "/api/sizes?database=shop", "", "t"); code != 200 || out["database"] != "shop" || fake.databases[len(fake.databases)-1] != "shop" {
		t.Errorf("sizes: %d %v %v", code, out, fake.databases)
	}
	fake.activityErr = db.ErrBadStop
	if code, _ := ask("POST", "/api/activity/stop", `{}`, "t"); code != http.StatusBadRequest {
		t.Errorf("nothing named: %d", code)
	}
	fake.activityErr = db.ErrNotConnected
	if code, _ := ask("GET", "/api/activity", "", "t"); code != http.StatusServiceUnavailable {
		t.Errorf("not connected: %d", code)
	}
}
