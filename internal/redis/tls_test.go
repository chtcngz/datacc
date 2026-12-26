package redis

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"errors"
	"math/big"
	"net"
	"strings"
	"testing"
	"time"
)

type testCert struct {
	cert      *x509.Certificate
	key       *ecdsa.PrivateKey
	pem, kpem string
}

// newCert makes a certificate signed by ca, or a CA if that is nil.
func newCert(t *testing.T, ca *testCert, name string) *testCert {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(time.Now().UnixNano()),
		Subject:      pkix.Name{CommonName: name},
		DNSNames:     []string{name},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth, x509.ExtKeyUsageClientAuth},
	}
	parent, signer := tmpl, key
	if ca == nil {
		tmpl.IsCA, tmpl.BasicConstraintsValid, tmpl.KeyUsage = true, true, x509.KeyUsageCertSign
	} else {
		parent, signer = ca.cert, ca.key
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, parent, &key.PublicKey, signer)
	if err != nil {
		t.Fatal(err)
	}
	cert, _ := x509.ParseCertificate(der)
	kder, _ := x509.MarshalPKCS8PrivateKey(key)
	return &testCert{cert, key,
		string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})),
		string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: kder})),
	}
}

// startTLSRedis starts a server that wants a certificate from clientCA, if that is not nil.
func startTLSRedis(t *testing.T, server, clientCA *testCert) int {
	t.Helper()
	pair, err := tls.X509KeyPair([]byte(server.pem), []byte(server.kpem))
	if err != nil {
		t.Fatal(err)
	}
	cfg := &tls.Config{Certificates: []tls.Certificate{pair}}
	if clientCA != nil {
		cfg.ClientCAs = x509.NewCertPool()
		cfg.ClientCAs.AddCert(clientCA.cert)
		cfg.ClientAuth = tls.RequireAndVerifyClientCert
	}
	plain, _, _ := startMockRedis(t, "secret")
	ln, err := tls.Listen("tcp", "127.0.0.1:0", cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ln.Close() })
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go plain.handleConn(c)
		}
	}()
	return ln.Addr().(*net.TCPAddr).Port
}

func TestTLSCertificates(t *testing.T) {
	ca, otherCA := newCert(t, nil, "ca"), newCert(t, nil, "other")
	server, client, stranger := newCert(t, ca, "redis.internal"), newCert(t, ca, "me"), newCert(t, otherCA, "stranger")
	open, mutual := startTLSRedis(t, server, nil), startTLSRedis(t, server, ca)

	good := ConnectParams{Host: "127.0.0.1", Port: open, TLS: true, TLSServerName: "redis.internal", TLSCA: ca.pem}
	with := func(f func(*ConnectParams)) ConnectParams { p := good; f(&p); return p }
	cases := map[string]struct {
		p    ConnectParams
		want string // in the error
	}{
		"own CA":          {good, ""},
		"system CAs":      {with(func(p *ConnectParams) { p.TLSCA = "" }), "Add the CA certificate"},
		"another CA":      {with(func(p *ConnectParams) { p.TLSCA = otherCA.pem }), "Add the CA certificate"},
		"no server name":  {with(func(p *ConnectParams) { p.TLSServerName = "" }), "as the server name"},
		"wrong name":      {with(func(p *ConnectParams) { p.TLSServerName = "a.example" }), "as the server name"},
		"CA is no PEM":    {with(func(p *ConnectParams) { p.TLSCA = "hello" }), "not a PEM certificate"},
		"client cert":     {with(func(p *ConnectParams) { p.Port, p.TLSCert, p.TLSKey = mutual, client.pem, client.kpem }), ""},
		"none given":      {with(func(p *ConnectParams) { p.Port = mutual }), "asks for a client certificate"},
		"of another CA":   {with(func(p *ConnectParams) { p.Port, p.TLSCert, p.TLSKey = mutual, stranger.pem, stranger.kpem }), "certificate"},
		"key is missing":  {with(func(p *ConnectParams) { p.TLSCert = client.pem }), "needs its private key"},
		"cert is missing": {with(func(p *ConnectParams) { p.TLSKey = client.kpem }), "needs its client certificate"},
		"key of another":  {with(func(p *ConnectParams) { p.TLSCert, p.TLSKey = client.pem, stranger.kpem }), "does not match"},
		"key with a phrase": {with(func(p *ConnectParams) {
			p.TLSCert, p.TLSKey = client.pem, "-----BEGIN ENCRYPTED PRIVATE KEY-----\nAAAA\n-----END ENCRYPTED PRIVATE KEY-----"
		}), "passphrase"},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			m := NewManager(context.Background(), ConnectParams{})
			defer m.Close()
			info, err := m.Connect(context.Background(), c.p)
			if c.want == "" {
				if err != nil || !info.TLSCustomCA || info.TLSClientCert != (c.p.TLSCert != "") {
					t.Fatalf("%+v %v", info, err)
				}
				// The console has a connection of its own.
				if r := run(t, m, at("w", 0), "PING"); r.Formatted != "PONG" {
					t.Fatalf("console: %+v", r)
				}
				return
			}
			if err == nil || !strings.Contains(err.Error(), c.want) {
				t.Fatalf("got %v, want %q", err, c.want)
			}
		})
	}
}

// The browser does not get the password and certificates of the environment, and asks to use them again.
func TestSecretsOfAnEarlierConnection(t *testing.T) {
	ctx := context.Background()
	ca := newCert(t, nil, "ca")
	client := newCert(t, ca, "me")
	port := startTLSRedis(t, newCert(t, ca, "redis.internal"), ca)
	m := NewManager(ctx, ConnectParams{Host: "127.0.0.1", Port: port, Password: "secret", TLS: true, TLSServerName: "redis.internal", TLSCA: ca.pem, TLSCert: client.pem, TLSKey: client.kpem})
	defer m.Close()
	if !m.IsConnected() {
		t.Fatal("not connected")
	}
	if out, _ := json.Marshal(m.SessionInfo()); strings.Contains(string(out), "BEGIN") || strings.Contains(string(out), "secret") {
		t.Fatalf("the session shows secrets: %s", out)
	}

	// Go to another server and back.
	_, _, plain := startMockRedis(t, "other")
	if _, err := m.Connect(ctx, ConnectParams{Host: "127.0.0.1", Port: plain, Password: "other"}); err != nil {
		t.Fatal(err)
	}
	again := ConnectParams{Host: "127.0.0.1", Port: port, UseCurrentPassword: true, TLS: true, TLSServerName: "redis.internal", UseCurrentTLS: true}
	if _, err := m.TestConnection(ctx, again); err != nil {
		t.Errorf("test: %v", err)
	}
	if _, err := m.Connect(ctx, again); err != nil {
		t.Errorf("connect: %v", err)
	}

	// Without asking for them they are not used, and only half of a pair is not filled in.
	if _, err := m.TestConnection(ctx, ConnectParams{Host: "127.0.0.1", Port: port, TLS: true, TLSServerName: "redis.internal"}); err == nil {
		t.Error("the certificates were used without asking")
	}
	again.TLSCert = client.pem
	var bad *BadRequestError
	if _, err := m.TestConnection(ctx, again); !errors.As(err, &bad) {
		t.Errorf("got %v", err)
	}
}

func TestSavedSecretsStayWithTheirServer(t *testing.T) {
	ctx := context.Background()
	m := NewManager(ctx, ConnectParams{Host: "127.0.0.1", Port: 1, Username: "ann", Password: "hunter2", TLSKey: "key"})
	for _, c := range []struct {
		p    ConnectParams
		want string
	}{
		{ConnectParams{Host: "127.0.0.1", Port: 1, Username: "ann", DB: 3}, "hunter2"},
		{ConnectParams{Host: "127.0.0.1", Port: 2, Username: "ann"}, ""},
		{ConnectParams{Host: "other", Port: 1, Username: "ann"}, ""},
		{ConnectParams{Host: "127.0.0.1", Port: 1, Username: "bob"}, ""},
	} {
		c.p.UseCurrentPassword, c.p.UseCurrentTLS = true, true
		got, missing := m.resolveParamsLocked(c.p)
		if got.Password != c.want || (got.TLSKey != "") != (c.want != "") || missing != (c.want == "") {
			t.Errorf("%s:%d %s: password %q, key %q, missing %v", c.p.Host, c.p.Port, c.p.Username, got.Password, got.TLSKey, missing)
		}
	}
	if _, err := m.Connect(ctx, ConnectParams{Host: "127.0.0.1", Port: 2, UseCurrentPassword: true}); err == nil || !strings.Contains(err.Error(), "another server or user") {
		t.Errorf("error = %v", err)
	}
}
