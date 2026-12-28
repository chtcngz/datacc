package natsstudio

import (
	"context"
	"net"
	"strconv"
	"strings"
	"sync"

	"datacc/internal/sshtunnel"
)

// Login is one way to sign in; the zero value is none.
type Login struct {
	User     string `json:"user"`
	Password string `json:"password"`
	Token    string `json:"token"`
	Creds    string `json:"creds"`
}

func (p Profile) login() Login { return Login{p.User, p.Password, p.Token, p.Creds} }

func (p Profile) with(l Login) Profile {
	p.User, p.Password, p.Token, p.Creds = l.User, l.Password, l.Token, l.Creds
	return p
}

// kind is what the form calls the way to sign in.
func (l Login) kind() string {
	switch {
	case l.Creds != "":
		return "creds"
	case l.Token != "":
		return "token"
	case l.User != "":
		return "user"
	}
	return ""
}

// Info is what the page may know of the connection: no secret.
type Info struct {
	// Connected: there is a server to show. The connection itself is made once its screen asks for it.
	Connected     bool   `json:"connected"`
	AutoConnected bool   `json:"autoConnected"`
	Host          string `json:"host"`
	Port          int    `json:"port"`
	Domain        string `json:"domain"`
	TLS           bool   `json:"tls"`
	First         bool   `json:"first"`
	CustomCA      bool   `json:"customCa"`
	ClientCert    bool   `json:"clientCert"`
	Login         string `json:"login"` // user, token, creds or ""
	User          string `json:"user"`
	Write         bool   `json:"write"`
	sshtunnel.Info
}

// Params is a filled-in form.
type Params struct {
	Profile
	// Keep takes what is empty from the connection before, for the same server and the same user.
	Keep bool `json:"keepSecrets"`
	// Kind is the way to sign in that was chosen: user, token, creds or "".
	Kind string `json:"login"`
	// NoClientCert: none is wanted, also not the one before.
	NoClientCert bool `json:"noClientCert"`
}

// Service is the one connection of this datacc, with the profile to make it again.
type Service struct {
	manager Manager
	ctx     context.Context
	auto    Profile // from the environment; no host: none
	logins  []Login // to try with it, in this order

	dialing sync.Mutex // one connection is made at a time
	mu      sync.Mutex
	last    Profile
	tries   []Login // for last; just one once a login worked
	open    bool
	conn    Connection
}

// NewService does not connect yet. logins are tried in turn where the server refuses one; with none, the
// login in p is the only one.
func NewService(ctx context.Context, p Profile, logins []Login) *Service {
	s := &Service{ctx: ctx, auto: p, logins: logins}
	if len(logins) == 0 {
		s.logins = []Login{p.login()}
	}
	s.last, s.tries, s.open = s.auto, s.logins, p.Host != ""
	return s
}

func (s *Service) Info() Info {
	s.mu.Lock()
	defer s.mu.Unlock()
	p := s.last
	l := p.login()
	if len(s.tries) > 0 {
		l = s.tries[0]
	}
	return Info{
		Connected: s.open, AutoConnected: s.open && s.auto.Host != "" && address(p) == address(s.auto),
		Host: p.Host, Port: p.Port, Domain: p.Domain, TLS: p.TLS, First: p.First, CustomCA: p.CA != "", ClientCert: p.Cert != "",
		Login: l.kind(), User: l.User, Write: p.Write, Info: p.SSHInfo(),
	}
}

// address names the server; behind an SSH server the same one is another.
func address(p Profile) string {
	return p.SSHPlace() + " " + net.JoinHostPort(strings.ToLower(p.Host), strconv.Itoa(p.Port))
}

// Connect opens a connection to what the form says, and remembers it if that worked.
func (s *Service) Connect(params Params) (Info, error) {
	s.dialing.Lock()
	defer s.dialing.Unlock()
	p := params.Profile
	p.Host = strings.TrimSpace(p.Host)
	s.mu.Lock()
	tries := []Login{p.login()}
	if old := s.last; params.Keep && address(old) == address(p) {
		if p.TLS && old.TLS {
			if p.CA == "" {
				p.CA, p.Pinned = old.CA, old.Pinned
			}
			if p.Cert == "" && p.Key == "" {
				p.Cert, p.Key = old.Cert, old.Key
			}
		}
		tries = keptLogin(tries[0], params.Kind, s.tries)
	}
	s.mu.Unlock()
	if params.NoClientCert {
		p.Cert, p.Key = "", ""
	}
	if params.Kind != "" && tries[0].kind() != params.Kind {
		return Info{}, invalid // a login was chosen and left empty
	}
	if err := s.dial(p, tries); err != nil {
		return Info{}, err
	}
	return s.Info(), nil
}

// keptLogin is the login typed, or the one before where its secret was left empty. kind is what was chosen.
func keptLogin(typed Login, kind string, before []Login) []Login {
	if typed.Password != "" || typed.Token != "" || typed.Creds != "" || kind == "" {
		return []Login{typed}
	}
	var same []Login
	for _, l := range before {
		if l.kind() == kind && l.User == typed.User {
			same = append(same, l)
		}
	}
	if len(same) == 0 {
		return []Login{typed}
	}
	return same
}

// dial goes on to the next login only where the server refused one. The caller holds s.dialing.
func (s *Service) dial(p Profile, tries []Login) error {
	for i, l := range tries {
		p = p.with(l)
		conn, err := s.manager.Open(s.ctx, p)
		if err != nil {
			if err.Error() == "auth" && i < len(tries)-1 {
				continue
			}
			return err
		}
		s.mu.Lock()
		s.last, s.tries, s.open, s.conn = p, []Login{l}, true, conn
		s.mu.Unlock()
		return nil
	}
	return invalid
}

// Open returns the connection, made again where it is not there or write asks for another permission.
func (s *Service) Open(write *bool) (Connection, error) {
	s.dialing.Lock()
	defer s.dialing.Unlock()
	s.mu.Lock()
	p, tries, open, conn := s.last, s.tries, s.open, s.conn
	s.mu.Unlock()
	if !open {
		return Connection{}, closed
	}
	if write != nil {
		p.Write = *write
	}
	// conn.Write is false as well where the account could not be verified, which trying again does not change.
	if s.manager.alive(conn.ID) && p.Write == s.last.Write {
		return conn, nil
	}
	if err := s.dial(p, tries); err != nil {
		return Connection{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.conn, nil
}

// Disconnect forgets a login that was typed. The one from the environment can be connected to again.
func (s *Service) Disconnect() Info {
	s.dialing.Lock()
	s.manager.Close("")
	s.mu.Lock()
	s.last, s.tries, s.open, s.conn = s.auto, s.logins, false, Connection{}
	s.mu.Unlock()
	s.dialing.Unlock()
	return s.Info()
}

// Session has the operations of the open connection.
func (s *Service) Session() *Manager { return &s.manager }

func (s *Service) Close() { s.manager.Close("") }

func (m *Manager) alive(id string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return id != "" && m.current != nil && m.current.ID == id && m.current.nc.IsConnected()
}
