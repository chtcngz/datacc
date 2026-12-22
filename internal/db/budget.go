package db

import (
	"context"
	"errors"
	"net"
	"sync"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// ErrConnectionLimit means that every connection datacc may open is in use.
var ErrConnectionLimit = errors.New("all connections datacc may open to this server are in use")

const (
	// consoleReserve are the connections that consoles leave for everything else.
	consoleReserve = 2
	// connectionWait is how long a request waits for a connection to become free.
	connectionWait = 4 * time.Second
	connectionPoll = 25 * time.Millisecond
)

// budget counts the connections that are open to a server, over all databases and consoles.
type budget struct {
	mu   sync.Mutex
	free int
	// evict closes one connection that nobody uses, if there is one.
	evict func()
}

func (b *budget) take(reserve int) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.free <= reserve {
		return false
	}
	b.free--
	return true
}

func (b *budget) give() {
	b.mu.Lock()
	b.free++
	b.mu.Unlock()
}

func (b *budget) acquire(ctx context.Context, reserve int) error {
	if b.take(reserve) {
		return nil
	}
	timeout := time.NewTimer(connectionWait)
	defer timeout.Stop()
	poll := time.NewTicker(connectionPoll)
	defer poll.Stop()
	for {
		b.evict()
		select {
		case <-poll.C:
			if b.take(reserve) {
				return nil
			}
		case <-timeout.C:
			return ErrConnectionLimit
		case <-ctx.Done():
			if errors.Is(ctx.Err(), context.DeadlineExceeded) {
				return ErrConnectionLimit
			}
			return ctx.Err()
		}
	}
}

// govern makes a connection opened with cfg count until its socket is closed.
func (b *budget) govern(cfg *pgconn.Config, reserve int) {
	dial := cfg.DialFunc
	var open atomic.Bool
	cfg.DialFunc = func(ctx context.Context, network, addr string) (net.Conn, error) {
		if open.Load() { // a cancel request, which takes no place on the server
			return dial(ctx, network, addr)
		}
		if err := b.acquire(ctx, reserve); err != nil {
			return nil, err
		}
		conn, err := dial(ctx, network, addr)
		if err != nil {
			b.give()
			return nil, err
		}
		return &countedConn{Conn: conn, closed: b.give}, nil
	}
	after := cfg.AfterConnect
	cfg.AfterConnect = func(ctx context.Context, c *pgconn.PgConn) error {
		open.Store(true)
		if after != nil {
			return after(ctx, c)
		}
		return nil
	}
}

type countedConn struct {
	net.Conn
	once   sync.Once
	closed func()
}

func (c *countedConn) Close() error {
	err := c.Conn.Close()
	c.once.Do(c.closed)
	return err
}

// evictOne closes an idle connection of a pool, or else the console that was not used for longest and
// has no transaction open.
func (m *Manager) evictOne() {
	m.mu.RLock()
	pools := []*pgxpool.Pool{m.pool}
	for _, s := range m.siblings {
		pools = append(pools, s.pool)
	}
	m.mu.RUnlock()
	for _, p := range pools {
		if p == nil || p.Stat().IdleConns() == 0 {
			continue
		}
		idle := p.AcquireAllIdle(context.Background())
		for i, c := range idle {
			if i == 0 {
				closeSoon(c.Conn().PgConn())
			}
			c.Release()
		}
		if len(idle) > 0 {
			return
		}
	}
	m.consoles.evictOne()
}

func closeSoon(c *pgconn.PgConn) {
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	_ = c.Close(ctx)
}

func (r *consoleRegistry) evictOne() {
	r.mu.Lock()
	all := make(map[string]*console, len(r.byID))
	for id, c := range r.byID {
		all[id] = c
	}
	r.mu.Unlock()
	var oldestID string
	var oldest *console
	for id, c := range all {
		select {
		case c.busy <- struct{}{}:
		default:
			continue
		}
		if c.gone || c.conn == nil || c.txStatus() != TxIdle || (oldest != nil && oldest.used.Before(c.used)) {
			<-c.busy
			continue
		}
		if oldest != nil {
			<-oldest.busy
		}
		oldestID, oldest = id, c
	}
	if oldest != nil {
		r.remove(oldestID, oldest)
		oldest.shut()
		<-oldest.busy
	}
}
