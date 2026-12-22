package db

import (
	"context"
	"fmt"
	"io"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Giving way: a query that is within all limits can still take the processor or disk time that others
// need. When their transactions pile up while it runs, or get slower on a server that was full before,
// a query is stopped and an export or import slows down.

const (
	loadPoll = 400 * time.Millisecond
	// loadChecks is how many checks in a row must find the server busy.
	loadChecks = 2
	// fullServer is from how many open transactions on they may be all that the others can open. Then
	// they cannot pile up, only become slower.
	fullServer = 8
	// yieldMemory is how long a query that was stopped is not run again.
	yieldMemory = 30 * time.Second
	// calmGap is how long after a query the server may still be recovering from it.
	calmGap = 3 * time.Second
	// calmMemory is how long the calm before a run of queries is what they are measured against. After
	// that the others may just have become more.
	calmMemory = 30 * time.Second
)

// BusyError means that a query was stopped, or not run, to give way to others.
type BusyError struct {
	Before, Now int           // transactions of others when it began and when it was stopped
	Slower      int           // or by how many percent they were slower, if they did not become more
	Ago         time.Duration // 0: just now
}

func (e *BusyError) Error() string {
	if e.Ago == 0 && e.Slower > 0 {
		return fmt.Sprintf("Stopped to give way: while this ran, the %d open transactions of others were %d%% slower", e.Now, e.Slower)
	}
	if e.Ago == 0 {
		return fmt.Sprintf("Stopped to give way: while this ran, the open transactions of others rose from %d to %d", e.Before, e.Now)
	}
	return fmt.Sprintf("Not run: %d s ago this slowed the others down and was stopped. It can run again in %d s",
		int(e.Ago.Seconds()), int((yieldMemory-e.Ago).Seconds())+1)
}

// isPileUp tells whether others have clearly more to wait for than before.
func isPileUp(before, now int) bool { return now >= 2*before && now >= before+6 }

// load is what others do on the server.
type load struct {
	open int     // transactions
	rate float64 // transactions a second of a typical connection; 0 or less if not known
}

// slowdown is by how many percent the others are slower than before on a server that was full. When
// they just have less to do, fewer of them are open, and that is no slowdown.
func slowdown(before, now load) int {
	if before.open < fullServer || before.rate <= 0 || now.rate < 0 || float64(now.open) < 0.8*float64(before.open) {
		return 0
	}
	return max(0, int(100*(1-now.rate/before.rate)))
}

// isSlowdown tells whether slowdown is more than the ups and downs of any server.
func isSlowdown(percent int) bool { return percent >= 15 }

// calm is what the others did before datacc began to run something. A query that starts next to another
// one, or right after it, would else take the state that one caused for normal.
type calm struct {
	mu         sync.Mutex
	load       load
	since, end time.Time
	running    int
}

func (c *calm) known() bool {
	return time.Since(c.since) < calmMemory && (c.running > 0 || time.Since(c.end) < calmGap)
}

// begin returns what a query that starts now is measured against. look is called for the rate if the
// server is full and it is not known from before.
func (c *calm) begin(open int, look func() float64) load {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.known() || open < c.load.open/2 {
		c.load, c.since = load{open: open}, time.Now()
		if open >= fullServer {
			c.load.rate = look()
		}
	} else {
		c.load.open = min(c.load.open, open)
	}
	c.running++
	return c.load
}

func (c *calm) finish() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.running--
	c.end = time.Now()
}

// sample is the number of the transaction that each connection of others has open. The numbers of a
// connection count up, so two samples tell how many it did in between.
type sample struct {
	at  time.Time
	txs map[string]int64
}

// takeSample reads pg_locks, which shows transactions to every role; pg_stat_activity hides what other
// users do, and its counters are late.
func takeSample(ctx context.Context, pool *pgxpool.Pool) (sample, error) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	rows, err := pool.Query(ctx, `
		SELECT virtualtransaction FROM pg_catalog.pg_locks
		WHERE locktype = 'virtualxid' AND granted
		  AND pid NOT IN (SELECT pid FROM pg_catalog.pg_stat_activity WHERE application_name = 'datacc')
	`)
	if err != nil {
		return sample{}, err
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
	s := sample{at: time.Now(), txs: make(map[string]int64, len(ids))}
	for _, id := range ids {
		backend, number, _ := strings.Cut(id, "/")
		s.txs[backend], _ = strconv.ParseInt(number, 10, 64)
	}
	return s, err
}

// rateSince is how many transactions a second a typical connection did since the sample before; -1 if
// there were too few to tell.
func (s sample) rateSince(before sample) float64 {
	var done []int64
	for backend, tx := range s.txs {
		if from, ok := before.txs[backend]; ok && tx >= from {
			done = append(done, tx-from)
		}
	}
	if len(done) < fullServer/2 {
		return -1
	}
	slices.Sort(done)
	return float64(done[len(done)/2]) / s.at.Sub(before.at).Seconds()
}

// minRate is the least rate that can be compared: below it, one transaction more or less in a poll is
// a big part.
const minRate = 20

// watchLoad calls changed when the server becomes busy, or is no longer, until stop.
func (m *Manager) watchLoad(ctx context.Context, pool *pgxpool.Pool, changed func(busy bool, why BusyError)) (stop func()) {
	guard := m.getGuard()
	if !*guard.limits.GiveWay {
		return func() {}
	}
	last, err := takeSample(ctx, pool)
	if err != nil {
		return func() {}
	}
	before := guard.calm.begin(len(last.txs), func() float64 {
		select {
		case <-ctx.Done():
			return 0
		case <-time.After(loadPoll):
		}
		next, err := takeSample(ctx, pool)
		if err != nil {
			return 0
		}
		rate := next.rateSince(last)
		last = next
		if rate < minRate {
			return 0
		}
		return rate
	})
	ctx, cancel := context.WithCancel(ctx)
	go func() {
		tick := time.NewTicker(loadPoll)
		defer tick.Stop()
		high, busy := 0, false
		for {
			select {
			case <-ctx.Done():
				return
			case <-tick.C:
			}
			next, err := takeSample(ctx, pool)
			if err != nil {
				continue
			}
			now := load{open: len(next.txs), rate: next.rateSince(last)}
			last = next
			why := BusyError{Before: before.open, Now: now.open}
			if slower := slowdown(before, now); isPileUp(before.open, now.open) {
				high++
			} else if isSlowdown(slower) {
				why.Slower = slower
				high++
			} else {
				high = 0
			}
			if is := high >= loadChecks; is != busy && ctx.Err() == nil {
				busy = is
				changed(busy, why)
			}
		}
	}()
	return func() {
		cancel()
		guard.calm.finish()
	}
}

// yielded remembers the queries that were stopped, so that running them again at once does not start
// it all over.
type yielded struct {
	mu sync.Mutex
	at map[string]time.Time
}

func (y *yielded) add(sql string) {
	y.mu.Lock()
	defer y.mu.Unlock()
	if y.at == nil {
		y.at = make(map[string]time.Time)
	}
	for s, at := range y.at {
		if time.Since(at) > yieldMemory {
			delete(y.at, s)
		}
	}
	y.at[sql] = time.Now()
}

func (y *yielded) check(sql string) error {
	y.mu.Lock()
	defer y.mu.Unlock()
	if at, ok := y.at[sql]; ok {
		if ago := time.Since(at); ago < yieldMemory {
			return &BusyError{Ago: max(ago, time.Nanosecond)}
		}
	}
	return nil
}

const (
	paceBytes = 64 << 10
	pacePause = 500 * time.Millisecond
)

// pace slows an export or import down while the server is busy.
type pace struct {
	ctx   context.Context
	busy  atomic.Bool
	bytes int
}

func (p *pace) moved(n int) {
	if p.bytes += n; p.bytes < paceBytes {
		return
	}
	p.bytes = 0
	if p.busy.Load() {
		select {
		case <-time.After(pacePause):
		case <-p.ctx.Done():
		}
	}
}

type pacedWriter struct {
	io.Writer
	*pace
}

func (w pacedWriter) Write(b []byte) (int, error) {
	w.moved(len(b))
	return w.Writer.Write(b)
}

type pacedReader struct {
	io.Reader
	*pace
}

func (r pacedReader) Read(b []byte) (int, error) {
	n, err := r.Reader.Read(b)
	r.moved(n)
	return n, err
}

func (m *Manager) newPace(ctx context.Context, pool *pgxpool.Pool) (p *pace, stop func()) {
	p = &pace{ctx: ctx}
	return p, m.watchLoad(ctx, pool, func(busy bool, _ BusyError) { p.busy.Store(busy) })
}
