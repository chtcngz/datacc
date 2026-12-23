package redis

import (
	"bufio"
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"net"
	"strconv"
	"strings"
	"time"
)

const (
	defaultDialTimeout    = 5 * time.Second
	defaultCommandTimeout = 10 * time.Second
)

type conn struct {
	netConn net.Conn
	db      int // the logical database that is selected
	r       *bufio.Reader
}

func dialRedis(ctx context.Context, p ConnectParams) (*conn, error) {
	addr := net.JoinHostPort(p.Host, strconv.Itoa(p.Port))
	dialer := &net.Dialer{Timeout: defaultDialTimeout}

	var nc net.Conn
	var err error
	if p.TLS {
		cfg, cfgErr := tlsConfig(p)
		if cfgErr != nil {
			return nil, cfgErr
		}
		tlsDialer := &tls.Dialer{NetDialer: dialer, Config: cfg}
		if nc, err = tlsDialer.DialContext(ctx, "tcp", addr); err != nil {
			err = explainTLS(err)
		}
	} else {
		nc, err = dialer.DialContext(ctx, "tcp", addr)
	}
	if err != nil {
		return nil, err
	}

	c := &conn{
		netConn: nc,
		r:       bufio.NewReaderSize(nc, 64*1024),
	}

	if p.TLS {
		// With TLS 1.3 a server that wants another client certificate says so only now.
		if _, err := c.do(ctx, "PING"); isTransportError(err) {
			_ = c.close()
			return nil, explainTLS(err)
		}
	}

	if p.Password != "" {
		var authArgs []string
		if p.Username != "" {
			authArgs = []string{"AUTH", p.Username, p.Password}
		} else {
			authArgs = []string{"AUTH", p.Password}
		}
		if _, err := c.do(ctx, authArgs...); err != nil {
			_ = c.close()
			return nil, fmt.Errorf("authentication failed: %w", err)
		}
	}

	if p.DB > 0 {
		if _, err := c.do(ctx, "SELECT", strconv.Itoa(p.DB)); err != nil {
			_ = c.close()
			return nil, fmt.Errorf("SELECT %d failed: %w", p.DB, err)
		}
		c.db = p.DB
	}

	return c, nil
}

func (c *conn) setDeadline(ctx context.Context) {
	if deadline, ok := ctx.Deadline(); ok {
		_ = c.netConn.SetDeadline(deadline)
	} else {
		_ = c.netConn.SetDeadline(time.Now().Add(defaultCommandTimeout))
	}
}

func (c *conn) selectDB(ctx context.Context, db int) error {
	if c.db == db {
		return nil
	}
	if _, err := c.do(ctx, "SELECT", strconv.Itoa(db)); err != nil {
		return err
	}
	c.db = db
	return nil
}

func (c *conn) do(ctx context.Context, args ...string) (RESPValue, error) {
	c.setDeadline(ctx)
	if err := writeCommand(c.netConn, args...); err != nil {
		return RESPValue{}, err
	}
	val, err := readReply(c.r)
	if err != nil {
		return RESPValue{}, err
	}
	if val.Kind == RESPError {
		return val, &RedisCommandError{Message: val.Str}
	}
	return val, nil
}

func (c *conn) pipeline(ctx context.Context, cmds [][]string) ([]RESPValue, error) {
	if len(cmds) == 0 {
		return []RESPValue{}, nil
	}
	c.setDeadline(ctx)
	var b strings.Builder
	for _, cmd := range cmds {
		b.WriteByte('*')
		b.WriteString(strconv.Itoa(len(cmd)))
		b.WriteString("\r\n")
		for _, arg := range cmd {
			b.WriteByte('$')
			b.WriteString(strconv.Itoa(len(arg)))
			b.WriteString("\r\n")
			b.WriteString(arg)
			b.WriteString("\r\n")
		}
	}
	if _, err := c.netConn.Write([]byte(b.String())); err != nil {
		return nil, err
	}
	results := make([]RESPValue, len(cmds))
	for i := range cmds {
		v, err := readReply(c.r)
		if err != nil {
			return nil, err
		}
		results[i] = v
	}
	return results, nil
}

func (c *conn) close() error {
	if c == nil || c.netConn == nil {
		return nil
	}
	return c.netConn.Close()
}

func isTransportError(err error) bool {
	if err == nil {
		return false
	}
	var cmdErr *RedisCommandError
	if errors.As(err, &cmdErr) {
		return false
	}
	return true
}
