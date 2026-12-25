package natsstudio

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
)

func TestServiceTriesLoginsAndKeepsSecrets(t *testing.T) {
	port := testServer(t, nil, []string{"-js", "--user", "u", "--pass", "hunter2"})
	good, bad := Login{User: "u", Password: "hunter2"}, Login{User: "u", Password: "old"}
	s := NewService(context.Background(), Profile{Host: "127.0.0.1", Port: port}, []Login{{Token: "x"}, bad, good})
	defer s.Close()
	if i := s.Info(); !i.Connected || !i.AutoConnected || i.Login != "token" {
		t.Fatalf("%+v", i)
	}
	c, e := s.Open(nil)
	if e != nil || c.Write {
		t.Fatal(c, e)
	}
	if again, e := s.Open(nil); e != nil || again.ID != c.ID {
		t.Fatal("a second page got another connection", e)
	}
	i := s.Info()
	if b, _ := json.Marshal(i); i.Login != "user" || i.User != "u" || strings.Contains(string(b), "hunter2") {
		t.Fatalf("%s", b)
	}
	yes, no := true, false
	w, e := s.Open(&yes)
	if e != nil || !w.Write || w.ID == c.ID || !s.Info().Write {
		t.Fatal(w, e)
	}
	if _, e := s.Session().Run(c.ID, Command{Op: "streams"}); e != closed {
		t.Fatal("the read-only session is still there", e)
	}
	if r, e := s.Open(&no); e != nil || r.Write {
		t.Fatal(r, e)
	}

	// The form: an empty password is the one before, for the same server and user only.
	at := Profile{Host: " 127.0.0.1 ", Port: port, User: "u"}
	if _, e := s.Connect(Params{Profile: at, Kind: "user", Keep: true}); e != nil {
		t.Fatal(e)
	}
	id := s.conn.ID
	for name, p := range map[string]Params{
		"not kept":       {Profile: at, Kind: "user"},
		"another user":   {Profile: Profile{Host: "127.0.0.1", Port: port, User: "v"}, Kind: "user", Keep: true},
		"another server": {Profile: Profile{Host: "localhost", Port: port, User: "u"}, Kind: "user", Keep: true},
		"no login":       {Profile: Profile{Host: "127.0.0.1", Port: port}, Keep: true},
	} {
		if _, e := s.Connect(p); e == nil || e.Error() != "auth" {
			t.Error(name, e)
		}
	}
	if _, e := s.Connect(Params{Profile: Profile{Host: "127.0.0.1", Port: port}, Kind: "token", Keep: true}); e != invalid {
		t.Error("an empty token", e)
	}
	// What could not be connected to is not remembered: the one before is there again.
	if back, e := s.Open(nil); e != nil || back.ID == id || !s.Info().AutoConnected {
		t.Error(back, e)
	}

	if i := s.Disconnect(); i.Connected || i.AutoConnected || i.Host != "127.0.0.1" {
		t.Errorf("%+v", i)
	}
	if _, e := s.Open(nil); e != closed {
		t.Error("connected again by itself", e)
	}
	if _, e := s.Connect(Params{Profile: at, Kind: "user", Keep: true}); e != nil {
		t.Error("the configured login is gone", e)
	}
}

func TestServiceForgetsATypedLogin(t *testing.T) {
	port := testServer(t, nil, []string{"-js", "--user", "u", "--pass", "p"})
	s := NewService(context.Background(), Profile{Port: 4222}, nil)
	defer s.Close()
	if s.Info().Connected {
		t.Fatal("connected to nothing")
	}
	p := Params{Profile: Profile{Host: "127.0.0.1", Port: port, User: "u", Password: "p"}, Kind: "user"}
	if i, e := s.Connect(p); e != nil || !i.Connected || i.AutoConnected {
		t.Fatal(i, e)
	}
	s.Disconnect()
	p.Password, p.Keep = "", true
	if _, e := s.Connect(p); e == nil || e.Error() != "auth" {
		t.Fatal(e)
	}
	if i := s.Info(); i.Connected || i.Host != "" {
		t.Fatalf("%+v", i)
	}
}

func TestKeptCertificates(t *testing.T) {
	if _, _, e := options(Profile{Host: "a", Port: 1, TLS: true, CA: "no PEM"}); e != certificate {
		t.Error(e)
	}
	if _, _, e := options(Profile{Host: "a", Port: 1, TLS: true, Cert: "a", Key: "b"}); e != certificate {
		t.Error(e)
	}
	if _, _, e := options(Profile{Host: "a.example", Port: 1}); e != nil {
		t.Error("a remote server without TLS", e)
	}
}
