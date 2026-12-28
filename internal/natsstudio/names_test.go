package natsstudio

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/nats-io/nats.go"
)

func TestStreamNamesStandBesideTheScreen(t *testing.T) {
	port := testServer(t, nil, []string{"-js"})
	nc, e := nats.Connect(fmt.Sprintf("nats://127.0.0.1:%d", port))
	if e != nil {
		t.Fatal(e)
	}
	defer nc.Close()
	j, _ := nc.JetStream()
	// More than one answer holds.
	for i := range 1030 {
		if _, e := j.AddStream(&nats.StreamConfig{Name: fmt.Sprintf("S%04d", i), Storage: nats.MemoryStorage}); e != nil {
			t.Fatal(e)
		}
	}
	s := NewService(context.Background(), Profile{Host: "127.0.0.1", Port: port, Write: true}, nil)
	defer s.Close()
	names, e := s.StreamNames(t.Context()) // before the screen was opened
	slices.Sort(names)
	if e != nil || len(slices.Compact(names)) != 1030 || names[1029] != "S1029" {
		t.Fatal(len(names), e)
	}
	c, e := s.Open(nil)
	if e != nil {
		t.Fatal(e)
	}
	plan, e := s.Session().Run(c.ID, Command{Op: "createStream", Stream: "NEW", Body: `{"subjects":["new"],"storage":"memory"}`})
	if e != nil {
		t.Fatal(e)
	}
	if _, e := s.StreamNames(t.Context()); e != nil {
		t.Fatal(e)
	}
	if again, e := s.Open(nil); e != nil || again.ID != c.ID {
		t.Fatal("the screen lost its connection", e)
	}
	if _, e := s.Session().Run(c.ID, Command{Op: "commit", Name: plan.Challenge}); e != nil {
		t.Fatal("the preview was lost", e)
	}
	s.Disconnect()
	s.auto.Host = ""
	if _, e := s.StreamNames(t.Context()); e == nil {
		t.Error("connected again by itself")
	}
}

func TestRefusedStreamNamesDoNotEndTheOperationInHand(t *testing.T) {
	dir := t.TempDir()
	conf := `jetstream {store_dir: "/tmp/store"}
authorization {users: [{user: some, password: p, permissions: {publish: {deny: "$JS.API.STREAM.NAMES"}}}]}
`
	if e := os.WriteFile(filepath.Join(dir, "nats.conf"), []byte(conf), 0600); e != nil {
		t.Fatal(e)
	}
	port := testServer(t, []string{"-v", dir + ":/test:ro"}, []string{"-c", "/test/nats.conf"})
	s := NewService(context.Background(), Profile{Host: "127.0.0.1", Port: port, User: "some", Password: "p"}, nil)
	defer s.Close()
	c, e := s.Open(nil)
	if e != nil {
		t.Fatal(e)
	}
	listening := make(chan error, 1)
	go func() {
		_, e := s.Session().Run(c.ID, Command{Op: "live", Subject: "a"})
		listening <- e
	}()
	time.Sleep(300 * time.Millisecond)
	began := time.Now()
	if _, e := s.StreamNames(t.Context()); e != refused || time.Since(began) > 2*time.Second {
		t.Errorf("%v after %v", e, time.Since(began))
	}
	if e := <-listening; e != nil {
		t.Error("the operation in hand ended:", e)
	}
}

func TestStreamNamesWithoutJetStream(t *testing.T) {
	port := testServer(t, nil, nil)
	s := NewService(context.Background(), Profile{Host: "127.0.0.1", Port: port}, nil)
	defer s.Close()
	if _, e := s.StreamNames(t.Context()); e != disabled {
		t.Error(e)
	}
}
