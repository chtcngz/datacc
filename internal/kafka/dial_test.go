package kafka

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"net"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestBrokerDialer(t *testing.T) {
	refused := errors.New("refused")
	for _, c := range []struct{ own, addr, dialed string }{
		{"9092=kafka:19092", "localhost:9092", "kafka:19092"},
		{"9092=kafka:19092", "127.0.0.1:9092", "kafka:19092"},
		{"9092=kafka:19092", "host.docker.internal:9092", "kafka:19092"},
		{"9092=kafka:19092", "localhost:9094", "localhost:9094"}, // another broker: never the opened one
		{"9092=kafka:19092", "other:9092", "other:9092"},
		{"", "localhost:9092", "localhost:9092"},
	} {
		got := ""
		_, err := brokerDialer(c.own, nil, nil, func(_ context.Context, _, addr string) (net.Conn, error) {
			got = addr
			return nil, refused
		})(context.Background(), "tcp", c.addr)
		if got != c.dialed || !errors.Is(err, refused) {
			t.Errorf("%+v: dialed %q, %v", c, got, err)
		}
		// What to change is told where the address is one a container cannot reach.
		if told := strings.Contains(err.Error(), "KAFKA_ADVERTISED_LISTENERS"); told != strings.HasPrefix(c.dialed, "localhost") {
			t.Errorf("%+v: %v", c, err)
		}
	}
}

// Over TLS the certificate is checked for the name the broker gives itself, not the container's.
func TestBrokerDialerTLS(t *testing.T) {
	s := httptest.NewTLSServer(nil)
	defer s.Close()
	pool := x509.NewCertPool()
	pool.AddCert(s.Certificate()) // for example.com and 127.0.0.1
	_, port, _ := net.SplitHostPort(s.Listener.Addr().String())
	dial := func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, s.Listener.Addr().String())
	}
	d := brokerDialer("9093=kafka:19093", nil, &tls.Config{RootCAs: pool}, dial)
	for addr, ok := range map[string]bool{"127.0.0.1:9093": true, "example.com:" + port: true, "kafka:19093": false} {
		c, err := d(context.Background(), "tcp", addr)
		if (err == nil) != ok {
			t.Errorf("%s: %v", addr, err)
		}
		if c != nil {
			c.Close()
		}
	}
}

// An address the user typed is explained as such: the brokers have not named themselves yet.
func TestTypedLocalhost(t *testing.T) {
	refused := errors.New("refused")
	dial := brokerDialer("", []string{"localhost:9092"}, nil, func(context.Context, string, string) (net.Conn, error) { return nil, refused })
	for addr, want := range map[string]string{"localhost:9092": "host.docker.internal:9092", "localhost:9094": "KAFKA_ADVERTISED_LISTENERS"} {
		if _, err := dial(t.Context(), "tcp", addr); !errors.Is(err, refused) || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: %v", addr, err)
		}
	}
}
