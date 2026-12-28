package redis

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// MONITOR makes Redis write each command it runs to the one who watches, which slows it down. Measured: at
// 5,000 small commands a second it takes about 3% of a core more, but at 10 MB of values a second about 40%.
// So there is one at a time, for a limited time, not on a server that is busy, and it ends when it gets busy.
const (
	maxMonitors         = 1
	defaultMonitorTime  = time.Minute
	maxMonitorTime      = 5 * time.Minute
	monitorRateTime     = time.Second
	maxMonitorRate      = 5000    // commands a second
	maxMonitorByteRate  = 2 << 20 // bytes a second
	maxPendingCommands  = 2000
	maxMonitorLineBytes = 4 << 10 // of a line that is looked at; the values in it are escaped
	maxCommandBytes     = 1 << 10 // of a command that is shown
)

// MonitorRequest is the body of POST /api/redis/monitor.
type MonitorRequest struct {
	Seconds int `json:"seconds"` // 0 means a minute
}

// MonitorCommand is a command that somebody sent to Redis.
type MonitorCommand struct {
	Time      int64  `json:"time"` // Unix milliseconds, by the clock of Redis
	DB        int    `json:"db"`
	Client    string `json:"client"` // its address, or "lua" for a script
	Name      string `json:"name"`   // in capitals
	Args      string `json:"args"`   // as they would be typed in the console
	Truncated bool   `json:"truncated,omitempty"`
}

// MonitorBatch is what Redis ran since the last one. The first, an empty one, says that it began.
type MonitorBatch struct {
	Commands []MonitorCommand `json:"commands"`
	Dropped  int              `json:"dropped,omitempty"` // commands that came too fast to be shown
	Done     bool             `json:"done,omitempty"`    // the time is over
}

// Monitor passes on the commands that all clients send, on a connection of its own, until the time is over
// or ctx ends.
func (m *Manager) Monitor(ctx context.Context, req MonitorRequest, emit func(MonitorBatch) error) error {
	length := time.Duration(req.Seconds) * time.Second
	if req.Seconds == 0 {
		length = defaultMonitorTime
	}
	if req.Seconds < 0 || req.Seconds > int(maxMonitorTime/time.Second) {
		return &BadRequestError{Message: fmt.Sprintf("seconds must be 1 to %d", int(maxMonitorTime/time.Second))}
	}
	m.mu.Lock()
	params := m.params
	m.unlock()
	if params.Host == "" {
		return ErrNotConnected
	}
	ctx, end, err := m.monitors.begin(ctx, maxMonitors, "The commands are being watched already, and each one who watches slows Redis down. Stop it in the other window first")
	if err != nil {
		return err
	}
	defer end()

	c, err := dialRedis(ctx, params)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrNotConnected, err)
	}
	defer context.AfterFunc(ctx, func() { _ = c.close() })()
	defer func() { _ = c.close() }()

	err = c.refuseIfBusy(ctx)
	if err == nil {
		_, err = c.do(ctx, "MONITOR")
	}
	if err != nil {
		if ctx.Err() != nil {
			return context.Cause(ctx)
		}
		return err
	}
	_ = c.netConn.SetDeadline(time.Now().Add(length + defaultCommandTimeout))
	if err := emit(MonitorBatch{Commands: []MonitorCommand{}}); err != nil {
		return err
	}

	feed := &commandFeed{begin: time.Now()}
	readErr := make(chan error, 1)
	go func() { readErr <- feed.receive(c.r) }()
	batches, over := time.NewTicker(pubSubBatchTime), time.NewTimer(length)
	defer batches.Stop()
	defer over.Stop()
	for {
		select {
		case <-ctx.Done():
			return context.Cause(ctx)
		case err := <-readErr:
			if ctx.Err() != nil {
				return context.Cause(ctx)
			}
			_ = c.close() // before the browser takes its time
			_ = emit(feed.take())
			return err
		case <-over.C:
			_ = c.close()
			b := feed.take()
			b.Done = true
			return emit(b)
		case <-batches.C:
			if b := feed.take(); len(b.Commands) > 0 {
				if err := emit(b); err != nil {
					return err
				}
			}
		}
	}
}

// refuseIfBusy asks Redis how much it does now, so that a busy one is not slowed down even for a moment.
func (c *conn) refuseIfBusy(ctx context.Context) error {
	v, err := c.do(ctx, "INFO", "stats")
	if err != nil {
		var cmdErr *RedisCommandError
		if errors.As(err, &cmdErr) { // not allowed: the limits while it runs are left
			return nil
		}
		return err
	}
	stat := func(name string) float64 {
		_, rest, _ := strings.Cut(v.Str, "\n"+name+":")
		text, _, _ := strings.Cut(rest, "\r")
		n, _ := strconv.ParseFloat(text, 64)
		return n
	}
	perSecond, bytes := stat("instantaneous_ops_per_sec"), stat("instantaneous_input_kbps")*1024
	if perSecond <= maxMonitorRate && bytes <= maxMonitorByteRate {
		return nil
	}
	return &RedisCommandError{Message: fmt.Sprintf("not started, to protect Redis: it is busy with %.0f commands and %.1f MB a second, and watching them would slow it down. The slow log costs it nothing", perSecond, bytes/(1<<20))}
}

// commandFeed holds the commands that were not passed on yet.
type commandFeed struct {
	mu           sync.Mutex
	pending      MonitorBatch
	pendingBytes int

	// Used by receive only: what came since begin.
	begin         time.Time
	count, volume int
}

// receive reads commands until the connection ends or they are too many.
func (f *commandFeed) receive(r *bufio.Reader) error {
	for {
		line, size, err := readLongLine(r, maxMonitorLineBytes)
		if err != nil {
			return err
		}
		if strings.HasPrefix(line, "-") {
			return &RedisCommandError{Message: line[1:]}
		}
		if cmd, ok := parseMonitorLine(line, size > len(line)); ok {
			f.add(cmd)
		}
		f.count++
		f.volume += size
		if err := f.checkRate(time.Now()); err != nil {
			return err
		}
	}
}

// checkRate ends it as soon as a second's worth has come, not only when the second is over.
func (f *commandFeed) checkRate(now time.Time) error {
	if f.count > maxMonitorRate || f.volume > maxMonitorByteRate {
		return &RedisCommandError{Message: fmt.Sprintf("ended to protect Redis: %d commands with %.1f MB came within a second, and watching them slows it down", f.count, float64(f.volume)/(1<<20))}
	}
	if now.Sub(f.begin) >= monitorRateTime {
		f.begin, f.count, f.volume = now, 0, 0
	}
	return nil
}

func (f *commandFeed) add(cmd MonitorCommand) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.pending.Commands) >= maxPendingCommands || f.pendingBytes >= maxPendingBytes {
		f.pending.Dropped++
		return
	}
	f.pendingBytes += len(cmd.Args)
	f.pending.Commands = append(f.pending.Commands, cmd)
}

func (f *commandFeed) take() MonitorBatch {
	f.mu.Lock()
	defer f.mu.Unlock()
	b := f.pending
	f.pending, f.pendingBytes = MonitorBatch{}, 0
	if b.Commands == nil {
		b.Commands = []MonitorCommand{}
	}
	return b
}

// readLongLine returns the start of the next line, and how long all of it is without its end. The rest is
// read and forgotten: a command with a large value is one line.
func readLongLine(r *bufio.Reader, keep int) (string, int, error) {
	var line []byte
	size := 0
	for {
		part, err := r.ReadSlice('\n')
		if err != nil && !errors.Is(err, bufio.ErrBufferFull) {
			return "", 0, err
		}
		size += len(part)
		line = append(line, part[:min(len(part), keep-len(line))]...)
		if err == nil {
			size -= len("\r\n")
			return string(line[:max(0, min(len(line), size))]), size, nil
		}
	}
}

// parseMonitorLine reads a line such as
//
//	+1700000000.123456 [0 127.0.0.1:50000] "set" "key" "a \"value\""
func parseMonitorLine(line string, cut bool) (MonitorCommand, bool) {
	stamp, rest, ok1 := strings.Cut(strings.TrimPrefix(line, "+"), " [")
	from, rest, ok2 := strings.Cut(rest, `] "`)
	db, client, ok3 := strings.Cut(from, " ")
	seconds, err := strconv.ParseFloat(stamp, 64)
	n, dbErr := strconv.Atoi(db)
	if !ok1 || !ok2 || !ok3 || err != nil || dbErr != nil {
		return MonitorCommand{}, false
	}
	cmd := MonitorCommand{Time: int64(seconds * 1000), DB: n, Client: client, Truncated: cut}
	var args strings.Builder
	for i, rest := 0, `"`+rest; rest != ""; i++ {
		var arg string
		arg, rest = cutQuoted(rest)
		if i == 0 {
			cmd.Name = strings.ToUpper(readable(arg))
			continue
		}
		if i > 1 {
			args.WriteByte(' ')
		}
		args.WriteString(readable(arg))
		if args.Len() > maxCommandBytes {
			cmd.Truncated = true
			break
		}
	}
	cmd.Args = args.String()
	if len(cmd.Args) > maxCommandBytes {
		cmd.Args = strings.Clone(wholeRunes(cmd.Args[:maxCommandBytes]))
	}
	return cmd, true
}

// cutQuoted takes the first "…" off the text, with its quotes. The last one of a cut line has no end.
func cutQuoted(s string) (arg, rest string) {
	for i := 1; i < len(s); i++ {
		switch s[i] {
		case '\\':
			i++
		case '"':
			return s[:i+1], strings.TrimPrefix(s[i+1:], " ")
		}
	}
	return s, ""
}

// readable is an argument as Redis quotes it, without the quotes if it needs none, and with its letters
// beyond ASCII, which Redis writes as \xc3\xa9. One that is not text stays as it is.
func readable(quoted string) string {
	const hexEscape = `\x`
	text := quoted
	if strings.Contains(quoted, hexEscape) {
		var b strings.Builder
		for i := 0; i < len(quoted); i++ {
			if quoted[i] != '\\' || i+1 == len(quoted) {
				b.WriteByte(quoted[i])
				continue
			}
			if quoted[i+1] == 'x' && i+3 < len(quoted) {
				n, err := strconv.ParseUint(quoted[i+2:i+4], 16, 8)
				if err == nil && n >= utf8.RuneSelf {
					b.WriteByte(byte(n))
					i += 3
					continue
				}
			}
			b.WriteString(quoted[i : i+2])
			i++
		}
		if utf8.ValidString(b.String()) {
			text = b.String()
		}
	}
	if len(text) > 2 && strings.HasSuffix(text, `"`) && !strings.ContainsAny(text[1:len(text)-1], " \\\"'") {
		return text[1 : len(text)-1]
	}
	return text
}
