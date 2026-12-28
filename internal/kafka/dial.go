package kafka

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"net"
	"slices"
	"strings"
	"time"

	"datacc/internal/sshtunnel"
)

// thisComputer: a host that means the machine the containers run on. In the agent's own
// container localhost is the agent.
func thisComputer(host string) bool {
	switch strings.ToLower(host) {
	case "localhost", "127.0.0.1", "::1", "host.docker.internal":
		return true
	}
	return false
}

const dialTimeout = 4 * time.Second

type dialFunc func(ctx context.Context, network, addr string) (net.Conn, error)

// brokerDialer dials the brokers by the addresses they name; seeds are those the user gave. own is "port=host:port": the port of
// this computer that the opened container names as its own, and where the container listens. Another
// port of localhost is another broker: guessing it would read the wrong one, so it is only explained.
func brokerDialer(own string, seeds []string, conf *tls.Config, dial dialFunc) dialFunc {
	ownPort, container, _ := strings.Cut(own, "=")
	return func(ctx context.Context, network, addr string) (net.Conn, error) {
		ctx, cancel := context.WithTimeout(ctx, dialTimeout) // the TLS handshake included
		defer cancel()
		host, port, err := net.SplitHostPort(addr)
		if err != nil {
			return nil, err
		}
		at := addr
		if thisComputer(host) && port == ownPort {
			at = container
		}
		c, err := dial(ctx, network, at)
		var far *sshtunnel.DialError
		if errors.As(err, &far) {
			return nil, err // localhost is the SSH server there
		}
		if err != nil && thisComputer(host) && at == addr && slices.Contains(seeds, addr) {
			if strings.EqualFold(host, "host.docker.internal") {
				return nil, err
			}
			return nil, fmt.Errorf("nothing answers at %s. Where datacc runs in a container, that is the container itself: for a Kafka on this computer use host.docker.internal:%s (%w)", addr, port, err)
		}
		if err != nil && thisComputer(host) && at == addr {
			return nil, fmt.Errorf("the broker names itself %s, which programs on this computer reach but containers do not: give it a listener for containers too in KAFKA_ADVERTISED_LISTENERS, such as INTERNAL://<container name>:29092 (%w)", addr, err)
		}
		if err != nil || conf == nil {
			return c, err
		}
		// The certificate is to hold the name the broker gives itself, as for any client.
		conf := conf.Clone()
		conf.ServerName = host
		secure := tls.Client(c, conf)
		if err := secure.HandshakeContext(ctx); err != nil {
			c.Close()
			return nil, err
		}
		return secure, nil
	}
}
