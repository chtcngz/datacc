package redis

import (
	"context"
	"strconv"
)

const (
	defaultSlowLogCount = 128
	maxSlowLogCount     = 1000
	maxSlowerThanUs     = 3_600_000_000 // an hour
)

// SlowLogEntry is a command that took longer than the server's threshold. Redis itself shortens long
// commands in its log.
type SlowLogEntry struct {
	ID         int64    `json:"id"`
	Time       int64    `json:"time"` // Unix seconds
	DurationUs int64    `json:"durationUs"`
	Args       []string `json:"args"`
	Client     string   `json:"client,omitempty"`
	ClientName string   `json:"clientName,omitempty"`
}

// SlowLogResponse is returned by GET /api/redis/slowlog. The settings are nil if the server does not
// let us read them, as many hosted ones do.
type SlowLogResponse struct {
	Entries      []SlowLogEntry `json:"entries"`
	Total        int64          `json:"total"`
	SlowerThanUs *int64         `json:"slowerThanUs"` // below 0: nothing is logged; 0: everything is
	MaxLen       *int64         `json:"maxLen"`
}

// SlowLog returns the newest entries of the server's slow log.
func (m *Manager) SlowLog(ctx context.Context, count int) (SlowLogResponse, error) {
	if count <= 0 {
		count = defaultSlowLogCount
	}
	count = min(count, maxSlowLogCount)

	m.mu.Lock()
	defer m.unlock()
	res, err := m.pipelineLocked(ctx, [][]string{
		{"SLOWLOG", "GET", strconv.Itoa(count)},
		{"SLOWLOG", "LEN"},
		{"CONFIG", "GET", "slowlog-*"},
	})
	if err != nil {
		return SlowLogResponse{}, err
	}
	for _, r := range res[:2] {
		if r.Kind == RESPError {
			return SlowLogResponse{}, &RedisCommandError{Message: r.Str}
		}
	}

	out := SlowLogResponse{Entries: make([]SlowLogEntry, 0, len(res[0].Array)), Total: res[1].Int}
	for _, raw := range res[0].Array {
		if e := raw.Array; len(e) >= 4 {
			entry := SlowLogEntry{ID: e[0].Int, Time: e[1].Int, DurationUs: e[2].Int, Args: make([]string, len(e[3].Array))}
			for i, a := range e[3].Array {
				entry.Args[i] = a.Str
			}
			if len(e) >= 6 { // since Redis 4
				entry.Client, entry.ClientName = e[4].Str, e[5].Str
			}
			out.Entries = append(out.Entries, entry)
		}
	}
	for i := 0; i+1 < len(res[2].Array); i += 2 {
		n, err := strconv.ParseInt(res[2].Array[i+1].Str, 10, 64)
		if err != nil {
			continue
		}
		switch res[2].Array[i].Str {
		case "slowlog-log-slower-than":
			out.SlowerThanUs = &n
		case "slowlog-max-len":
			out.MaxLen = &n
		}
	}
	return out, nil
}

// ResetSlowLog empties the server's slow log.
func (m *Manager) ResetSlowLog(ctx context.Context) error {
	m.mu.Lock()
	defer m.unlock()
	_, err := m.doLocked(ctx, false, "SLOWLOG", "RESET")
	return err
}

// SetSlowLogThreshold tells the server from which duration on it logs commands, until it restarts.
func (m *Manager) SetSlowLogThreshold(ctx context.Context, us int64) error {
	if us < -1 || us > maxSlowerThanUs {
		return &BadRequestError{Message: "slowerThanUs must be -1 (off) or 0 to 3600000000 microseconds"}
	}
	m.mu.Lock()
	defer m.unlock()
	_, err := m.doLocked(ctx, false, "CONFIG", "SET", "slowlog-log-slower-than", strconv.FormatInt(us, 10))
	return err
}
