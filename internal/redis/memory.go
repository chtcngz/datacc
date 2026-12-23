package redis

import (
	"context"
	"strconv"
	"strings"
	"sync"
	"time"
)

// The memory analysis asks Redis about every key, so it must not take the server from others. A page is
// small, its commands go out in small groups, because Redis serves nobody else during one, and after a
// page there is a pause of several times what it took. When Redis is busy a page takes longer, and so
// does the pause.
const (
	memoryPageCount  = 200
	memoryGroupKeys  = 50
	memoryPauseTimes = 3
	memoryMinPause   = 10 * time.Millisecond
	memoryMaxPause   = 2 * time.Second
)

// KeyMemory is what a key takes. Bytes is an estimate for collections: Redis looks at a few elements.
type KeyMemory struct {
	Key   string `json:"key"`
	Type  string `json:"type"`
	TTL   int64  `json:"ttl"`
	Bytes int64  `json:"bytes"`
}

// ServerMemory is about the whole server, in bytes.
type ServerMemory struct {
	Used          int64   `json:"used"`
	Peak          int64   `json:"peak"`
	RSS           int64   `json:"rss"`
	Max           int64   `json:"max"` // 0: no limit
	Policy        string  `json:"policy"`
	Fragmentation float64 `json:"fragmentation"`
}

// MemoryPage is returned by GET /api/redis/memory. Server is only in the first one.
type MemoryPage struct {
	Cursor  string        `json:"cursor"` // "0" after the last page
	DBSize  int64         `json:"dbSize"`
	Scanned int           `json:"scanned"` // keys that were looked at, about: those that do not match too
	Keys    []KeyMemory   `json:"keys"`
	Server  *ServerMemory `json:"server,omitempty"`
}

// pace keeps all windows together from running pages too close after each other.
type pace struct {
	mu   sync.Mutex // held during a page
	next time.Time
}

func (p *pace) begin(ctx context.Context) error {
	p.mu.Lock()
	wait := time.NewTimer(time.Until(p.next))
	defer wait.Stop()
	select {
	case <-wait.C:
		return nil
	case <-ctx.Done():
		p.mu.Unlock()
		return ctx.Err()
	}
}

func (p *pace) end(took time.Duration) {
	p.next = time.Now().Add(pauseAfter(took))
	p.mu.Unlock()
}

func pauseAfter(took time.Duration) time.Duration {
	return min(max(took*memoryPauseTimes, memoryMinPause), memoryMaxPause)
}

// MemoryUsage returns what the keys of one SCAN page take. It does not count as a use of the keys, so
// it does not change which ones Redis evicts.
func (m *Manager) MemoryUsage(ctx context.Context, pattern, cursor string) (MemoryPage, error) {
	if pattern = strings.TrimSpace(pattern); pattern == "" {
		pattern = "*"
	}
	if cursor = strings.TrimSpace(cursor); cursor == "" {
		cursor = "0"
	}
	if err := m.memoryPace.begin(ctx); err != nil {
		return MemoryPage{}, err
	}
	var took time.Duration
	defer func() { m.memoryPace.end(took) }()

	first := [][]string{
		{"SCAN", cursor, "MATCH", pattern, "COUNT", strconv.Itoa(memoryPageCount)},
		{"DBSIZE"},
	}
	if cursor == "0" {
		first = append(first, []string{"INFO", "memory"})
	}
	res, d, err := m.memoryCommands(ctx, first)
	took += d
	if err != nil {
		return MemoryPage{}, err
	}
	if res[0].Kind == RESPError {
		return MemoryPage{}, &RedisCommandError{Message: res[0].Str}
	}
	if len(res[0].Array) < 2 {
		return MemoryPage{}, &RedisCommandError{Message: "unexpected SCAN response"}
	}
	keys := res[0].Array[1].Array
	page := MemoryPage{Cursor: res[0].Array[0].Str, DBSize: res[1].Int, Scanned: max(memoryPageCount, len(keys)), Keys: make([]KeyMemory, 0, len(keys))}
	if len(res) > 2 && res[2].Kind == RESPBulkString {
		page.Server = serverMemory(res[2].Str)
	}

	for len(keys) > 0 {
		group := keys[:min(memoryGroupKeys, len(keys))]
		keys = keys[len(group):]
		cmds := make([][]string, 0, 3*len(group))
		for _, k := range group {
			cmds = append(cmds, []string{"TYPE", k.Str}, []string{"TTL", k.Str}, []string{"MEMORY", "USAGE", k.Str})
		}
		res, d, err := m.memoryCommands(ctx, cmds)
		took += d
		if err != nil {
			return MemoryPage{}, err
		}
		for i, k := range group {
			usage := res[3*i+2]
			switch usage.Kind {
			case RESPError:
				return MemoryPage{}, &RedisCommandError{Message: usage.Str}
			case RESPInteger: // not one that is gone meanwhile
				page.Keys = append(page.Keys, KeyMemory{Key: k.Str, Type: res[3*i].Str, TTL: res[3*i+1].Int, Bytes: usage.Int})
			}
		}
	}
	return page, nil
}

// memoryCommands runs a group of commands and says how long Redis took. Other requests come in between groups.
func (m *Manager) memoryCommands(ctx context.Context, cmds [][]string) ([]RESPValue, time.Duration, error) {
	m.mu.Lock()
	defer m.unlock()
	if err := ctx.Err(); err != nil { // the browser stopped the analysis
		return nil, 0, err
	}
	begin := time.Now()
	res, err := m.pipelineLocked(ctx, cmds)
	return res, time.Since(begin), err
}

func serverMemory(info string) *ServerMemory {
	n := func(field string) int64 {
		v, _ := strconv.ParseInt(parseInfoField(info, field), 10, 64)
		return v
	}
	frag, _ := strconv.ParseFloat(parseInfoField(info, "mem_fragmentation_ratio"), 64)
	return &ServerMemory{
		Used:          n("used_memory"),
		Peak:          n("used_memory_peak"),
		RSS:           n("used_memory_rss"),
		Max:           n("maxmemory"),
		Policy:        parseInfoField(info, "maxmemory_policy"),
		Fragmentation: frag,
	}
}
