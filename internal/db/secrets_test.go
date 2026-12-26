package db

import (
	"context"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"net/netip"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
)

// askingServer is a PostgreSQL that asks for the password as text, and tells what it was given.
func askingServer(t *testing.T) (port int, given chan string) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { l.Close() })
	given = make(chan string, 10)
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				return
			}
			go func() {
				defer c.Close()
				size := make([]byte, 4)
				if _, err := io.ReadFull(c, size); err != nil {
					return
				}
				_, _ = io.CopyN(io.Discard, c, int64(binary.BigEndian.Uint32(size))-4)
				_, _ = c.Write([]byte{'R', 0, 0, 0, 8, 0, 0, 0, 3})
				head := make([]byte, 5)
				if _, err := io.ReadFull(c, head); err != nil {
					return
				}
				text := make([]byte, binary.BigEndian.Uint32(head[1:])-4)
				_, _ = io.ReadFull(c, text)
				given <- strings.TrimRight(string(text), "\x00")
			}()
		}
	}()
	return l.Addr().(*net.TCPAddr).Port, given
}

func TestSavedPasswordStaysWithItsServer(t *testing.T) {
	port, given := askingServer(t)
	at := func(p ConnectParams) ConnectParams {
		p.Host, p.Port, p.SSLMode = "127.0.0.1", port, "disable"
		return p
	}
	ask := func(m *Manager, p ConnectParams) (string, error) {
		t.Helper()
		p.UseCurrentPassword = true
		_, testErr := m.TestConnection(context.Background(), p)
		_, connectErr := m.Connect(context.Background(), p)
		if testErr == nil || connectErr == nil {
			t.Fatal("the server lets nobody in")
		}
		first, second := <-given, <-given
		if first != second {
			t.Errorf("test sent %q, connect %q", first, second)
		}
		return first, connectErr
	}

	elsewhere := NewManager(context.Background(), ConnectParams{Host: "127.0.0.1", Port: 1, User: "ann", Password: "hunter2"})
	if got, err := ask(elsewhere, at(ConnectParams{User: "ann"})); got != "" || !strings.Contains(err.Error(), "another server or user") {
		t.Errorf("another server was given %q, %v", got, err)
	}

	here := NewManager(context.Background(), at(ConnectParams{User: "ann", Password: "hunter2"}))
	<-given
	if got, err := ask(here, at(ConnectParams{User: " ann ", Database: "other"})); got != "hunter2" || strings.Contains(err.Error(), "another server") {
		t.Errorf("the same server was given %q, %v", got, err)
	}
	if got, _ := ask(here, at(ConnectParams{User: "bob"})); got != "" {
		t.Errorf("another user was given %q", got)
	}
}

func TestOnInternet(t *testing.T) {
	for ip, want := range map[string]bool{
		"127.0.0.1": false, "10.1.2.3": false, "172.17.0.1": false, "192.168.1.5": false, "100.100.1.1": false, "169.254.1.1": false,
		"::1": false, "fd00::1": false, "fe80::1": false, "::ffff:10.0.0.1": false,
		"8.8.8.8": true, "::ffff:8.8.8.8": true, "2001:4860:4860::8888": true,
	} {
		if got := onInternet(netip.MustParseAddr(ip)); got != want {
			t.Errorf("%s: %v, want %v", ip, got, want)
		}
	}
}

func TestPreferStaysEncryptedOnTheInternet(t *testing.T) {
	for _, c := range []struct {
		host, mode string
		plain      bool
	}{
		{"8.8.8.8", "prefer", false}, {"10.0.0.1", "prefer", true}, {"8.8.8.8", "disable", true}, {"8.8.8.8", "allow", true}, {"8.8.8.8", "require", false},
	} {
		cfg, err := pgconn.ParseConfig(buildDSN(ConnectParams{Host: c.host, Port: 5432, User: "u", Database: "d", SSLMode: c.mode}))
		if err != nil {
			t.Fatal(err)
		}
		keepEncrypted(context.Background(), cfg)
		got := cfg.TLSConfig == nil
		for _, f := range cfg.Fallbacks {
			got = got || f.TLSConfig == nil
		}
		if got != c.plain {
			t.Errorf("%s with %s can be unencrypted: %v, want %v", c.host, c.mode, got, c.plain)
		}
	}
	if err := connectError(errors.New("server refused TLS connection"), false); !strings.Contains(err.Error(), "SSL mode disable") {
		t.Error(err)
	}
}

// The advice comes only where the unencrypted try was not made.
func TestAdviceToConnectUnencrypted(t *testing.T) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				return
			}
			_, _ = io.ReadFull(c, make([]byte, 8))
			_, _ = c.Write([]byte("N"))
			_ = c.Close()
		}
	}()
	m := NewManager(context.Background(), ConnectParams{})
	for mode, want := range map[string]bool{"require": true, "prefer": false} {
		_, err := m.Connect(context.Background(), ConnectParams{Host: "127.0.0.1", Port: l.Addr().(*net.TCPAddr).Port, SSLMode: mode})
		if err == nil || strings.Contains(err.Error(), "SSL mode disable") != want {
			t.Errorf("%s: %v", mode, err)
		}
	}
}
