package redis

import (
	"context"
	"strings"
	"time"
)

// Search everywhere asks while somebody types, so it takes little of the server: a request scans for a
// short time, stops at a few keys, and is followed by a pause for all windows, as the memory analysis is.
const (
	findBudget = 100 * time.Millisecond
	findCount  = 50
)

// FindKeys looks for keys with text in their name, whatever the case of its Latin letters; a * in it stands
// for anything. The key named exactly so comes first and at once, however many keys there are. The rest is
// found by SCAN: HasMore tells that there are keys not looked at yet, from Cursor on.
func (m *Manager) FindKeys(ctx context.Context, text, cursor string) (KeysResponse, error) {
	if cursor = strings.TrimSpace(cursor); cursor == "" {
		cursor = "0"
	}
	if strings.TrimSpace(text) == "" {
		return KeysResponse{Cursor: "0", DB: m.dbOf(ctx), Keys: []KeySummary{}}, nil
	}
	if err := m.findPace.begin(ctx); err != nil {
		return KeysResponse{}, err
	}
	began := time.Now()
	defer func() { m.findPace.end(time.Since(began)) }()

	res := KeysResponse{Cursor: cursor, Keys: []KeySummary{}}
	if cursor == "0" {
		exact, err := m.keySummary(ctx, text)
		if err != nil {
			return KeysResponse{}, err
		}
		if exact != nil {
			res.Keys = append(res.Keys, *exact)
		}
	}
	seen := map[string]bool{text: true}
	pattern := containsPattern(strings.TrimSpace(text))
	for {
		page, err := m.scanPage(ctx, pattern, res.Cursor, searchScanCount)
		if err != nil {
			return KeysResponse{}, err
		}
		for _, k := range page.Keys {
			if !seen[k.Key] { // SCAN may return a key twice
				seen[k.Key] = true
				res.Keys = append(res.Keys, k)
			}
		}
		page.Keys, page.Scanned = res.Keys, res.Scanned+searchScanCount
		res = page
		if err := ctx.Err(); err != nil { // the browser asks for something else by now
			return KeysResponse{}, err
		}
		if !res.HasMore || len(res.Keys) >= findCount || time.Since(began) >= findBudget {
			return res, nil
		}
	}
}

// keySummary returns nil where there is no such key.
func (m *Manager) keySummary(ctx context.Context, key string) (*KeySummary, error) {
	m.mu.Lock()
	defer m.unlock()
	res, err := m.pipelineLocked(ctx, [][]string{{"TYPE", key}, {"TTL", key}})
	if err != nil {
		return nil, err
	}
	// An error is an answer too: a user may see only some of the keys. SCAN tells the rest.
	if len(res) < 2 || res[0].Kind == RESPError || res[0].Str == "none" {
		return nil, nil
	}
	return &KeySummary{Key: key, Type: res[0].Str, TTL: res[1].Int}, nil
}

// containsPattern is the glob for names with text in them. Redis compares bytes, so only ASCII letters
// can be given in both cases.
func containsPattern(text string) string {
	var b strings.Builder
	b.WriteByte('*')
	for i := 0; i < len(text); i++ {
		switch c := text[i]; {
		case 'a' <= c|0x20 && c|0x20 <= 'z':
			b.Write([]byte{'[', c | 0x20, c &^ 0x20, ']'})
		case strings.IndexByte(`?[]\`, c) >= 0:
			b.Write([]byte{'\\', c})
		default:
			b.WriteByte(c)
		}
	}
	b.WriteByte('*')
	return b.String()
}
