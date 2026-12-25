package natsstudio

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/nats-io/nats.go"
)

func text(t *testing.T, dir, name string) string {
	t.Helper()
	b, e := os.ReadFile(filepath.Join(dir, name))
	if e != nil {
		t.Fatal(e)
	}
	return string(b)
}

// runFile does what the screen does: a snapshot is downloaded, an archive to restore uploaded first.
func runFile(m *Manager, id string, c Command, path string) (Result, error) {
	if c.Op == "restore" {
		b, e := os.ReadFile(path)
		if e != nil {
			return Result{}, e
		}
		if c.File, e = m.Upload(id, b); e != nil {
			return Result{}, e
		}
		return m.Run(id, c)
	}
	r, e := m.Run(id, c)
	if e != nil {
		return r, e
	}
	b, saved, e := m.Archive(id, r.File)
	if e != nil {
		return r, e
	}
	if e = os.WriteFile(path, b, 0o600); e == nil {
		saved()
	}
	return r, e
}

// Read lists the streams of a server without a login.
func Read(ctx context.Context, port int) (Report, error) {
	var m Manager
	defer m.Close("")
	s, e := m.Open(ctx, Profile{Host: "127.0.0.1", Port: port})
	if e != nil {
		return Report{}, e
	}
	r, e := m.Run(s.ID, Command{Op: "streams"})
	if e != nil {
		return Report{}, e
	}
	return *r.Inventory, nil
}

// A snapshot that only this process holds is no reason to delete a stream: the user must have it.
func TestDeletionNeedsTheDownload(t *testing.T) {
	port, _, j := local(t, "-js")
	if _, e := j.AddStream(&nats.StreamConfig{Name: "D", Subjects: []string{"d"}}); e != nil {
		t.Fatal(e)
	}
	if _, e := j.Publish("d", []byte("one")); e != nil {
		t.Fatal(e)
	}
	m, s := session1(t, Profile{Port: port, Write: true})
	r, e := m.Run(s.ID, Command{Op: "snapshot", Stream: "D"})
	if e != nil || r.File == "" {
		t.Fatal(r, e)
	}
	remove := Command{Op: "deleteStream", Stream: "D"}
	if _, e := m.Run(s.ID, remove); e != needBackup {
		t.Fatal("deletion without the download", e)
	}
	if _, _, e := m.Archive(s.ID, "other"); e != changed {
		t.Fatal(e)
	}
	if _, _, e := m.Archive("other", r.File); e != closed {
		t.Fatal(e)
	}
	data, saved, e := m.Archive(s.ID, r.File)
	if e != nil {
		t.Fatal(e)
	}
	if _, e := m.Run(s.ID, remove); e != needBackup {
		t.Fatal("deletion before the download ended", e)
	}
	saved()
	confirm(t, m, s.ID, remove)

	// Nothing to restore from without an upload, and an upload serves one restore.
	restore := Command{Op: "restore", Stream: "D"}
	if _, e := m.Run(s.ID, restore); e != changed {
		t.Fatal(e)
	}
	if restore.File, e = m.Upload(s.ID, data); e != nil {
		t.Fatal(e)
	}
	confirm(t, m, s.ID, restore)
	if i, e := j.StreamInfo("D"); e != nil || i.State.Msgs != 1 {
		t.Fatal(i, e)
	}
	if _, e := m.Run(s.ID, restore); e != changed {
		t.Fatal("the archive is still held", e)
	}
	if _, e := m.Upload(s.ID, make([]byte, maxArchive+1)); e != limit {
		t.Fatal(e)
	}
}

func TestTranslated(t *testing.T) {
	for en := range turkish {
		if translated("", en) != en || translated("tr", en) == en {
			t.Error(en)
		}
	}
	if len(turkish) != 2 || translated("tr", "x") != "x" {
		t.Error("texts", len(turkish))
	}
}
