package api

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"datacc/internal/db"
)

// brokenExport writes some rows and then fails, or writes without end.
type brokenExport struct {
	*fakeDB
	endless bool
	ended   chan error
}

func (b *brokenExport) InDatabase(context.Context, string) (db.Session, error) { return b, nil }

func (b *brokenExport) ExportQuery(_ context.Context, w io.Writer, _ db.ExportRequest, setHeaders func(string, string)) error {
	setHeaders("t.csv", "text/csv")
	_, err := w.Write([]byte("id\n1\n"))
	for b.endless && err == nil {
		_, err = w.Write(bytes.Repeat([]byte("x"), 1<<20))
	}
	if err == nil {
		err = errors.New("the server went away")
	}
	b.ended <- err
	return err
}

// post returns no error if the response is whole.
func post(t *testing.T, b *brokenExport, read bool) error {
	b.fakeDB, b.ended = &fakeDB{}, make(chan error, 1)
	srv, err := NewServer(b, Config{})
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(srv.Handler())
	t.Cleanup(ts.Close)
	resp, err := http.Post(ts.URL+"/api/export", "application/json", strings.NewReader(`{"sql":"select 1","format":"csv"}`))
	if err != nil {
		return err
	}
	t.Cleanup(func() { resp.Body.Close() })
	if read {
		_, err = io.ReadAll(resp.Body)
	}
	return err
}

func TestCutExportIsNotAWholeResponse(t *testing.T) {
	if err := post(t, &brokenExport{}, true); err == nil {
		t.Error("the client cannot tell that the export failed")
	}
}

func TestStalledExportEnds(t *testing.T) {
	exportStall = 200 * time.Millisecond
	defer func() { exportStall = 30 * time.Second }()
	b := &brokenExport{endless: true}
	_ = post(t, b, false)
	select {
	case <-b.ended:
	case <-time.After(5 * time.Second):
		t.Error("still writing to a client that does not read")
	}
}
