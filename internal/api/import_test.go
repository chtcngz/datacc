package api

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestImportSplitsHeaderAndRows(t *testing.T) {
	post := func(f *fakeDB, body string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPost, "/explorer/r1/api/import", strings.NewReader(body))
		newTestServer(t, f, "").Handler().ServeHTTP(rec, req)
		return rec
	}
	f := &fakeDB{connected: true}
	if rec := post(f, "{\"schema\":\"s\",\"table\":\"t\",\"columns\":[\"a\",\"b\"]}\n1,\"x\ny\"\n2,\n"); rec.Code != http.StatusOK {
		t.Fatalf("status = %d: %s", rec.Code, rec.Body)
	}
	if f.importedRows != "1,\"x\ny\"\n2,\n" || strings.Join(f.lastImportReq.Columns, ",") != "a,b" {
		t.Errorf("rows = %q, request = %+v", f.importedRows, f.lastImportReq)
	}
	for _, body := range []string{"", "1,2\n3,4\n", `{"table":"t"}`} {
		f := &fakeDB{connected: true}
		if rec := post(f, body); rec.Code != http.StatusBadRequest || len(f.databases) != 0 {
			t.Errorf("%q: status = %d, databases = %q", body, rec.Code, f.databases)
		}
	}
}
