package api

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
)

var databaseRequests = []struct {
	name, method, path, body string
	want                     string
}{
	{"schema", "GET", "/api/schema?database=orders", "", "orders"},
	{"schema, default", "GET", "/api/schema", "", ""},
	{"ddl", "GET", "/api/table/ddl?schema=public&table=t&database=a%20b", "", "a b"},
	{"query", "POST", "/api/query", `{"sql":"select 1","database":"orders"}`, "orders"},
	{"query, default", "POST", "/api/query", `{"sql":"select 1"}`, ""},
	{"mutate", "POST", "/api/data/mutate", `{"schema":"public","table":"t","database":"orders"}`, "orders"},
	{"import", "POST", "/api/import", `{"schema":"public","table":"t","columns":["a"],"database":"orders"}` + "\n1\n", "orders"},
	{"export", "POST", "/api/export", `{"sql":"select 1","format":"csv","database":"orders"}`, "orders"},
}

// Each operation runs in the database its request names.
func TestRequestsRunInTheirDatabase(t *testing.T) {
	for _, c := range databaseRequests {
		t.Run(c.name, func(t *testing.T) {
			f := &fakeDB{connected: true, exportName: "x.csv", exportType: "text/csv"}
			rec := httptest.NewRecorder()
			newTestServer(t, f, "").Handler().ServeHTTP(rec, httptest.NewRequest(c.method, c.path, strings.NewReader(c.body)))
			if rec.Code != http.StatusOK {
				t.Fatalf("status = %d: %s", rec.Code, rec.Body)
			}
			if len(f.databases) != 1 || f.databases[0] != c.want {
				t.Fatalf("databases = %q, want [%q]", f.databases, c.want)
			}
		})
	}
}

// A database that cannot be opened is told, and nothing runs in another one in its place.
func TestDatabaseThatCannotBeOpened(t *testing.T) {
	for _, c := range databaseRequests {
		t.Run(c.name, func(t *testing.T) {
			f := &fakeDB{connected: true, databaseErr: &pgconn.PgError{Code: "3D000", Message: `database "orders" does not exist`}}
			rec := httptest.NewRecorder()
			newTestServer(t, f, "").Handler().ServeHTTP(rec, httptest.NewRequest(c.method, c.path, strings.NewReader(c.body)))
			if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "3D000") {
				t.Fatalf("status = %d: %s", rec.Code, rec.Body)
			}
			if f.lastMutateReq.Table != "" || f.lastImportReq.Table != "" || f.lastExportReq.SQL != "" {
				t.Fatal("the operation ran")
			}
		})
	}
}
