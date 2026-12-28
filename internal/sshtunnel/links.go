package sshtunnel

import (
	"context"
	"errors"
	"fmt"
	"io"
	"maps"
	"net"
	"slices"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"
)

const (
	openTimeout = 10 * time.Second
	// idleTime is how long an SSH connection stays without a user.
	idleTime = time.Minute
	// A connection that does not answer is given up: a router or a sleeping computer may have dropped it.
	aliveEvery   = 30 * time.Second
	aliveTimeout = 10 * time.Second
)

// link is one SSH connection.
type link struct {
	ready  chan struct{} // closed once client or err is set
	client *ssh.Client
	err    error
	ended  chan struct{} // closed when the connection is over

	users int // guarded by links.mu, like idle
	idle  *time.Timer
}

// links are the open SSH connections, the host keys that were accepted and the secrets that worked.
type links struct {
	mu       sync.Mutex
	open     map[Config]*link
	hostKeys map[string]string // by host:port
	secrets  map[string]Config // by Config.secretsFor
	save     func(map[string]string)
	idleTime time.Duration
}

func newLinks() *links {
	return &links{open: map[Config]*link{}, hostKeys: map[string]string{}, secrets: map[string]Config{}, idleTime: idleTime}
}

var shared = newLinks()

func (ls *links) keepHostKeys(known map[string]string, save func(map[string]string)) {
	ls.mu.Lock()
	defer ls.mu.Unlock()
	maps.Copy(ls.hostKeys, known)
	ls.save = save
}

func (ls *links) prepare(ctx context.Context, c *Config) error {
	full, err := c.normalized()
	if err != nil {
		return err
	}
	if !full.Tunneled() {
		*c = full
		return nil
	}
	if full.UseCurrentSSH {
		ls.mu.Lock()
		before := ls.secrets[full.secretsFor()]
		ls.mu.Unlock()
		if full.SSHPassword == "" {
			full.SSHPassword = before.SSHPassword
		}
		if full.SSHKey == "" { // a passphrase belongs to its key
			full.SSHKey, full.SSHPassphrase = before.SSHKey, before.SSHPassphrase
		}
	}
	accepted := full.SSHHostKey
	full.UseCurrentSSH, full.SSHHostKey = false, ""
	l, err := ls.link(ctx, full, accepted)
	if err != nil {
		return err
	}
	ls.release(full, l)
	*c = full
	return nil
}

// link returns the open connection of c, or opens it. The caller releases it.
func (ls *links) link(ctx context.Context, c Config, accepted string) (*link, error) {
	ls.mu.Lock()
	l := ls.open[c]
	if l == nil {
		l = &link{ready: make(chan struct{}), ended: make(chan struct{})}
		ls.open[c] = l
		go ls.connect(c, l, accepted)
	}
	l.users++
	if l.idle != nil {
		l.idle.Stop()
		l.idle = nil
	}
	ls.mu.Unlock()

	select {
	case <-l.ready:
	case <-ctx.Done():
		ls.release(c, l)
		return nil, fmt.Errorf("the SSH server %s did not answer in time: %w", c.SSHPlace(), ctx.Err())
	}
	if l.err != nil {
		return nil, l.err
	}
	return l, nil
}

func (ls *links) release(c Config, l *link) {
	ls.mu.Lock()
	defer ls.mu.Unlock()
	if l.users--; l.users > 0 || ls.open[c] != l {
		return
	}
	l.idle = time.AfterFunc(ls.idleTime, func() {
		ls.mu.Lock()
		unused := l.users == 0 && ls.open[c] == l
		if unused {
			delete(ls.open, c)
		}
		ls.mu.Unlock()
		if unused {
			<-l.ready
			if l.client != nil {
				_ = l.client.Close()
			}
		}
	})
}

// forget takes a connection that has ended off the list, so that the next one to dial opens another.
func (ls *links) forget(c Config, l *link) {
	ls.mu.Lock()
	defer ls.mu.Unlock()
	if ls.open[c] == l {
		delete(ls.open, c)
	}
}

func (ls *links) connect(c Config, l *link, accepted string) {
	l.client, l.err = ls.handshake(c, accepted)
	if l.err != nil {
		ls.forget(c, l)
		close(l.ready)
		return
	}
	ls.mu.Lock()
	ls.secrets[c.secretsFor()] = c
	ls.mu.Unlock()
	close(l.ready)

	go func() {
		_ = l.client.Wait()
		ls.forget(c, l)
		close(l.ended)
	}()
	tick := time.NewTicker(aliveEvery)
	defer tick.Stop()
	for {
		select {
		case <-l.ended:
			return
		case <-tick.C:
			l.check()
		}
	}
}

// check closes a connection that does not answer any more.
func (l *link) check() {
	answered := time.AfterFunc(aliveTimeout, func() { _ = l.client.Close() })
	_, _, _ = l.client.SendRequest("keepalive@openssh.com", true, nil)
	answered.Stop()
}

func (ls *links) handshake(c Config, accepted string) (*ssh.Client, error) {
	login, err := c.login()
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), openTimeout)
	defer cancel()
	conn, err := (&net.Dialer{}).DialContext(ctx, "tcp", c.SSHPlace())
	if err != nil {
		return nil, fmt.Errorf("the SSH server %s cannot be reached: %w", c.SSHPlace(), err)
	}
	until, _ := ctx.Deadline()
	_ = conn.SetDeadline(until)
	var stranger *HostKeyError
	sc, channels, requests, err := ssh.NewClientConn(conn, c.SSHPlace(), &ssh.ClientConfig{
		User:              c.SSHUser,
		Auth:              login,
		ClientVersion:     "SSH-2.0-datacc",
		HostKeyAlgorithms: ls.algorithms(c.SSHPlace()),
		HostKeyCallback: func(_ string, _ net.Addr, key ssh.PublicKey) error {
			if stranger = ls.checkHostKey(c.SSHPlace(), hostKeyName(key), accepted); stranger != nil {
				return stranger
			}
			return nil
		},
	})
	if err != nil {
		_ = conn.Close()
		switch {
		case stranger != nil:
			return nil, stranger
		case strings.Contains(err.Error(), "unable to authenticate"), strings.Contains(err.Error(), "unexpected message type 51 (expected 60)"):
			// The second is how the library tells that a login by question was refused without one, as sshd does.
			what := "password"
			if c.SSHAuth == authKey {
				what = "private key"
			}
			return nil, fmt.Errorf("the SSH server %s refused the user %s with this %s", c.SSHPlace(), c.SSHUser, what)
		}
		return nil, fmt.Errorf("the SSH connection to %s failed: %w", c.SSHPlace(), err)
	}
	_ = conn.SetDeadline(time.Time{})
	return ssh.NewClient(sc, channels, requests), nil
}

func hostKeyName(key ssh.PublicKey) string { return key.Type() + " " + ssh.FingerprintSHA256(key) }

// checkHostKey remembers a key the user has accepted, and returns an error for one they have not.
func (ls *links) checkHostKey(place, key, accepted string) *HostKeyError {
	ls.mu.Lock()
	defer ls.mu.Unlock()
	before := ls.hostKeys[place]
	if key == before {
		return nil
	}
	if key != accepted {
		return &HostKeyError{Host: place, Key: key, Before: before}
	}
	ls.hostKeys[place] = key
	if ls.save != nil {
		ls.save(maps.Clone(ls.hostKeys))
	}
	return nil
}

// algorithms puts those of the known key first: a server has several keys, and another one of its own would look
// like another server.
func (ls *links) algorithms(place string) []string {
	ls.mu.Lock()
	kind, _, _ := strings.Cut(ls.hostKeys[place], " ")
	ls.mu.Unlock()
	if kind == "" {
		kind = ssh.KeyAlgoED25519 // what ssh itself shows, and administrators hand out
	}
	fits := func(algorithm string) bool {
		return algorithm == kind || kind == ssh.KeyAlgoRSA && (algorithm == ssh.KeyAlgoRSASHA256 || algorithm == ssh.KeyAlgoRSASHA512)
	}
	var first, rest []string
	for _, a := range ssh.SupportedAlgorithms().HostKeys {
		switch {
		case strings.Contains(a, "-cert-"): // the user is asked about the key itself
		case fits(a):
			first = append(first, a)
		default:
			rest = append(rest, a)
		}
	}
	return slices.Concat(first, rest)
}

// dial gives up when the connection ends. What is asked for in the moment it ends, the ssh package never answers.
func (l *link) dial(ctx context.Context, addr string) (net.Conn, error) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	go func() {
		select {
		case <-l.ended:
			cancel()
		case <-ctx.Done():
		}
	}()
	return l.client.DialContext(ctx, "tcp", addr)
}

func (ls *links) dial(ctx context.Context, c Config, addr string) (net.Conn, error) {
	c.UseCurrentSSH, c.SSHHostKey = false, ""
	for again := false; ; again = true {
		l, err := ls.link(ctx, c, "")
		if err != nil {
			return nil, err
		}
		far, err := l.dial(ctx, addr)
		if err == nil {
			return bridge(far, addr, func() { ls.release(c, l) }), nil
		}
		ls.release(c, l)
		var refused *ssh.OpenChannelError
		switch {
		case errors.As(err, &refused):
			return nil, &DialError{Via: c.SSHPlace(), Address: addr, Reason: reason(refused)}
		case ctx.Err() != nil:
			go l.check() // it may be the SSH server that is gone
			return nil, fmt.Errorf("%s did not answer in time through the SSH server %s: %w", addr, c.SSHPlace(), ctx.Err())
		case again:
			return nil, fmt.Errorf("the SSH connection to %s was lost: %w", c.SSHPlace(), err)
		}
		ls.forget(c, l) // it had ended
	}
}

func reason(e *ssh.OpenChannelError) string {
	if e.Reason == ssh.Prohibited {
		return "it does not allow forwarding (AllowTcpForwarding and PermitOpen in its sshd_config)"
	}
	if e.Message == "" {
		return e.Reason.String()
	}
	return e.Message
}

// address is where a bridged connection leads. PostgreSQL's cancel request dials it again.
type address string

func (address) Network() string  { return "tcp" }
func (a address) String() string { return string(a) }

type bridged struct {
	net.Conn
	to address
}

func (b bridged) RemoteAddr() net.Addr { return b.to }

// bridge gives a connection through SSH what it does not have itself: deadlines, by which the drivers end what
// takes too long.
func bridge(far net.Conn, addr string, done func()) net.Conn {
	near, inner := net.Pipe()
	var both sync.WaitGroup
	copyAll := func(to, from net.Conn) {
		_, _ = io.Copy(to, from)
		_ = to.Close()
		_ = from.Close()
	}
	both.Go(func() { copyAll(far, inner) })
	both.Go(func() { copyAll(inner, far) })
	go func() {
		both.Wait()
		done()
	}()
	return bridged{near, address(addr)}
}
