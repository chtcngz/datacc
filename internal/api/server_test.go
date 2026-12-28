package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/jackc/pgx/v5/pgconn"

	"datacc/internal/db"
	"datacc/internal/kafka"
	"datacc/internal/redis"
	"datacc/internal/xlsx"
)

type fakeDB struct {
	connected      bool
	autoConnected  bool
	session        db.SessionInfo
	connectErr     error
	schemaResp     db.SchemaResponse
	schemaErr      error
	lastInclude    bool
	queryResp      db.QueryResponse
	queryErr       error
	cancelMap      map[string]bool
	lastMutateReq  db.MutateRequest
	lastQueryReq   db.QueryRequest
	closedConsoles []string
	mutateResp     db.MutateResponse
	mutateErr      error
	lastExportReq  db.ExportRequest
	exportErr      error
	exportBody     string
	exportName     string
	exportType     string
	databases      []string // names asked of InDatabase
	databaseErr    error
	lastImportReq  db.ImportRequest
	importedRows   string
	activity       db.Activity
	activityErr    error
	lastStop       db.StopRequest
	sizes          db.Sizes
}

func (f *fakeDB) InDatabase(_ context.Context, name string) (db.Session, error) {
	f.databases = append(f.databases, name)
	if f.databaseErr != nil {
		return nil, f.databaseErr
	}
	return f, nil
}

func (f *fakeDB) IsConnected() bool           { return f.connected }
func (f *fakeDB) IsAutoConnected() bool       { return f.autoConnected }
func (f *fakeDB) SessionInfo() db.SessionInfo { return f.session }
func (f *fakeDB) Connect(_ context.Context, p db.ConnectParams) (db.SessionInfo, error) {
	if f.connectErr != nil {
		return db.SessionInfo{}, f.connectErr
	}
	f.connected = true
	f.session = db.SessionInfo{
		Connected: true, Host: p.Host, Port: p.Port, Database: p.Database, User: p.User, SSLMode: p.SSLMode,
	}
	return f.session, nil
}
func (f *fakeDB) TestConnection(_ context.Context, _ db.ConnectParams) (db.TestConnectionResult, error) {
	if f.connectErr != nil {
		return db.TestConnectionResult{}, f.connectErr
	}
	return db.TestConnectionResult{OK: true, ServerVersion: "16.6", DurationMs: 2.3}, nil
}
func (f *fakeDB) GetSchema(_ context.Context, includeSystem bool) (db.SchemaResponse, error) {
	f.lastInclude = includeSystem
	return f.schemaResp, f.schemaErr
}
func (f *fakeDB) GetTableDDL(_ context.Context, schemaName, tableName string) (db.TableDDLResponse, error) {
	return db.TableDDLResponse{
		Schema: schemaName,
		Table:  tableName,
		Kind:   "table",
		DDL:    `CREATE TABLE "public"."users" ("id" uuid NOT NULL);`,
	}, nil
}
func (f *fakeDB) ExecuteQuery(_ context.Context, req db.QueryRequest) (db.QueryResponse, error) {
	f.lastQueryReq = req
	if f.queryErr != nil {
		return db.QueryResponse{}, f.queryErr
	}
	resp := f.queryResp
	if resp.QueryID == "" {
		resp.QueryID = req.QueryID
	}
	if resp.Limit == 0 {
		resp.Limit = db.ClampLimit(req.Limit)
	}
	return resp, nil
}
func (f *fakeDB) Cancel(_ context.Context, queryID string) (bool, error) {
	return f.cancelMap[queryID], nil
}
func (f *fakeDB) QueryStatus(string) db.QueryStatus {
	return db.QueryStatus{State: "queued", Position: 2}
}
func (f *fakeDB) CloseConsole(id string)                        { f.closedConsoles = append(f.closedConsoles, id) }
func (f *fakeDB) Activity(context.Context) (db.Activity, error) { return f.activity, f.activityErr }
func (f *fakeDB) StopBackend(_ context.Context, req db.StopRequest) (bool, error) {
	f.lastStop = req
	return req.PID == 7, f.activityErr
}
func (f *fakeDB) Sizes(context.Context) (db.Sizes, error) { return f.sizes, f.activityErr }
func (f *fakeDB) MutateData(_ context.Context, req db.MutateRequest) (db.MutateResponse, error) {
	f.lastMutateReq = req
	if f.mutateErr != nil {
		return db.MutateResponse{}, f.mutateErr
	}
	return f.mutateResp, nil
}
func (f *fakeDB) ImportRows(_ context.Context, req db.ImportRequest, rows io.Reader) (db.ImportResponse, error) {
	f.lastImportReq = req
	b, err := io.ReadAll(rows)
	f.importedRows = string(b)
	return db.ImportResponse{Rows: 1}, err
}
func (f *fakeDB) ExportQuery(_ context.Context, w io.Writer, req db.ExportRequest, setHeaders func(filename, contentType string)) error {
	f.lastExportReq = req
	if f.exportErr != nil {
		return f.exportErr
	}
	if setHeaders != nil {
		setHeaders(f.exportName, f.exportType)
	}
	_, err := io.WriteString(w, f.exportBody)
	return err
}

func newTestServer(t *testing.T, f *fakeDB, authToken string) *Server {
	t.Helper()
	dist := fstest.MapFS{
		"index.html":    &fstest.MapFile{Data: []byte("<!doctype html><html><body>ok</body></html>")},
		"assets/app.js": &fstest.MapFile{Data: []byte("console.log('hi');")},
		"favicon.svg":   &fstest.MapFile{Data: []byte("<svg></svg>")},
	}
	srv, err := NewServer(f, Config{
		AuthToken:    authToken,
		DefaultTheme: "dark",
		DistFS:       dist,
	})
	if err != nil {
		t.Fatalf("NewServer failed: %v", err)
	}
	return srv
}

func assertNoFrameBlockingOrCookies(t *testing.T, rec *httptest.ResponseRecorder) {
	t.Helper()
	if v := rec.Header().Get("X-Frame-Options"); v != "" {
		t.Errorf("X-Frame-Options must NOT be sent, got %q", v)
	}
	if v := rec.Header().Get("Content-Security-Policy"); strings.Contains(strings.ToLower(v), "frame-ancestors") {
		t.Errorf("CSP frame-ancestors must NOT be sent, got %q", v)
	}
	if v := rec.Header().Get("Set-Cookie"); v != "" {
		t.Errorf("Set-Cookie must NOT be sent, got %q", v)
	}
}

func TestHealthBypassAuthAndSubpath(t *testing.T) {
	f := &fakeDB{connected: true, autoConnected: true}
	srv := newTestServer(t, f, "secret-token")

	for _, p := range []string{"/api/health", "/explorer/abc123/api/health"} {
		t.Run(p, func(t *testing.T) {
			req := newRequest(http.MethodGet, p, nil)
			rec := httptest.NewRecorder()
			srv.Handler().ServeHTTP(rec, req)

			if rec.Code != http.StatusOK {
				t.Fatalf("status = %d, want 200", rec.Code)
			}
			assertNoFrameBlockingOrCookies(t, rec)

			var body healthResponse
			if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
				t.Fatalf("decode failed: %v", err)
			}
			if body.Status != "ok" || !body.DBConnected || !body.AutoConnected || !body.AuthRequired || body.DefaultTheme != "dark" {
				t.Fatalf("unexpected health body: %+v", body)
			}
		})
	}
}

// The session names the engine to open with; a name that is no engine's is left out.
func TestSessionDefaultEngine(t *testing.T) {
	cases := map[string]string{
		"redis":     `"defaultEngine":"redis"`,
		" Postgres": `"defaultEngine":"postgres"`,
		"":          "",
		"mysql":     "",
	}
	for in, want := range cases {
		srv, err := NewServer(&fakeDB{}, Config{
			DefaultEngine: in,
			DistFS:        fstest.MapFS{"index.html": &fstest.MapFile{Data: []byte("ok")}},
		})
		if err != nil {
			t.Fatal(err)
		}
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, newRequest(http.MethodGet, "/api/session", nil))
		body := rec.Body.String()
		if rec.Code != http.StatusOK || !strings.Contains(body, want) || (want == "" && strings.Contains(body, "defaultEngine")) {
			t.Errorf("DefaultEngine %q: status %d, body %s; want %q", in, rec.Code, body, want)
		}
	}
}

func TestAuthTokenMiddleware(t *testing.T) {
	f := &fakeDB{connected: true, session: db.SessionInfo{Connected: true, Host: "pg"}}
	srv := newTestServer(t, f, "top-secret")

	// Missing token -> 401
	req := newRequest(http.MethodGet, "/api/session", nil)
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("missing token status = %d, want 401", rec.Code)
	}
	assertNoFrameBlockingOrCookies(t, rec)
	var errResp ErrorResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &errResp); err != nil || errResp.Error.Code != "UNAUTHORIZED" {
		t.Fatalf("unexpected error response: %s", rec.Body.String())
	}

	// Wrong token -> 401
	req = newRequest(http.MethodGet, "/api/session", nil)
	req.Header.Set("X-Auth-Token", "wrong")
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("wrong token status = %d, want 401", rec.Code)
	}

	// Valid header -> 200
	req = newRequest(http.MethodGet, "/explorer/42/api/session", nil)
	req.Header.Set("X-Auth-Token", "top-secret")
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("valid header status = %d, want 200", rec.Code)
	}
	assertNoFrameBlockingOrCookies(t, rec)

	// Valid query param -> 200
	req = newRequest(http.MethodGet, "/api/session?token=top-secret", nil)
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("valid query token status = %d, want 200", rec.Code)
	}
	assertNoFrameBlockingOrCookies(t, rec)
}

func TestStaticAssetsAndSPAFallbackNoRedirect(t *testing.T) {
	srv := newTestServer(t, &fakeDB{}, "secret")

	// SPA routes must return 200 (never 301).
	for _, p := range []string{"/", "/index.html", "/explorer/abc/", "/explorer/abc", "/explorer/abc/index.html"} {
		t.Run("spa_"+p, func(t *testing.T) {
			req := newRequest(http.MethodGet, p, nil)
			rec := httptest.NewRecorder()
			srv.Handler().ServeHTTP(rec, req)
			if rec.Code != http.StatusOK {
				t.Fatalf("path %s status = %d, want 200", p, rec.Code)
			}
			assertNoFrameBlockingOrCookies(t, rec)
			if !strings.Contains(rec.Header().Get("Content-Type"), "text/html") {
				t.Errorf("unexpected Content-Type: %q", rec.Header().Get("Content-Type"))
			}
			if rec.Header().Get("Cache-Control") != "no-cache" {
				t.Errorf("unexpected Cache-Control: %q", rec.Header().Get("Cache-Control"))
			}
		})
	}

	// Subpath assets must serve JS with immutable cache header.
	for _, p := range []string{"/assets/app.js", "/explorer/abc/assets/app.js"} {
		t.Run("asset_"+p, func(t *testing.T) {
			req := newRequest(http.MethodGet, p, nil)
			rec := httptest.NewRecorder()
			srv.Handler().ServeHTTP(rec, req)
			if rec.Code != http.StatusOK {
				t.Fatalf("path %s status = %d, want 200", p, rec.Code)
			}
			if !strings.Contains(rec.Header().Get("Content-Type"), "javascript") {
				t.Errorf("unexpected Content-Type: %q", rec.Header().Get("Content-Type"))
			}
			if rec.Header().Get("Cache-Control") != "public, max-age=31536000, immutable" {
				t.Errorf("unexpected Cache-Control: %q", rec.Header().Get("Cache-Control"))
			}
		})
	}

	// Traversal must return 404.
	req := newRequest(http.MethodGet, "/assets/../../etc/passwd", nil)
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("traversal status = %d, want 404", rec.Code)
	}
}

func TestKafkaRoutes(t *testing.T) {
	k, err := kafka.NewManager(kafka.Params{Brokers: "127.0.0.1:1", Mechanism: "PLAIN", Username: "u", Password: "hunter2"})
	if err != nil {
		t.Fatal(err)
	}
	defer k.Close()
	dist := fstest.MapFS{"index.html": {Data: []byte("app")}, "panels/kafka/index.html": {Data: []byte("panel")}, "panels/kafka/ui.js": {Data: []byte("js")}}
	srv, err := NewServer(&fakeDB{}, Config{Kafka: k, DistFS: dist, AuthToken: "secret", DefaultEngine: "Kafka"})
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		method, path, token, kind, body string
		status                          int
		want                            string
	}{
		{"GET", "/x/api/kafka/session", "", "", "", 401, ""},
		{"GET", "/x/api/kafka/cluster", "", "", "", 401, ""},
		{"GET", "/x/api/kafka/session", "secret", "", "", 200, `"brokers":"127.0.0.1:1"`},
		{"POST", "/api/kafka/session", "secret", "", "", 405, ""},
		{"GET", "/api/kafka/cluster", "secret", "", "", 502, "refused"},
		{"GET", "/api/kafka/nothing", "secret", "", "", 404, ""},
		{"GET", "/api/kafka/session/connect", "secret", "", "", 405, ""},
		{"POST", "/api/kafka/session/connect", "secret", "text/plain", `{"brokers":"127.0.0.1:1"}`, 415, ""},
		{"POST", "/api/kafka/session/connect", "secret", "application/json", `{`, 400, "invalid request body"},
		{"POST", "/api/kafka/session/connect", "secret", "application/json", `{"brokers":"http://a"}`, 400, "no broker address"},
		{"GET", "/api/health", "", "", "", 200, `"kafkaAutoConnected":true`},
		{"GET", "/api/session", "secret", "", "", 200, `"defaultEngine":"kafka"`},
		{"GET", "/some/where/panels/kafka/index.html", "", "", "", 200, "panel"},
		{"GET", "/panels/kafka/ui.js", "", "", "", 200, "js"},
		{"GET", "/panels/../index.html", "", "", "", 404, ""},
		{"GET", "/panels/kafka/missing.js", "", "", "", 404, ""},
		{"POST", "/panels/kafka/ui.js", "", "", "", 405, ""},
	} {
		r := newRequest(tc.method, "/", strings.NewReader(tc.body))
		r.URL.Path = tc.path
		r.Header.Set("X-Auth-Token", tc.token)
		r.Header.Set("Content-Type", tc.kind)
		w := httptest.NewRecorder()
		srv.Handler().ServeHTTP(w, r)
		if w.Code != tc.status || !strings.Contains(w.Body.String(), tc.want) || strings.Contains(w.Body.String(), "hunter2") {
			t.Errorf("%s %s: %d %s", tc.method, tc.path, w.Code, w.Body)
		}
	}
}

func TestQueryErrorsAndCancel(t *testing.T) {
	f := &fakeDB{
		connected: true,
		cancelMap: map[string]bool{"active-1": true},
	}
	srv := newTestServer(t, f, "")

	// Empty SQL -> 400 BAD_REQUEST
	req := newRequest(http.MethodPost, "/api/query", bytes.NewBufferString(`{"sql":"   "}`))
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("empty sql status = %d, want 400", rec.Code)
	}

	// PG error -> 400 SQL_ERROR with metadata
	f.queryErr = &pgconn.PgError{
		Code:     "42P01",
		Message:  `relation "missing" does not exist`,
		Detail:   "some detail",
		Hint:     "check table name",
		Position: 15,
	}
	req = newRequest(http.MethodPost, "/api/query", bytes.NewBufferString(`{"sql":"SELECT * FROM missing"}`))
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("pg error status = %d, want 400", rec.Code)
	}
	var errResp ErrorResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &errResp); err != nil {
		t.Fatalf("decode failed: %v", err)
	}
	if errResp.Error.Code != "SQL_ERROR" || errResp.Error.SQLState != "42P01" || errResp.Error.Position != 15 {
		t.Fatalf("unexpected SQL error payload: %+v", errResp.Error)
	}

	// Cancelled -> 499 QUERY_CANCELLED
	f.queryErr = db.ErrQueryCancelled
	req = newRequest(http.MethodPost, "/api/query", bytes.NewBufferString(`{"sql":"SELECT pg_sleep(10)"}`))
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != 499 {
		t.Fatalf("cancelled status = %d, want 499", rec.Code)
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &errResp); err != nil || errResp.Error.Code != "QUERY_CANCELLED" {
		t.Fatalf("unexpected cancelled payload: %s", rec.Body.String())
	}

	// Not connected -> 503 NOT_CONNECTED
	f.queryErr = db.ErrNotConnected
	req = newRequest(http.MethodPost, "/api/query", bytes.NewBufferString(`{"sql":"SELECT 1"}`))
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("not connected status = %d, want 503", rec.Code)
	}

	// Cancel missing queryId -> 200 {"queryId":"missing","cancelled":false}
	req = newRequest(http.MethodPost, "/api/query/missing/cancel", nil)
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("cancel missing status = %d, want 200", rec.Code)
	}
	var cResp cancelResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &cResp); err != nil || cResp.QueryID != "missing" || cResp.Cancelled {
		t.Fatalf("unexpected cancel response: %s", rec.Body.String())
	}

	// Cancel active queryId on subpath -> 200 {"queryId":"active-1","cancelled":true}
	req = newRequest(http.MethodPost, "/explorer/s1/api/query/active-1/cancel", nil)
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("cancel active status = %d, want 200", rec.Code)
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &cResp); err != nil || cResp.QueryID != "active-1" || !cResp.Cancelled {
		t.Fatalf("unexpected active cancel response: %s", rec.Body.String())
	}
}

func TestSchemaAndConnectAndMethodNotAllowed(t *testing.T) {
	f := &fakeDB{
		schemaResp: db.SchemaResponse{
			Database:      "appdb",
			ServerVersion: "16.4",
			Schemas:       []db.SchemaInfo{},
		},
	}
	srv := newTestServer(t, f, "")

	// Schema includeSystem=true
	req := newRequest(http.MethodGet, "/api/schema?includeSystem=true", nil)
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || !f.lastInclude {
		t.Fatalf("schema status=%d lastInclude=%v", rec.Code, f.lastInclude)
	}

	// Connect success
	req = newRequest(http.MethodPost, "/api/session/connect", bytes.NewBufferString(`{"host":"localhost","port":5432,"user":"postgres","database":"appdb","sslMode":"disable"}`))
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("connect status = %d, want 200", rec.Code)
	}

	// Connect error -> 400
	f.connectErr = errors.New("connection refused")
	req = newRequest(http.MethodPost, "/api/session/connect", bytes.NewBufferString(`{"host":"bad"}`))
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("connect error status = %d, want 400", rec.Code)
	}

	// Wrong method -> 405
	req = newRequest(http.MethodPost, "/api/health", nil)
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("wrong method status = %d, want 405", rec.Code)
	}
}

func TestMutateEndpoint(t *testing.T) {
	f := &fakeDB{
		connected:  true,
		mutateResp: db.MutateResponse{Inserted: 1, Updated: 1, Deleted: 0, DurationMs: 2.3},
	}
	srv := newTestServer(t, f, "secret")

	// Unauthorized -> 401
	req := newRequest(http.MethodPost, "/api/data/mutate", bytes.NewBufferString(`{"schema":"public","table":"users"}`))
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("unauth mutate status = %d, want 401", rec.Code)
	}

	// Authorized on subpath with large integer (must decode as json.Number!)
	body := `{"schema":"public","table":"users","inserts":[{"values":{"big_id":9223372036854775807,"nick":""}}],"updates":[{"pk":{"id":"1"},"changes":{"nick":null}}]}`
	req = newRequest(http.MethodPost, "/explorer/x/api/data/mutate", bytes.NewBufferString(body))
	req.Header.Set("X-Auth-Token", "secret")
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("mutate status = %d, want 200: %s", rec.Code, rec.Body.String())
	}
	num, ok := f.lastMutateReq.Inserts[0].Values["big_id"].(json.Number)
	if !ok || num.String() != "9223372036854775807" {
		t.Fatalf("expected json.Number 9223372036854775807, got %#v", f.lastMutateReq.Inserts[0].Values["big_id"])
	}
	if nick := f.lastMutateReq.Inserts[0].Values["nick"]; nick != "" {
		t.Fatalf("expected empty string preserved, got %#v", nick)
	}
	if updNick := f.lastMutateReq.Updates[0].Changes["nick"]; updNick != nil {
		t.Fatalf("expected nil for JSON null, got %#v", updNick)
	}

	// ROW_CONFLICT -> 409
	f.mutateErr = db.ErrRowConflict
	req = newRequest(http.MethodPost, "/api/data/mutate", bytes.NewBufferString(body))
	req.Header.Set("X-Auth-Token", "secret")
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusConflict {
		t.Fatalf("conflict status = %d, want 409", rec.Code)
	}
	var errResp ErrorResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &errResp); err != nil || errResp.Error.Code != "ROW_CONFLICT" {
		t.Fatalf("unexpected conflict body: %s", rec.Body.String())
	}

	// BadRequestError -> 400 BAD_REQUEST
	f.mutateErr = &db.BadRequestError{Message: "missing primary key"}
	req = newRequest(http.MethodPost, "/api/data/mutate", bytes.NewBufferString(body))
	req.Header.Set("X-Auth-Token", "secret")
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("bad request status = %d, want 400", rec.Code)
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &errResp); err != nil || errResp.Error.Code != "BAD_REQUEST" {
		t.Fatalf("unexpected bad request body: %s", rec.Body.String())
	}
}

func TestXLSXEndpoint(t *testing.T) {
	srv := newTestServer(t, &fakeDB{}, "secret")
	post := func(token, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/explorer/x/api/xlsx", strings.NewReader(body))
		req.Header.Set("X-Auth-Token", token)
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, req)
		return rec
	}
	const body = `{"columns":[{"name":"id","type":"int8"},{"name":"note","type":"text"}],"rows":[[12345678901,"ş"],[null,"` + "\\u0001" + `"]]}`
	if rec := post("wrong", body); rec.Code != http.StatusUnauthorized {
		t.Errorf("without the token: %d", rec.Code)
	}
	rec := post("secret", body)
	if rec.Code != http.StatusOK || rec.Header().Get("Content-Type") != xlsx.ContentType || rec.Header().Get("X-Cut-Cells") != "0" || !strings.HasPrefix(rec.Body.String(), "PK") {
		t.Errorf("%d %v", rec.Code, rec.Header())
	}
	for _, bad := range []string{``, `{}`, `{"columns":[{"name":"a"}],"rows":[[1,2]]}`} {
		if rec := post("secret", bad); rec.Code != http.StatusBadRequest {
			t.Errorf("%q: %d, want 400", bad, rec.Code)
		}
	}
}

func TestExportEndpoint(t *testing.T) {
	f := &fakeDB{
		connected:  true,
		exportName: "users.csv",
		exportType: "text/csv; charset=utf-8",
		exportBody: "id,name\n1,Alice\n",
	}
	srv := newTestServer(t, f, "secret")

	// Unauthorized -> 401
	req := newRequest(http.MethodPost, "/api/export", bytes.NewBufferString(`{"sql":"SELECT 1","format":"csv"}`))
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("unauth export status = %d, want 401", rec.Code)
	}

	// Invalid format -> 400 BAD_REQUEST
	req = newRequest(http.MethodPost, "/api/export", bytes.NewBufferString(`{"sql":"SELECT 1","format":"xml"}`))
	req.Header.Set("X-Auth-Token", "secret")
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid format status = %d, want 400", rec.Code)
	}

	// CSV success on subpath
	req = newRequest(http.MethodPost, "/explorer/x/api/export", bytes.NewBufferString(`{"sql":"SELECT id, name FROM users","format":"csv","filename":"users"}`))
	req.Header.Set("X-Auth-Token", "secret")
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("csv export status = %d, want 200", rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); ct != "text/csv; charset=utf-8" {
		t.Fatalf("unexpected Content-Type: %q", ct)
	}
	if cd := rec.Header().Get("Content-Disposition"); cd != `attachment; filename="users.csv"` {
		t.Fatalf("unexpected Content-Disposition: %q", cd)
	}
	if cc := rec.Header().Get("Cache-Control"); cc != "no-store" {
		t.Fatalf("unexpected Cache-Control: %q", cc)
	}
	if rec.Body.String() != "id,name\n1,Alice\n" {
		t.Fatalf("unexpected CSV body: %q", rec.Body.String())
	}

	// JSON export success
	f.exportName = "users.json"
	f.exportType = "application/json; charset=utf-8"
	f.exportBody = "[\n  {\"id\":1}\n]\n"
	req = newRequest(http.MethodPost, "/api/export", bytes.NewBufferString(`{"sql":"SELECT 1 AS id","format":"json"}`))
	req.Header.Set("X-Auth-Token", "secret")
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || rec.Header().Get("Content-Disposition") != `attachment; filename="users.json"` {
		t.Fatalf("json export unexpected status=%d cd=%q", rec.Code, rec.Header().Get("Content-Disposition"))
	}

	// SQL error before headers -> 400 SQL_ERROR JSON without Content-Disposition
	f.exportErr = &pgconn.PgError{Code: "42P01", Message: `relation "nope" does not exist`}
	req = newRequest(http.MethodPost, "/api/export", bytes.NewBufferString(`{"sql":"SELECT * FROM nope","format":"csv"}`))
	req.Header.Set("X-Auth-Token", "secret")
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("sql error export status = %d, want 400", rec.Code)
	}
	if cd := rec.Header().Get("Content-Disposition"); cd != "" {
		t.Fatalf("expected no Content-Disposition on SQL error, got %q", cd)
	}
	var errResp ErrorResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &errResp); err != nil || errResp.Error.Code != "SQL_ERROR" {
		t.Fatalf("unexpected export SQL error payload: %s", rec.Body.String())
	}
}

type fakeRedis struct {
	slowerThan    int64
	slowLogResets int
	connected     bool
	autoConnected bool
	session       redis.SessionInfo
	keysResp      redis.KeysResponse
	keyDetail     redis.KeyDetailResponse
	keyErr        error
	cmdResp       redis.CommandResponse
}

func (f *fakeRedis) IsConnected() bool              { return f.connected }
func (f *fakeRedis) IsAutoConnected() bool          { return f.autoConnected }
func (f *fakeRedis) SessionInfo() redis.SessionInfo { return f.session }
func (f *fakeRedis) Connect(_ context.Context, p redis.ConnectParams) (redis.SessionInfo, error) {
	f.connected = true
	f.session = redis.SessionInfo{Connected: true, Host: p.Host, Port: p.Port, DB: p.DB, Databases: 16}
	return f.session, nil
}
func (f *fakeRedis) TestConnection(_ context.Context, _ redis.ConnectParams) (redis.TestConnectionResult, error) {
	return redis.TestConnectionResult{OK: true, ServerVersion: "7.2.4", DurationMs: 1.8}, nil
}
func (f *fakeRedis) DeleteByRegex(_ context.Context, req redis.DeleteByRegexRequest) (redis.DeleteByRegexResponse, error) {
	var del int64
	if !req.DryRun {
		del = 2
	}
	return redis.DeleteByRegexResponse{
		Regex:        req.Regex,
		ScanPattern:  req.ScanPattern,
		DryRun:       req.DryRun,
		ScannedCount: 5,
		MatchedCount: 2,
		DeletedCount: del,
		SampleKeys:   []redis.KeySummary{{Key: "cache:1", Type: "string", TTL: 60}},
		DBSize:       3,
		DurationMs:   1.2,
	}, nil
}
func (f *fakeRedis) SelectDB(_ context.Context, dbIdx int) (redis.SessionInfo, error) {
	f.session.DB = dbIdx
	return f.session, nil
}
func (f *fakeRedis) ScanKeys(_ context.Context, _, _ string, _ int) (redis.KeysResponse, error) {
	return f.keysResp, nil
}
func (f *fakeRedis) GetKey(_ context.Context, _ string) (redis.KeyDetailResponse, error) {
	if f.keyErr != nil {
		return redis.KeyDetailResponse{}, f.keyErr
	}
	return f.keyDetail, nil
}
func (f *fakeRedis) MutateKey(_ context.Context, req redis.MutateKeyRequest) (redis.KeyDetailResponse, error) {
	if req.Expected != nil && req.Expected.Value != nil && *req.Expected.Value == "old" {
		now := ""
		return redis.KeyDetailResponse{}, &redis.ConflictError{Reason: redis.ConflictChanged, Current: &now, Message: "changed"}
	}
	return redis.KeyDetailResponse{Key: req.Key, Type: req.Type, TTL: -1}, nil
}
func (f *fakeRedis) DeleteKeys(_ context.Context, keys []string) (int64, error) {
	return int64(len(keys)), nil
}
func (f *fakeRedis) ExecuteCommand(_ context.Context, _ string, _ []string) (redis.CommandResponse, error) {
	return f.cmdResp, nil
}
func (f *fakeRedis) GetInfo(_ context.Context) (redis.InfoResponse, error) {
	return redis.InfoResponse{
		Sections: map[string]map[string]string{"server": {"redis_version": "7.2.4"}},
		Raw:      "# Server\r\nredis_version:7.2.4\r\n",
	}, nil
}

func (f *fakeRedis) SlowLog(_ context.Context, _ int) (redis.SlowLogResponse, error) {
	return redis.SlowLogResponse{Entries: []redis.SlowLogEntry{}, SlowerThanUs: &f.slowerThan}, nil
}
func (f *fakeRedis) ResetSlowLog(_ context.Context) error { f.slowLogResets++; return nil }
func (f *fakeRedis) SetSlowLogThreshold(_ context.Context, us int64) error {
	f.slowerThan = us
	return nil
}

func (f *fakeRedis) MemoryUsage(_ context.Context, pattern, cursor string) (redis.MemoryPage, error) {
	return redis.MemoryPage{Cursor: cursor + "1", Keys: []redis.KeyMemory{{Key: pattern, Bytes: 7}}}, nil
}

func (f *fakeRedis) FindKeys(_ context.Context, text, cursor string) (redis.KeysResponse, error) {
	return redis.KeysResponse{Cursor: cursor + "1", HasMore: true, Keys: []redis.KeySummary{{Key: text, Type: "hash", TTL: -1}}}, nil
}

func TestRedisFindEndpoint(t *testing.T) {
	srv, err := NewServer(&fakeDB{}, Config{DistFS: fstest.MapFS{"index.html": {Data: []byte("x")}}, Redis: &fakeRedis{}})
	if err != nil {
		t.Fatal(err)
	}
	for method, want := range map[string]int{http.MethodGet: http.StatusOK, http.MethodPost: http.StatusMethodNotAllowed} {
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, newRequest(method, "/explorer/r1/api/redis/find?text=user%3A1&cursor=4", nil))
		if rec.Code != want {
			t.Errorf("%s: %d", method, rec.Code)
		}
		if body := rec.Body.String(); want == http.StatusOK && (!strings.Contains(body, `"cursor":"41"`) || !strings.Contains(body, `"key":"user:1"`)) {
			t.Errorf("%s", body)
		}
	}
}

func TestRedisMemoryEndpoint(t *testing.T) {
	srv, err := NewServer(&fakeDB{}, Config{DistFS: fstest.MapFS{"index.html": {Data: []byte("x")}}, Redis: &fakeRedis{}})
	if err != nil {
		t.Fatal(err)
	}
	for method, want := range map[string]int{http.MethodGet: http.StatusOK, http.MethodPost: http.StatusMethodNotAllowed} {
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, newRequest(method, "/explorer/r1/api/redis/memory?pattern=user:*&cursor=4", nil))
		if rec.Code != want {
			t.Errorf("%s: %d", method, rec.Code)
		}
		if want == http.StatusOK && !strings.Contains(rec.Body.String(), `"cursor":"41"`) || want == http.StatusOK && !strings.Contains(rec.Body.String(), `"key":"user:*"`) {
			t.Errorf("%s", rec.Body)
		}
	}
}

func (f *fakeRedis) Subscribe(_ context.Context, req redis.SubscribeRequest, emit func(redis.PubSubBatch) error) error {
	if len(req.Channels) == 0 {
		return &redis.BadRequestError{Message: "no channels"}
	}
	_ = emit(redis.PubSubBatch{Messages: []redis.PubSubMessage{}})
	_ = emit(redis.PubSubBatch{Messages: []redis.PubSubMessage{{Channel: req.Channels[0], Message: "a\nb"}}})
	return &redis.RedisCommandError{Message: "too much"}
}
func (f *fakeRedis) Monitor(_ context.Context, req redis.MonitorRequest, emit func(redis.MonitorBatch) error) error {
	if req.Seconds < 0 {
		return &redis.BadRequestError{Message: "seconds"}
	}
	_ = emit(redis.MonitorBatch{Commands: []redis.MonitorCommand{}})
	return emit(redis.MonitorBatch{Commands: []redis.MonitorCommand{{DB: 2, Client: "lua", Name: "GET", Args: "a"}}, Done: true})
}
func (f *fakeRedis) Publish(_ context.Context, _, _ string) (int64, error) { return 3, nil }
func (f *fakeRedis) PubSubChannels(_ context.Context) (redis.PubSubChannelsResponse, error) {
	return redis.PubSubChannelsResponse{Channels: []redis.PubSubChannel{{Name: "news", Subscribers: 2}}, Total: 1}, nil
}

func TestRedisPubSubEndpoints(t *testing.T) {
	srv, err := NewServer(&fakeDB{}, Config{DistFS: fstest.MapFS{"index.html": {Data: []byte("x")}}, Redis: &fakeRedis{}})
	if err != nil {
		t.Fatal(err)
	}
	call := func(method, path, body string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, newRequest(method, "/explorer/r1/api/redis/pubsub/"+path, strings.NewReader(body)))
		return rec
	}
	rec := call(http.MethodPost, "subscribe", `{"channels":["news"]}`)
	want := "data: {\"messages\":[]}\n\n" +
		"data: {\"messages\":[{\"time\":0,\"channel\":\"news\",\"message\":\"a\\nb\",\"size\":0}]}\n\n" +
		"data: {\"error\":{\"code\":\"REDIS_ERROR\",\"message\":\"too much\"}}\n\n"
	if rec.Header().Get("Content-Type") != "text/event-stream" || rec.Body.String() != want || !rec.Flushed {
		t.Errorf("%v\n%s", rec.Header(), rec.Body)
	}
	if rec := call(http.MethodPost, "subscribe", `{}`); rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "BAD_REQUEST") {
		t.Errorf("refused: %d %s", rec.Code, rec.Body)
	}
	if rec := call(http.MethodPost, "publish", `{"channel":"news","message":"x"}`); !strings.Contains(rec.Body.String(), `"receivers":3`) {
		t.Errorf("publish: %d %s", rec.Code, rec.Body)
	}
	if rec := call(http.MethodGet, "channels", ""); !strings.Contains(rec.Body.String(), `"name":"news","subscribers":2`) {
		t.Errorf("channels: %d %s", rec.Code, rec.Body)
	}
	for _, path := range []string{"subscribe", "publish"} {
		if rec := call(http.MethodGet, path, ""); rec.Code != http.StatusMethodNotAllowed {
			t.Errorf("GET %s: %d", path, rec.Code)
		}
	}
}

func TestRedisMonitorEndpoint(t *testing.T) {
	srv, err := NewServer(&fakeDB{}, Config{DistFS: fstest.MapFS{"index.html": {Data: []byte("x")}}, Redis: &fakeRedis{}})
	if err != nil {
		t.Fatal(err)
	}
	call := func(method, body string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, newRequest(method, "/explorer/r1/api/redis/monitor", strings.NewReader(body)))
		return rec
	}
	want := "data: {\"commands\":[]}\n\n" +
		"data: {\"commands\":[{\"time\":0,\"db\":2,\"client\":\"lua\",\"name\":\"GET\",\"args\":\"a\"}],\"done\":true}\n\n"
	if rec := call(http.MethodPost, `{"seconds":10}`); rec.Header().Get("Content-Type") != "text/event-stream" || rec.Body.String() != want {
		t.Errorf("%v\n%s", rec.Header(), rec.Body)
	}
	if rec := call(http.MethodPost, `{"seconds":-1}`); rec.Code != http.StatusBadRequest {
		t.Errorf("refused: %d %s", rec.Code, rec.Body)
	}
	if rec := call(http.MethodGet, ""); rec.Code != http.StatusMethodNotAllowed {
		t.Errorf("GET: %d", rec.Code)
	}
}

func TestRedisSlowLogEndpoint(t *testing.T) {
	fr := &fakeRedis{slowerThan: 10000}
	srv, err := NewServer(&fakeDB{}, Config{DistFS: fstest.MapFS{"index.html": {Data: []byte("x")}}, Redis: fr})
	if err != nil {
		t.Fatal(err)
	}
	call := func(method, body string) (int, string) {
		rec := httptest.NewRecorder()
		srv.Handler().ServeHTTP(rec, newRequest(method, "/explorer/r1/api/redis/slowlog", strings.NewReader(body)))
		return rec.Code, rec.Body.String()
	}
	if code, body := call(http.MethodGet, ""); code != http.StatusOK || !strings.Contains(body, `"slowerThanUs":10000`) || fr.slowLogResets != 0 {
		t.Errorf("GET: %d %s", code, body)
	}
	if code, body := call(http.MethodPut, `{"slowerThanUs":0}`); code != http.StatusOK || !strings.Contains(body, `"slowerThanUs":0`) {
		t.Errorf("PUT: %d %s", code, body)
	}
	if code, _ := call(http.MethodPut, `{}`); code != http.StatusBadRequest {
		t.Errorf("PUT without a value: %d", code)
	}
	if code, _ := call(http.MethodDelete, ""); code != http.StatusOK || fr.slowLogResets != 1 {
		t.Errorf("DELETE: %d", code)
	}
	if code, _ := call(http.MethodPost, ""); code != http.StatusMethodNotAllowed {
		t.Errorf("POST: %d", code)
	}
}

func TestRedisEndpointsAndSubpathAuth(t *testing.T) {
	val := "hello"
	fr := &fakeRedis{
		connected:     true,
		autoConnected: true,
		session:       redis.SessionInfo{Connected: true, AutoConnected: true, Host: "redis", Port: 6379, DB: 0, Databases: 16},
		keysResp:      redis.KeysResponse{Cursor: "0", HasMore: false, Keys: []redis.KeySummary{{Key: "app:k", Type: "string", TTL: -1}}},
		keyDetail:     redis.KeyDetailResponse{Key: "app:k", Type: "string", TTL: -1, StringValue: &val},
		cmdResp:       redis.CommandResponse{Args: []string{"PING"}, ResultType: "status", Result: "PONG", Formatted: "PONG"},
	}
	dist := fstest.MapFS{"index.html": &fstest.MapFile{Data: []byte("<html></html>")}}
	srv, err := NewServer(&fakeDB{}, Config{AuthToken: "sec", DistFS: dist, Redis: fr})
	if err != nil {
		t.Fatalf("NewServer failed: %v", err)
	}

	// Health exposes redisConnected & redisAutoConnected
	req := newRequest(http.MethodGet, "/explorer/r1/api/health", nil)
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	var h healthResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &h); err != nil || !h.RedisConnected || !h.RedisAutoConnected {
		t.Fatalf("unexpected health: %s", rec.Body.String())
	}

	// Unauthorized without token
	req = newRequest(http.MethodGet, "/api/redis/keys", nil)
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d", rec.Code)
	}

	// Authorized keys on subpath
	req = newRequest(http.MethodGet, "/explorer/r1/api/redis/keys?pattern=*", nil)
	req.Header.Set("X-Auth-Token", "sec")
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "app:k") {
		t.Fatalf("unexpected keys resp: %d %s", rec.Code, rec.Body.String())
	}

	// Missing key -> 404 KEY_NOT_FOUND
	fr.keyErr = redis.ErrKeyNotFound
	req = newRequest(http.MethodGet, "/api/redis/key?key=missing", nil)
	req.Header.Set("X-Auth-Token", "sec")
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusNotFound || !strings.Contains(rec.Body.String(), "KEY_NOT_FOUND") {
		t.Fatalf("expected 404 KEY_NOT_FOUND, got %d %s", rec.Code, rec.Body.String())
	}

	// PUT /api/redis/key
	req = newRequest(http.MethodPut, "/explorer/r1/api/redis/key", bytes.NewBufferString(`{"key":"app:k","type":"string","op":"set","value":"v2"}`))
	req.Header.Set("X-Auth-Token", "sec")
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("put key failed: %d %s", rec.Code, rec.Body.String())
	}

	// A value that someone else changed -> 409 CONFLICT with the value, even if that is empty
	req = newRequest(http.MethodPut, "/api/redis/key", bytes.NewBufferString(`{"key":"app:k","op":"set","value":"v3","expected":{"type":"string","value":"old"}}`))
	req.Header.Set("X-Auth-Token", "sec")
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), `"conflict":{"reason":"changed","current":""}`) {
		t.Fatalf("expected 409 CONFLICT, got %d %s", rec.Code, rec.Body.String())
	}

	// DELETE /api/redis/key
	req = newRequest(http.MethodDelete, "/api/redis/key?key=app:k", nil)
	req.Header.Set("X-Auth-Token", "sec")
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"deleted":1`) {
		t.Fatalf("delete key failed: %d %s", rec.Code, rec.Body.String())
	}

	// POST /api/redis/command
	req = newRequest(http.MethodPost, "/explorer/r1/api/redis/command", bytes.NewBufferString(`{"command":"PING"}`))
	req.Header.Set("X-Auth-Token", "sec")
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"PONG"`) {
		t.Fatalf("command failed: %d %s", rec.Code, rec.Body.String())
	}

	// GET /api/redis/info
	req = newRequest(http.MethodGet, "/explorer/r1/api/redis/info", nil)
	req.Header.Set("X-Auth-Token", "sec")
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"7.2.4"`) {
		t.Fatalf("redis info failed: %d %s", rec.Code, rec.Body.String())
	}

	// POST /api/redis/session/test
	req = newRequest(http.MethodPost, "/explorer/r1/api/redis/session/test", bytes.NewBufferString(`{"host":"redis","port":6379,"useCurrentPassword":true}`))
	req.Header.Set("X-Auth-Token", "sec")
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"serverVersion":"7.2.4"`) {
		t.Fatalf("redis test connection failed: %d %s", rec.Code, rec.Body.String())
	}

	// POST /api/redis/keys/delete-regex (dry run & delete)
	req = newRequest(http.MethodPost, "/explorer/r1/api/redis/keys/delete-regex", bytes.NewBufferString(`{"regex":"^cache:","dryRun":true}`))
	req.Header.Set("X-Auth-Token", "sec")
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"matchedCount":2`) || !strings.Contains(rec.Body.String(), `"deletedCount":0`) {
		t.Fatalf("redis regex dry-run failed: %d %s", rec.Code, rec.Body.String())
	}
	req = newRequest(http.MethodPost, "/explorer/r1/api/redis/keys/delete-regex", bytes.NewBufferString(`{"regex":"^cache:","dryRun":false}`))
	req.Header.Set("X-Auth-Token", "sec")
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"deletedCount":2`) {
		t.Fatalf("redis regex delete failed: %d %s", rec.Code, rec.Body.String())
	}

	// GET /api/table/ddl
	req = newRequest(http.MethodGet, "/explorer/r1/api/table/ddl?schema=public&table=users", nil)
	req.Header.Set("X-Auth-Token", "sec")
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "CREATE TABLE") {
		t.Fatalf("table ddl failed: %d %s", rec.Code, rec.Body.String())
	}

	// POST /api/session/test
	req = newRequest(http.MethodPost, "/explorer/r1/api/session/test", bytes.NewBufferString(`{"host":"127.0.0.1","port":5432,"user":"demo","database":"shop","useCurrentPassword":true}`))
	req.Header.Set("X-Auth-Token", "sec")
	rec = httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"serverVersion":"16.6"`) {
		t.Fatalf("session test failed: %d %s", rec.Code, rec.Body.String())
	}
}

func TestConsoleRequests(t *testing.T) {
	f := &fakeDB{}
	srv := newTestServer(t, f, "")
	post := func(path, body string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		srv.serveHTTP(rec, newRequest(http.MethodPost, path, strings.NewReader(body)))
		return rec
	}

	post("/api/query", `{"sql":"COMMIT","consoleId":"c1","inTransaction":true}`)
	if want := (db.ConsoleRef{ConsoleID: "c1", InTransaction: true}); f.lastQueryReq.ConsoleRef != want {
		t.Errorf("console = %+v, want %+v", f.lastQueryReq.ConsoleRef, want)
	}

	f.queryErr = &db.ConsoleError{Err: &pgconn.PgError{Code: "22012", Message: "division by zero"}, TxStatus: db.TxFailed}
	rec := post("/api/query", `{"sql":"SELECT 1/0","consoleId":"c1"}`)
	if body := rec.Body.String(); rec.Code != http.StatusBadRequest || !strings.Contains(body, `"sqlState":"22012"`) || !strings.Contains(body, `"txStatus":"failed"`) {
		t.Errorf("SQL error: %d %s", rec.Code, body)
	}

	f.queryErr = &db.ConsoleError{Err: db.ErrTransactionLost, TxStatus: db.TxIdle}
	rec = post("/api/query", `{"sql":"COMMIT","consoleId":"c1"}`)
	if body := rec.Body.String(); rec.Code != http.StatusConflict || !strings.Contains(body, `"code":"TRANSACTION_LOST"`) {
		t.Errorf("lost transaction: %d %s", rec.Code, body)
	}

	if rec := post("/explorer/x/api/console/c1/close", ""); rec.Code != http.StatusNoContent || len(f.closedConsoles) != 1 || f.closedConsoles[0] != "c1" {
		t.Errorf("close: %d %v", rec.Code, f.closedConsoles)
	}
}

func TestWorkspaces(t *testing.T) {
	srv := newTestServer(t, &fakeDB{}, "secret")
	do := func(method, window, body, token string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		req := newRequest(method, "/explorer/x/api/workspace?window="+window, strings.NewReader(body))
		req.Header.Set("X-Auth-Token", token)
		srv.serveHTTP(rec, req)
		return rec
	}
	open := func(window string) (id, workspace string) {
		t.Helper()
		var got struct {
			Window    string
			Workspace json.RawMessage
		}
		if err := json.Unmarshal(do(http.MethodPost, window, "", "secret").Body.Bytes(), &got); err != nil || got.Window == "" {
			t.Fatalf("open: %+v, %v", got, err)
		}
		return got.Window, string(got.Workspace)
	}
	a, empty := open("")
	b, _ := open("")
	if empty != "null" || a == b {
		t.Errorf("two new windows: %q and %q, %s", a, b, empty)
	}
	do(http.MethodPut, a, `{"tabs":"A"}`, "secret")
	do(http.MethodPut, b, `{"tabs":"B"}`, "secret")

	// A reload brings back the window's own tabs.
	do(http.MethodDelete, a, "", "secret")
	if id, ws := open(a); id != a || ws != `{"tabs":"A"}` {
		t.Errorf("reload of a: %s %s", id, ws)
	}
	// Nothing was closed: a new window is empty, and one with the id of a window in use gets a copy.
	if _, ws := open("new"); ws != "null" {
		t.Errorf("a new window beside two others: %s", ws)
	}
	if id, ws := open(b); id == b || ws != `{"tabs":"B"}` {
		t.Errorf("a duplicate of b: %s %s", id, ws)
	}
	// What was closed last comes back in the next window.
	do(http.MethodDelete, a, "", "secret")
	do(http.MethodDelete, b, "", "secret")
	if id, ws := open(""); id != b || ws != `{"tabs":"B"}` {
		t.Errorf("after closing both: %s %s", id, ws)
	}

	if rec := do(http.MethodPut, a, `{"tabs":`, "secret"); rec.Code != http.StatusBadRequest {
		t.Errorf("invalid JSON: %d", rec.Code)
	}
	for _, method := range []string{http.MethodPost, http.MethodPut, http.MethodDelete} {
		if rec := do(method, a, "{}", "wrong"); rec.Code != http.StatusUnauthorized {
			t.Errorf("%s without the token: %d", method, rec.Code)
		}
	}
	for i := range maxWorkspaces + 5 {
		do(http.MethodPut, "w"+strconv.Itoa(i), "{}", "secret")
	}
	if n := len(srv.workspace.byWindow); n != maxWorkspaces {
		t.Errorf("%d windows are remembered", n)
	}
}

func TestQueryStatus(t *testing.T) {
	srv, err := NewServer(&fakeDB{}, Config{})
	if err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, newRequest(http.MethodGet, "/explorer/x/api/query/q1", nil))
	if rec.Code != http.StatusOK || strings.TrimSpace(rec.Body.String()) != `{"state":"queued","position":2}` {
		t.Errorf("%d %s", rec.Code, rec.Body.String())
	}
}

func TestLimitErrors(t *testing.T) {
	for _, tc := range []struct {
		err          error
		status       int
		code, inHint string
	}{
		{&db.BusyError{Before: 2, Now: 20}, http.StatusServiceUnavailable, "SERVER_BUSY", "lighter"},
		{db.ErrConnectionLimit, http.StatusServiceUnavailable, "CONNECTION_LIMIT", "consoles"},
		{&pgconn.PgError{Code: "57014", Message: "timeout"}, http.StatusBadRequest, "SQL_ERROR", "statement_timeout"},
		{&pgconn.PgError{Code: "25006", Message: "ro"}, http.StatusBadRequest, "SQL_ERROR", "read-only"},
		{&pgconn.PgError{Code: "55P03", Message: "lock"}, http.StatusBadRequest, "SQL_ERROR", "transaction"},
	} {
		if status, d := dbErrorDetail(tc.err); status != tc.status || d.Code != tc.code || !strings.Contains(d.Hint, tc.inHint) {
			t.Errorf("%v: %d %+v", tc.err, status, d)
		}
	}
}
