package db

import (
	"context"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Giving way: a query that is within all limits can still take the processor or disk time that others
// need. When their transactions pile up while it runs, or get slower on a server that was full before,
// what has run for long is stopped and the rest has to pause. Exports and imports are no exception: to
// slow them down would only keep their transaction open for longer, and that keeps the server from
// cleaning up after the others.

const (
	loadPoll = 400 * time.Millisecond
	// loadChecks is how many checks in a row must find the server busy.
	loadChecks = 2
	// fullServer is from how many open transactions on they may be all that the others can open. Then
	// they cannot pile up, only become slower.
	fullServer = 8
	// yieldMemory is how long a query that was stopped is not run again.
	yieldMemory = 30 * time.Second
	// calmGap is how long after a query the server may still be recovering from it. Queries with shorter
	// pauses are measured against the time before the first of them.
	calmGap = 3 * time.Second
	// calmMemory is how long that time counts. After that the others may just have become more.
	calmMemory = 30 * time.Second
	// longQuery is how long a query has to run before it is stopped: shorter ones only have to pause.
	longQuery = 700 * time.Millisecond
	// busyMemory is how long after the last bad check the server counts as busy. While it does, each
	// query is followed by a pause of restPerWork times its own duration, at most maxRest.
	busyMemory  = 10 * time.Second
	restPerWork = 4
	maxRest     = 5 * time.Second
	// firstLook is how long a query on a full server runs alone: enough for loadChecks.
	firstLook = 1200 * time.Millisecond
	turnPoll  = 20 * time.Millisecond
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
	if before.open < fullServer || before.rate < minRate || now.rate < 0 || float64(now.open) < 0.8*float64(before.open) {
		return 0
	}
	return max(0, int(100*(1-now.rate/before.rate)))
}

// isSlowdown tells whether slowdown is more than the ups and downs of any server.
func isSlowdown(percent int) bool { return percent >= 12 }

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

func (s sample) loadSince(before sample) load {
	return load{open: len(s.txs), rate: s.rateSince(before)}
}

// monitor compares what the others do before and while datacc runs something, on one server. It goes on
// between queries, because many short ones can be as much of a burden as a long one.
type monitor struct {
	starting sync.Mutex // held while the state before is looked at

	mu        sync.Mutex
	watching  bool
	running   int
	end       time.Time // of what ran last
	before    load
	since     time.Time // when before was taken
	busyUntil time.Time
	nextAt    time.Time // when the next query may start
	queries   map[*activeQuery]runningQuery
}

type runningQuery struct {
	start time.Time
	stop  func(BusyError)
}

// begin tells the monitor that something runs until finish. The first one waits for a look at the server
// if that has much to do.
func (g *monitor) begin(ctx context.Context, pool *pgxpool.Pool) {
	g.starting.Lock()
	defer g.starting.Unlock()
	g.mu.Lock()
	g.running++
	watching := g.watching
	g.mu.Unlock()
	if watching {
		return
	}
	last, err := takeSample(ctx, pool)
	if err != nil {
		return
	}
	before := load{open: len(last.txs)}
	if before.open >= fullServer {
		select {
		case <-ctx.Done():
			return
		case <-time.After(loadPoll):
		}
		next, err := takeSample(ctx, pool)
		if err != nil {
			return
		}
		before = next.loadSince(last)
		last = next
	}
	g.mu.Lock()
	g.watching, g.before, g.since = true, before, time.Now()
	g.mu.Unlock()
	go g.watch(pool, last)
}

func (g *monitor) finish() {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.running--
	g.end = time.Now()
}

// watch goes on until nothing has run for a while.
func (g *monitor) watch(pool *pgxpool.Pool, last sample) {
	tick := time.NewTicker(loadPoll)
	defer tick.Stop()
	high, failed := 0, 0
	for range tick.C {
		g.mu.Lock()
		if failed > 5 || g.running == 0 && time.Since(g.end) > calmGap {
			g.watching = false
			g.mu.Unlock()
			return
		}
		g.mu.Unlock()
		next, err := takeSample(context.Background(), pool)
		if err != nil {
			failed++
			continue
		}
		failed = 0
		high = g.compare(next.loadSince(last), high)
		last = next
	}
}

// compare returns how many checks in a row, with this one, found the others worse off than before.
func (g *monitor) compare(now load, high int) int {
	g.mu.Lock()
	why := BusyError{Before: g.before.open, Now: now.open}
	slower := slowdown(g.before, now)
	switch {
	case isPileUp(g.before.open, now.open):
		high++
	case isSlowdown(slower):
		why.Slower = slower
		high++
	default:
		high = 0
	}
	if time.Since(g.since) > calmMemory {
		g.before, g.since = now, time.Now()
	}
	var stop []func(BusyError)
	if high >= loadChecks {
		g.busyUntil = time.Now().Add(busyMemory)
		for q, r := range g.queries {
			if time.Since(r.start) > longQuery {
				stop = append(stop, r.stop)
				delete(g.queries, q)
			}
		}
	}
	g.mu.Unlock()
	for _, f := range stop {
		f(why)
	}
	return high
}

func (g *monitor) busy() bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	return time.Now().Before(g.busyUntil)
}

// track lets a query be stopped until done.
func (g *monitor) track(q *activeQuery, stop func(BusyError)) (done func()) {
	start := time.Now()
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.queries == nil {
		g.queries = make(map[*activeQuery]runningQuery)
	}
	g.queries[q] = runningQuery{start, stop}
	return func() {
		g.mu.Lock()
		defer g.mu.Unlock()
		delete(g.queries, q)
		now := time.Now()
		g.nextAt = now
		if now.Before(g.busyUntil) {
			g.nextAt = now.Add(min(restPerWork*now.Sub(start), maxRest))
		}
	}
}

// rest waits until the next query may start. While the server is busy, queries take turns with pauses.
// On a full server they start one after the other, so that it shows what one does before the next adds
// to it; one that is done quickly holds up nobody.
func (g *monitor) rest(ctx context.Context, q *activeQuery) error {
	for {
		g.mu.Lock()
		now := time.Now()
		turn := time.Duration(0)
		if now.Before(g.busyUntil) {
			turn = maxRest
		} else if g.watching && g.before.open >= fullServer {
			turn = firstLook
		}
		if turn == 0 || !now.Before(g.nextAt) {
			g.nextAt = now.Add(turn)
			g.mu.Unlock()
			return nil
		}
		g.mu.Unlock()
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(turnPoll):
			if q.wasCancelled() {
				return ErrQueryCancelled
			}
		}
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

// giveWay waits for the turn of what is about to run, and watches the load while it runs, until done.
// When others suffer from it, stop is called.
func (m *Manager) giveWay(ctx context.Context, pool *pgxpool.Pool, entry *activeQuery, stop func()) (done func(), err error) {
	guard := m.getGuard()
	if !*guard.limits.GiveWay {
		return func() {}, nil
	}
	guard.monitor.begin(ctx, pool)
	if err := guard.monitor.rest(ctx, entry); err != nil {
		guard.monitor.finish()
		return nil, ErrQueryCancelled
	}
	untrack := guard.monitor.track(entry, func(why BusyError) {
		entry.giveWay(why)
		stop()
	})
	return func() {
		untrack()
		guard.monitor.finish()
	}, nil
}
