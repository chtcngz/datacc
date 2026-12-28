package sshtunnel

import (
	"bufio"
	"context"
	"encoding/pem"
	"errors"
	"io"
	"net"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"

	"datacc/internal/sshtunnel/sshtest"
)

// echo answers each line with the same line, and closes after "bye".
func echo(t *testing.T) string {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { l.Close() })
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				return
			}
			go func() {
				defer c.Close()
				for r := bufio.NewReader(c); ; {
					line, err := r.ReadString('\n')
					if err != nil {
						return
					}
					_, _ = io.WriteString(c, line)
					if line == "bye\n" {
						return
					}
				}
			}()
		}
	}()
	return l.Addr().String()
}

func configFor(s *sshtest.Server) Config {
	return Config{SSHHost: s.Host, SSHPort: s.Port, SSHUser: "ada", SSHPassword: s.Password, SSHHostKey: s.HostKey()}
}

func say(t *testing.T, c net.Conn, line string) {
	t.Helper()
	if _, err := io.WriteString(c, line+"\n"); err != nil {
		t.Fatal(err)
	}
	got := make([]byte, len(line)+1)
	if _, err := io.ReadFull(c, got); err != nil || string(got) != line+"\n" {
		t.Fatalf("got %q, %v", got, err)
	}
}

func TestForwards(t *testing.T) {
	s := sshtest.Start(t, &sshtest.Server{Password: "pw", Names: map[string]string{"db.internal:5432": echo(t)}})
	ls, c := newLinks(), configFor(s)
	if err := ls.prepare(t.Context(), &c); err != nil {
		t.Fatal(err)
	}
	first, err := ls.dial(t.Context(), c, "db.internal:5432") // a name only the SSH server knows
	if err != nil {
		t.Fatal(err)
	}
	second, err := ls.dial(t.Context(), c, "db.internal:5432")
	if err != nil {
		t.Fatal(err)
	}
	defer second.Close()
	say(t, first, "one")
	say(t, second, "two")
	say(t, first, strings.Repeat("long ", 200_000))
	if n := s.Logins(); n != 1 {
		t.Errorf("%d SSH connections for two of ours", n)
	}
	if a := first.RemoteAddr(); a.Network() != "tcp" || a.String() != "db.internal:5432" {
		t.Errorf("remote address %s %s", a.Network(), a)
	}

	// The drivers end what takes too long by a deadline, and go on with the connection after others.
	_ = first.SetReadDeadline(time.Now().Add(20 * time.Millisecond))
	if _, err := first.Read(make([]byte, 1)); !errors.Is(err, os.ErrDeadlineExceeded) {
		t.Errorf("past the deadline: %v", err)
	}
	_ = first.SetReadDeadline(time.Time{})
	say(t, first, "bye")
	if _, err := first.Read(make([]byte, 1)); err != io.EOF {
		t.Errorf("closed by the server: %v", err)
	}
	first.Close()
}

func TestLogins(t *testing.T) {
	private, signer := sshtest.NewKey(t)
	text := func(b *pem.Block, err error) string {
		if err != nil {
			t.Fatal(err)
		}
		return string(pem.EncodeToMemory(b))
	}
	open := text(ssh.MarshalPrivateKey(private, ""))
	locked := text(ssh.MarshalPrivateKeyWithPassphrase(private, "", []byte("phrase")))
	password := sshtest.Start(t, &sshtest.Server{Password: "pw"})
	asking := sshtest.Start(t, &sshtest.Server{Password: "pw", Asks: true})
	offering := sshtest.Start(t, &sshtest.Server{Password: "pw", OffersQuestions: true})
	keyed := sshtest.Start(t, &sshtest.Server{Key: signer.PublicKey()})
	for name, c := range map[string]struct {
		server *sshtest.Server
		login  Config
		err    string
	}{
		"password":         {password, Config{SSHPassword: "pw"}, ""},
		"asked for it":     {asking, Config{SSHPassword: "pw"}, ""},
		"wrong password":   {password, Config{SSHPassword: "no"}, "refused the user ada with this password"},
		"nothing asked":    {offering, Config{SSHPassword: "no"}, "refused the user ada with this password"},
		"no password":      {password, Config{}, "password is required"},
		"key":              {keyed, Config{SSHKey: open}, ""},
		"protected key":    {keyed, Config{SSHKey: locked, SSHPassphrase: "phrase"}, ""},
		"no passphrase":    {keyed, Config{SSHKey: locked}, "enter its passphrase"},
		"wrong passphrase": {keyed, Config{SSHKey: locked, SSHPassphrase: "no"}, "does not open"},
		"key refused":      {password, Config{SSHKey: open}, "refused the user ada with this private key"},
		"no key":           {keyed, Config{SSHAuth: "key"}, "private key is required"},
		"PuTTY's key":      {keyed, Config{SSHKey: "PuTTY-User-Key-File-3: ssh-ed25519\n"}, "PuTTYgen"},
		"the public key":   {keyed, Config{SSHKey: string(ssh.MarshalAuthorizedKey(signer.PublicKey()))}, "public key"},
		"something else":   {keyed, Config{SSHKey: "hello"}, "cannot be read"},
	} {
		l := c.login
		l.SSHHost, l.SSHPort, l.SSHUser, l.SSHHostKey = c.server.Host, c.server.Port, "ada", c.server.HostKey()
		err := newLinks().prepare(t.Context(), &l)
		if (err == nil) != (c.err == "") || err != nil && !strings.Contains(err.Error(), c.err) {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestHostKey(t *testing.T) {
	s := sshtest.Start(t, &sshtest.Server{Password: "pw"})
	ls := newLinks()
	var saved map[string]string
	ls.keepHostKeys(nil, func(all map[string]string) { saved = all })
	try := func(accepted string) *HostKeyError {
		t.Helper()
		c := configFor(s)
		c.SSHHostKey = accepted
		err := ls.prepare(t.Context(), &c)
		var ask *HostKeyError
		if err != nil && !errors.As(err, &ask) {
			t.Fatal(err)
		}
		if err == nil { // so that the next one signs in anew
			s.Drop()
			waitFor(t, func() bool { ls.mu.Lock(); defer ls.mu.Unlock(); return len(ls.open) == 0 })
		}
		return ask
	}
	first := s.HostKey()
	if ask := try(""); ask == nil || ask.Key != first || ask.Before != "" {
		t.Fatalf("an unknown server: %+v", ask)
	}
	if s.Logins() != 0 {
		t.Fatal("signed in to an unknown server")
	}
	if ask := try(first); ask != nil {
		t.Fatalf("accepted: %+v", ask)
	}
	if ask := try(""); ask != nil {
		t.Fatalf("known now: %+v", ask)
	}
	s.NewHostKey()
	if ask := try(""); ask == nil || ask.Before != first || ask.Key != s.HostKey() {
		t.Fatalf("another key: %+v", ask)
	}
	if ask := try(first); ask == nil {
		t.Fatal("the earlier key was accepted for another one")
	}

	// The next run knows what was accepted.
	ls = newLinks()
	ls.keepHostKeys(saved, nil)
	if ask := try(""); ask == nil || ask.Before != first {
		t.Fatalf("after a restart: %+v", ask)
	}
}

func waitFor(t *testing.T, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(5 * time.Second); !ok(); time.Sleep(5 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("not in 5 s")
		}
	}
}

func TestFailures(t *testing.T) {
	s := sshtest.Start(t, &sshtest.Server{Password: "pw"})
	ls, c := newLinks(), configFor(s)
	if err := ls.prepare(t.Context(), &c); err != nil {
		t.Fatal(err)
	}
	closed, _ := net.Listen("tcp", "127.0.0.1:0")
	closed.Close()
	var far *DialError
	if _, err := ls.dial(t.Context(), c, closed.Addr().String()); !errors.As(err, &far) || !strings.Contains(err.Error(), "refused") {
		t.Errorf("nothing listens: %v", err)
	}
	strict := sshtest.Start(t, &sshtest.Server{Password: "pw", NoForwarding: true})
	c = configFor(strict)
	if err := ls.prepare(t.Context(), &c); err != nil {
		t.Fatal(err)
	}
	if _, err := ls.dial(t.Context(), c, "db:5432"); err == nil || !strings.Contains(err.Error(), "AllowTcpForwarding") {
		t.Errorf("forwarding is off: %v", err)
	}
	for _, bad := range []Config{{SSHHost: "ada@host", SSHUser: "ada"}, {SSHHost: "host"}, {SSHHost: "host", SSHUser: "ada", SSHPort: 70000}} {
		if err := ls.prepare(t.Context(), &bad); err == nil {
			t.Errorf("accepted %+v", bad)
		}
	}
	none := Config{SSHUser: "left over", SSHPassword: "pw"}
	if err := ls.prepare(t.Context(), &none); err != nil || none != (Config{}) {
		t.Errorf("without a host there is no tunnel: %+v, %v", none, err)
	}
}

func TestOpensAgain(t *testing.T) {
	addr := echo(t)
	s := sshtest.Start(t, &sshtest.Server{Password: "pw"})
	ls, c := newLinks(), configFor(s)
	if err := ls.prepare(t.Context(), &c); err != nil {
		t.Fatal(err)
	}
	s.Drop()
	conn, err := ls.dial(t.Context(), c, addr)
	if err != nil {
		t.Fatalf("after a lost connection: %v", err)
	}
	say(t, conn, "again")

	// It ends a while after the last one that uses it, and not before.
	ls.mu.Lock()
	ls.idleTime = 30 * time.Millisecond
	ls.mu.Unlock()
	open := func() bool { ls.mu.Lock(); defer ls.mu.Unlock(); return len(ls.open) == 1 }
	time.Sleep(100 * time.Millisecond)
	if !open() {
		t.Fatal("ended while it is used")
	}
	conn.Close()
	waitFor(t, func() bool { return !open() })
	if conn, err = ls.dial(t.Context(), c, addr); err != nil {
		t.Fatal(err)
	}
	say(t, conn, "and again")
	conn.Close()
}

// silent is a connection that ended while a channel was asked for: the ssh package leaves that without an answer.
type silent struct {
	ssh.Conn
	stop chan struct{}
}

func (s silent) OpenChannel(string, []byte) (ssh.Channel, <-chan *ssh.Request, error) {
	<-s.stop
	return nil, nil, io.EOF
}
func (silent) Wait() error  { return io.EOF }
func (silent) Close() error { return nil }

func TestEndsWhileDialing(t *testing.T) {
	addr := echo(t)
	s := sshtest.Start(t, &sshtest.Server{Password: "pw"})
	ls, c := newLinks(), configFor(s)
	if err := ls.prepare(t.Context(), &c); err != nil {
		t.Fatal(err)
	}
	stop := make(chan struct{})
	t.Cleanup(func() { close(stop) })
	channels, requests := make(chan ssh.NewChannel), make(chan *ssh.Request)
	close(channels)
	close(requests)
	gone := &link{ready: make(chan struct{}), ended: make(chan struct{}), client: ssh.NewClient(silent{stop: stop}, channels, requests)}
	close(gone.ready)
	ls.mu.Lock()
	ls.open[c] = gone
	ls.mu.Unlock()
	time.AfterFunc(50*time.Millisecond, func() { close(gone.ended) })
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	conn, err := ls.dial(ctx, c, addr)
	if err != nil {
		t.Fatal(err)
	}
	say(t, conn, "on a new connection")
	conn.Close()
}

// Requests at the same moment sign in once, and one that is given up does not take the others with it.
func TestTogether(t *testing.T) {
	addr := echo(t)
	s := sshtest.Start(t, &sshtest.Server{Password: "pw"})
	ls, c := newLinks(), configFor(s)
	ls.hostKeys[c.SSHPlace()] = s.HostKey()
	c.SSHAuth = authPassword
	gone, cancel := context.WithCancel(t.Context())
	cancel()
	var all sync.WaitGroup
	for i := range 20 {
		all.Go(func() {
			ctx := t.Context()
			if i%5 == 0 {
				ctx = gone
			}
			conn, err := ls.dial(ctx, c, addr)
			if err != nil {
				if ctx != gone {
					t.Error(err)
				}
				return
			}
			_, _ = io.WriteString(conn, "x\n")
			if line, err := bufio.NewReader(conn).ReadString('\n'); line != "x\n" {
				t.Errorf("%q, %v", line, err)
			}
			conn.Close()
		})
	}
	all.Wait()
	if n := s.Logins(); n != 1 {
		t.Errorf("signed in %d times", n)
	}
}

func TestCurrentSecrets(t *testing.T) {
	s := sshtest.Start(t, &sshtest.Server{Password: "pw"})
	ls, c := newLinks(), configFor(s)
	if err := ls.prepare(t.Context(), &c); err != nil {
		t.Fatal(err)
	}
	again := Config{SSHHost: s.Host, SSHPort: s.Port, SSHUser: "ada", UseCurrentSSH: true}
	if err := ls.prepare(t.Context(), &again); err != nil || again != c {
		t.Errorf("the same server and user: %v", err)
	}
	// Never for somebody else, or another server.
	other := sshtest.Start(t, &sshtest.Server{Password: "pw"})
	for _, d := range []Config{
		{SSHHost: s.Host, SSHPort: s.Port, SSHUser: "bob", UseCurrentSSH: true},
		{SSHHost: other.Host, SSHPort: other.Port, SSHUser: "ada", SSHHostKey: other.HostKey(), UseCurrentSSH: true},
	} {
		if err := ls.prepare(t.Context(), &d); err == nil || !strings.Contains(err.Error(), "password is required") {
			t.Errorf("%s: %v", d.secretsFor(), err)
		}
	}
	if other.Logins() != 0 {
		t.Error("the password went to another server")
	}
}

// A server with several keys is always asked for the one that is known.
func TestKnownKindFirst(t *testing.T) {
	ls := newLinks()
	ls.hostKeys["old:22"] = "ssh-rsa SHA256:x"
	for place, want := range map[string]string{"new:22": ssh.KeyAlgoED25519, "old:22": ssh.KeyAlgoRSASHA256} {
		if got := ls.algorithms(place); got[0] != want || len(got) < 5 {
			t.Errorf("%s: %v", place, got)
		}
	}
}
