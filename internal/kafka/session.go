// Package kafka reads and changes a Kafka for datacc's Kafka screen. It came from Rıhtım Kafka. Reading
// never joins a consumer group, commits an offset or creates a topic.
package kafka

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/twmb/franz-go/pkg/kadm"
	"github.com/twmb/franz-go/pkg/kgo"
	"github.com/twmb/franz-go/pkg/sasl/plain"
	"github.com/twmb/franz-go/pkg/sasl/scram"

	"datacc/internal/sshtunnel"
)

// Params is how to connect. They stay in memory.
type Params struct {
	Brokers string `json:"brokers"` // host:port, separated by commas
	TLS     bool   `json:"tls"`
	// PEM text. Without a CA the system's are trusted.
	CA        string `json:"ca,omitempty"`
	Cert      string `json:"cert,omitempty"`
	Key       string `json:"key,omitempty"`
	Mechanism string `json:"mechanism,omitempty"` // PLAIN, SCRAM-SHA-256, SCRAM-SHA-512; "": no login
	Username  string `json:"username,omitempty"`
	Password  string `json:"password,omitempty"`

	Registry         string `json:"registry,omitempty"` // Schema Registry
	RegistryUser     string `json:"registryUser,omitempty"`
	RegistryPassword string `json:"registryPassword,omitempty"`
	RegistryCA       string `json:"registryCa,omitempty"`

	// Manage allows changes. Without it Kafka is only read.
	Manage bool `json:"manage"`
	// KeepSecrets takes passwords and certificates left empty from the connection before, if it was to the
	// same brokers (and registry) with the same user.
	KeepSecrets bool `json:"keepSecrets,omitempty"`
	// NoClientCert: the client certificate from before is not wanted any more.
	NoClientCert bool `json:"noClientCert,omitempty"`
	// Own is "port=host:port", see brokerDialer. Only the environment sets it.
	Own string `json:"-"`

	sshtunnel.Config // to reach the brokers and the registry through; prepared by the caller
}

// Info is what the screen may know of the connection: no password, no key.
type Info struct {
	Connected     bool   `json:"connected"`
	AutoConnected bool   `json:"autoConnected"`
	Brokers       string `json:"brokers"`
	TLS           bool   `json:"tls"`
	CustomCA      bool   `json:"customCa"`
	ClientCert    bool   `json:"clientCert"`
	Mechanism     string `json:"mechanism"`
	Username      string `json:"username"`
	Registry      string `json:"registry"`
	RegistryUser  string `json:"registryUser"`
	Manage        bool   `json:"manage"`
	sshtunnel.Info
}

func (p Params) options() ([]kgo.Opt, error) {
	seeds, err := brokerList(p.Brokers)
	if err != nil {
		return nil, err
	}
	opts := []kgo.Opt{kgo.SeedBrokers(seeds...), kgo.ClientID("datacc"), kgo.RequestRetries(2)}
	var conf *tls.Config
	if p.TLS || p.CA != "" {
		conf = &tls.Config{MinVersion: tls.VersionTLS12}
		if p.CA != "" {
			conf.RootCAs = x509.NewCertPool()
			if !conf.RootCAs.AppendCertsFromPEM([]byte(p.CA)) {
				return nil, errors.New("invalid broker CA PEM")
			}
		}
		if p.Cert != "" || p.Key != "" {
			cert, err := tls.X509KeyPair([]byte(p.Cert), []byte(p.Key))
			if err != nil {
				return nil, errors.New("invalid client certificate or key")
			}
			conf.Certificates = []tls.Certificate{cert}
		}
	} else if p.Cert != "" || p.Key != "" {
		return nil, errors.New("a client certificate needs TLS")
	}
	opts = append(opts, kgo.Dialer(brokerDialer(p.Own, seeds, conf, p.Dial)))
	a := scram.Auth{User: p.Username, Pass: p.Password}
	switch p.Mechanism {
	case "":
		if p.Username != "" {
			return nil, errors.New("choose the login's SASL mechanism")
		}
	case "PLAIN":
		opts = append(opts, kgo.SASL(plain.Auth{User: a.User, Pass: a.Pass}.AsMechanism()))
	case "SCRAM-SHA-256":
		opts = append(opts, kgo.SASL(a.AsSha256Mechanism()))
	case "SCRAM-SHA-512":
		opts = append(opts, kgo.SASL(a.AsSha512Mechanism()))
	default:
		return nil, errors.New("unsupported SASL mechanism")
	}
	return opts, p.checkRegistry()
}

func brokerList(text string) ([]string, error) {
	var out []string
	for _, address := range strings.Split(text, ",") {
		if address = strings.TrimSpace(address); address == "" {
			continue
		}
		host, port, err := net.SplitHostPort(address)
		n, e := strconv.ParseUint(port, 10, 16)
		if err != nil || e != nil || n == 0 || host == "" || strings.ContainsAny(host, "/@?# \\") {
			return nil, fmt.Errorf("%q is no broker address: write host:port, without a scheme or a login", address)
		}
		out = append(out, address)
	}
	if len(out) == 0 {
		return nil, errors.New("a broker address (host:port) is required")
	}
	return out, nil
}

func (p Params) checkRegistry() error {
	if p.Registry == "" {
		if p.RegistryUser != "" || p.RegistryCA != "" {
			return errors.New("enter the Schema Registry URL to use its login and certificate")
		}
		return nil
	}
	u, err := url.Parse(p.Registry)
	if err != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || u.Scheme != "http" && u.Scheme != "https" {
		return errors.New("the Schema Registry needs an http or https address without a login")
	}
	if p.RegistryCA != "" && u.Scheme != "https" {
		return errors.New("a CA certificate needs an https Schema Registry URL")
	}
	_, err = registryClient(p.RegistryCA, p.Config)
	return err
}

func (p Params) keepSecrets(old Params) Params {
	keep := func(v *string, before string) {
		if *v == "" {
			*v = before
		}
	}
	if p.SSHPlace() != old.SSHPlace() {
		return p // the same addresses are other servers there
	}
	if p.Brokers == old.Brokers {
		if p.Mechanism != "" && p.Username == old.Username {
			keep(&p.Password, old.Password)
		}
		if p.TLS {
			keep(&p.CA, old.CA)
			if p.Cert == "" && p.Key == "" && !p.NoClientCert {
				p.Cert, p.Key = old.Cert, old.Key
			}
		}
		p.Own = old.Own
	}
	if p.Registry != "" && p.Registry == old.Registry {
		if p.RegistryUser != "" && p.RegistryUser == old.RegistryUser {
			keep(&p.RegistryPassword, old.RegistryPassword)
		}
		keep(&p.RegistryCA, old.RegistryCA)
	}
	return p
}

// session is one connection. A new one replaces it as a whole.
type session struct {
	params  Params
	opts    []kgo.Opt
	client  *kgo.Client
	admin   *kadm.Client
	slots   chan struct{}
	writing sync.Mutex
	auto    bool
}

func newSession(p Params) (*session, error) {
	p.Registry = strings.TrimRight(strings.TrimSpace(p.Registry), "/")
	opts, err := p.options()
	if err != nil {
		return nil, err
	}
	client, err := kgo.NewClient(opts...)
	if err != nil {
		return nil, err
	}
	return &session{params: p, opts: opts, client: client, admin: kadm.NewClient(client), slots: make(chan struct{}, 2)}, nil
}

func (s *session) registry() registry {
	return registry{s.params.Registry, s.params.RegistryUser, s.params.RegistryPassword, s.params.RegistryCA, s.params.Config}
}

// withSeeds adds the brokers the cluster names now, so that a new connection
// still works when the broker the session was opened on is down.
func (s *session) withSeeds(known kadm.BrokerDetails) []kgo.Opt {
	seeds, _ := brokerList(s.params.Brokers)
	for _, b := range known {
		if at := net.JoinHostPort(b.Host, strconv.Itoa(int(b.Port))); !slices.Contains(seeds, at) {
			seeds = append(seeds, at)
		}
	}
	return append(s.opts[:len(s.opts):len(s.opts)], kgo.SeedBrokers(seeds...))
}

// Manager holds the connection the screen uses.
type Manager struct {
	mu      sync.Mutex
	current *session
}

// NewManager connects as p says; without brokers in it, once the user does.
func NewManager(p Params) (*Manager, error) {
	m := &Manager{}
	if strings.TrimSpace(p.Brokers) == "" {
		return m, nil
	}
	s, err := newSession(p) // the brokers are dialed on first use
	if err != nil {
		return m, err
	}
	s.auto = true
	m.current = s
	return m, nil
}

func (m *Manager) session() *session {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.current
}

// Info describes the connection.
func (m *Manager) Info() Info {
	s := m.session()
	if s == nil {
		return Info{}
	}
	p := s.params
	return Info{
		Connected: true, AutoConnected: s.auto, Brokers: p.Brokers, TLS: p.TLS || p.CA != "", CustomCA: p.CA != "", ClientCert: p.Cert != "",
		Mechanism: p.Mechanism, Username: p.Username, Registry: p.Registry, RegistryUser: p.RegistryUser, Manage: p.Manage, Info: p.SSHInfo(),
	}
}

const connectTimeout = 15 * time.Second

// Connect replaces the connection, once the new one has answered.
func (m *Manager) Connect(ctx context.Context, p Params) (Info, error) {
	if old := m.session(); old != nil && p.KeepSecrets {
		p = p.keepSecrets(old.params)
	}
	s, err := newSession(p)
	if err != nil {
		return Info{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, connectTimeout)
	defer cancel()
	if _, err := s.admin.BrokerMetadata(ctx); err != nil {
		s.client.Close()
		return Info{}, explain(err)
	}
	m.replace(s)
	return m.Info(), nil
}

func explain(err error) error {
	text := err.Error()
	switch low := strings.ToLower(text); {
	case strings.Contains(text, "UNSUPPORTED_SASL_MECHANISM"):
		return fmt.Errorf("Kafka does not take this SASL mechanism: %w", err)
	case strings.Contains(low, "authenticat"):
		return fmt.Errorf("Kafka refused the login: %w", err)
	case errors.Is(err, context.DeadlineExceeded):
		return fmt.Errorf("no broker answered in time. Check the address, and whether the broker asks for TLS or a login: %w", err)
	}
	return err
}

func (m *Manager) replace(s *session) {
	m.mu.Lock()
	old := m.current
	m.current = s
	m.mu.Unlock()
	if old != nil {
		old.client.Close()
	}
}

// Close ends the connection.
func (m *Manager) Close() { m.replace(nil) }

var reads = map[string]bool{"/cluster": true, "/topics": true, "/groups": true, "/records": true, "/counts": true, "/listeners": true, "/lag": true, "/stats": true, "/members": true, "/health": true}

// Serve answers the screen's request for path, such as /cluster. Errors are plain text.
func (m *Manager) Serve(w http.ResponseWriter, r *http.Request, path string) {
	w.Header().Set("Cache-Control", "no-store")
	write := path == "/manage"
	switch {
	case !write && !reads[path]:
		http.NotFound(w, r)
		return
	case write && r.Method != http.MethodPost, !write && r.Method != http.MethodGet:
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	s := m.session()
	if s == nil {
		http.Error(w, "Not connected to a Kafka", http.StatusConflict)
		return
	}
	if write {
		s.manage(w, r)
		return
	}
	select {
	case s.slots <- struct{}{}:
		defer func() { <-s.slots }()
	default:
		http.Error(w, "Busy. Retry shortly.", http.StatusTooManyRequests)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
	defer cancel()
	data, err := s.query(ctx, path, r.URL.Query())
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadGateway)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(data)
}
