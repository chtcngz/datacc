// Package sshtest is an SSH server for tests: it forwards connections like sshd does, and nothing else.
package sshtest

import (
	"crypto/ed25519"
	"crypto/rand"
	"errors"
	"io"
	"net"
	"strconv"
	"sync"
	"testing"

	"golang.org/x/crypto/ssh"
)

// Server lets the user "ada" in.
type Server struct {
	Host string
	Port int
	// Password signs in, asked for as a question if Asks is set. Key does as well.
	Password string
	Asks     bool
	// OffersQuestions names logins by question too, and refuses them without asking, as sshd without PAM does.
	OffersQuestions bool
	Key             ssh.PublicKey
	// Names are what the server knows of the network behind it: address -> where it really is.
	Names map[string]string
	// NoForwarding refuses to connect anywhere.
	NoForwarding bool

	t        testing.TB
	listener net.Listener
	hostKey  ssh.Signer
	mu       sync.Mutex
	conns    []net.Conn
	logins   int
}

// NewKey returns a new private key.
func NewKey(t testing.TB) (ed25519.PrivateKey, ssh.Signer) {
	t.Helper()
	_, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	signer, err := ssh.NewSignerFromKey(key)
	if err != nil {
		t.Fatal(err)
	}
	return key, signer
}

// Start runs s until the test ends. Set its fields before.
func Start(t testing.TB, s *Server) *Server {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	s.t, s.listener = t, l
	s.Host, s.Port = "127.0.0.1", l.Addr().(*net.TCPAddr).Port
	s.NewHostKey()
	t.Cleanup(func() { l.Close(); s.Drop() })
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				return
			}
			go s.serve(c)
		}
	}()
	return s
}

// NewHostKey makes it look like another server, for the next connections.
func (s *Server) NewHostKey() {
	_, signer := NewKey(s.t)
	s.mu.Lock()
	s.hostKey = signer
	s.mu.Unlock()
}

// HostKey is the name of the host key as datacc shows it.
func (s *Server) HostKey() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.hostKey.PublicKey().Type() + " " + ssh.FingerprintSHA256(s.hostKey.PublicKey())
}

// Logins counts the SSH connections that were let in.
func (s *Server) Logins() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.logins
}

// Drop breaks all connections.
func (s *Server) Drop() {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, c := range s.conns {
		c.Close()
	}
	s.conns = nil
}

func (s *Server) config() *ssh.ServerConfig {
	refused := errors.New("refused")
	conf := &ssh.ServerConfig{}
	switch {
	case s.Key != nil:
		conf.PublicKeyCallback = func(c ssh.ConnMetadata, key ssh.PublicKey) (*ssh.Permissions, error) {
			if c.User() != "ada" || string(key.Marshal()) != string(s.Key.Marshal()) {
				return nil, refused
			}
			return nil, nil
		}
	case s.Asks:
		conf.KeyboardInteractiveCallback = func(c ssh.ConnMetadata, ask ssh.KeyboardInteractiveChallenge) (*ssh.Permissions, error) {
			answers, err := ask("", "", []string{"Password: "}, []bool{false})
			if err != nil || c.User() != "ada" || len(answers) != 1 || answers[0] != s.Password {
				return nil, refused
			}
			return nil, nil
		}
	default:
		conf.PasswordCallback = func(c ssh.ConnMetadata, password []byte) (*ssh.Permissions, error) {
			if c.User() != "ada" || string(password) != s.Password {
				return nil, refused
			}
			return nil, nil
		}
		if s.OffersQuestions {
			conf.KeyboardInteractiveCallback = func(ssh.ConnMetadata, ssh.KeyboardInteractiveChallenge) (*ssh.Permissions, error) {
				return nil, refused
			}
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	conf.AddHostKey(s.hostKey)
	return conf
}

func (s *Server) serve(c net.Conn) {
	defer c.Close()
	s.mu.Lock()
	s.conns = append(s.conns, c)
	s.mu.Unlock()
	_, channels, requests, err := ssh.NewServerConn(c, s.config())
	if err != nil {
		return
	}
	s.mu.Lock()
	s.logins++
	s.mu.Unlock()
	go ssh.DiscardRequests(requests)
	for ch := range channels {
		go s.forward(ch)
	}
}

func (s *Server) forward(ch ssh.NewChannel) {
	var to struct {
		Host       string
		Port       uint32
		OriginHost string
		OriginPort uint32
	}
	if ch.ChannelType() != "direct-tcpip" || ssh.Unmarshal(ch.ExtraData(), &to) != nil {
		_ = ch.Reject(ssh.UnknownChannelType, "")
		return
	}
	if s.NoForwarding {
		_ = ch.Reject(ssh.Prohibited, "open failed")
		return
	}
	addr := net.JoinHostPort(to.Host, strconv.Itoa(int(to.Port)))
	if there, ok := s.Names[addr]; ok {
		addr = there
	}
	conn, err := net.Dial("tcp", addr)
	if err != nil {
		_ = ch.Reject(ssh.ConnectionFailed, "Connection refused")
		return
	}
	defer conn.Close()
	stream, requests, err := ch.Accept()
	if err != nil {
		return
	}
	go ssh.DiscardRequests(requests)
	go func() {
		_, _ = io.Copy(conn, stream)
		_ = conn.Close()
	}()
	_, _ = io.Copy(stream, conn)
	_ = stream.Close()
}
