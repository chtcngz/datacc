package redis

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"net"
	"strconv"
	"strings"
	"sync"
	"testing"
)

type mockRedisServer struct {
	ln       net.Listener
	mu       sync.Mutex
	strings  map[string]string
	hashes   map[string]map[string]string
	lists    map[string][]string
	sets     map[string]map[string]bool
	zsets    map[string][]ZSetEntry
	ttls     map[string]int64
	authed   bool
	password string
	selected int
}

func startMockRedis(t *testing.T, password string) (*mockRedisServer, string, int) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen failed: %v", err)
	}
	ms := &mockRedisServer{
		ln:       ln,
		strings:  map[string]string{"app:name": "ccdb"},
		hashes:   map[string]map[string]string{"user:1": {"name": "Ada", "role": "admin"}},
		lists:    map[string][]string{"queue:jobs": {"job1", "job2"}},
		sets:     map[string]map[string]bool{"tags:go": {"fast": true, "typed": true}},
		zsets:    map[string][]ZSetEntry{"scores:top": {{Member: "ada", Score: "100"}}},
		ttls:     map[string]int64{"app:name": 120},
		password: password,
	}
	t.Cleanup(func() { _ = ln.Close() })
	go ms.serve()
	host, portStr, _ := net.SplitHostPort(ln.Addr().String())
	port, _ := strconv.Atoi(portStr)
	return ms, host, port
}

func (ms *mockRedisServer) serve() {
	for {
		c, err := ms.ln.Accept()
		if err != nil {
			return
		}
		go ms.handleConn(c)
	}
}

func (ms *mockRedisServer) handleConn(c net.Conn) {
	defer c.Close()
	r := bufio.NewReader(c)
	for {
		v, err := readValue(r)
		if err != nil || v.Kind != RESPArray || len(v.Array) == 0 {
			return
		}
		args := make([]string, len(v.Array))
		for i, a := range v.Array {
			args[i] = a.Str
		}
		resp := ms.dispatch(args)
		_, _ = c.Write([]byte(resp))
	}
}

func bulk(s string) string { return fmt.Sprintf("$%d\r\n%s\r\n", len(s), s) }

func (ms *mockRedisServer) keyTypeLocked(k string) string {
	if _, ok := ms.strings[k]; ok {
		return "string"
	}
	if _, ok := ms.hashes[k]; ok {
		return "hash"
	}
	if _, ok := ms.lists[k]; ok {
		return "list"
	}
	if _, ok := ms.sets[k]; ok {
		return "set"
	}
	if _, ok := ms.zsets[k]; ok {
		return "zset"
	}
	return "none"
}

func (ms *mockRedisServer) dispatch(args []string) string {
	ms.mu.Lock()
	defer ms.mu.Unlock()
	cmd := strings.ToUpper(args[0])
	switch cmd {
	case "AUTH":
		pw := args[len(args)-1]
		if pw != ms.password {
			return "-ERR invalid password\r\n"
		}
		ms.authed = true
		return "+OK\r\n"
	case "SELECT":
		n, _ := strconv.Atoi(args[1])
		ms.selected = n
		return "+OK\r\n"
	case "PING":
		return "+PONG\r\n"
	case "INFO":
		return bulk("redis_version:7.2.4\r\nused_memory_human:1.25M\r\n")
	case "CONFIG":
		return "*2\r\n" + bulk("databases") + bulk("16")
	case "DBSIZE":
		total := len(ms.strings) + len(ms.hashes) + len(ms.lists) + len(ms.sets) + len(ms.zsets)
		return fmt.Sprintf(":%d\r\n", total)
	case "SCAN":
		keys := make([]string, 0)
		for k := range ms.strings {
			keys = append(keys, k)
		}
		for k := range ms.hashes {
			keys = append(keys, k)
		}
		for k := range ms.lists {
			keys = append(keys, k)
		}
		for k := range ms.sets {
			keys = append(keys, k)
		}
		for k := range ms.zsets {
			keys = append(keys, k)
		}
		var b strings.Builder
		b.WriteString("*2\r\n")
		b.WriteString(bulk("0"))
		fmt.Fprintf(&b, "*%d\r\n", len(keys))
		for _, k := range keys {
			b.WriteString(bulk(k))
		}
		return b.String()
	case "TYPE":
		return "+" + ms.keyTypeLocked(args[1]) + "\r\n"
	case "TTL":
		if ttl, ok := ms.ttls[args[1]]; ok {
			return fmt.Sprintf(":%d\r\n", ttl)
		}
		if ms.keyTypeLocked(args[1]) == "none" {
			return ":-2\r\n"
		}
		return ":-1\r\n"
	case "OBJECT":
		return bulk("embstr")
	case "GET":
		if val, ok := ms.strings[args[1]]; ok {
			return bulk(val)
		}
		return "$-1\r\n"
	case "SET":
		ms.strings[args[1]] = args[2]
		keepTTL := false
		for i := 3; i < len(args); i++ {
			opt := strings.ToUpper(args[i])
			if opt == "KEEPTTL" {
				keepTTL = true
			} else if opt == "EX" && i+1 < len(args) {
				n, _ := strconv.ParseInt(args[i+1], 10, 64)
				ms.ttls[args[1]] = n
				i++
				keepTTL = true
			}
		}
		if !keepTTL {
			delete(ms.ttls, args[1])
		}
		return "+OK\r\n"
	case "EXPIRE":
		n, _ := strconv.ParseInt(args[2], 10, 64)
		ms.ttls[args[1]] = n
		return ":1\r\n"
	case "PERSIST":
		delete(ms.ttls, args[1])
		return ":1\r\n"
	case "DEL":
		var count int64
		for _, k := range args[1:] {
			if _, ok := ms.strings[k]; ok {
				delete(ms.strings, k)
				count++
			}
			delete(ms.hashes, k)
			delete(ms.lists, k)
			delete(ms.sets, k)
			delete(ms.zsets, k)
			delete(ms.ttls, k)
		}
		return fmt.Sprintf(":%d\r\n", count)
	case "HLEN":
		return fmt.Sprintf(":%d\r\n", len(ms.hashes[args[1]]))
	case "HSCAN":
		h := ms.hashes[args[1]]
		var b strings.Builder
		b.WriteString("*2\r\n" + bulk("0"))
		fmt.Fprintf(&b, "*%d\r\n", len(h)*2)
		for k, v := range h {
			b.WriteString(bulk(k) + bulk(v))
		}
		return b.String()
	case "HSET":
		if ms.hashes[args[1]] == nil {
			ms.hashes[args[1]] = map[string]string{}
		}
		ms.hashes[args[1]][args[2]] = args[3]
		return ":1\r\n"
	case "LLEN":
		return fmt.Sprintf(":%d\r\n", len(ms.lists[args[1]]))
	case "LRANGE":
		l := ms.lists[args[1]]
		var b strings.Builder
		fmt.Fprintf(&b, "*%d\r\n", len(l))
		for _, item := range l {
			b.WriteString(bulk(item))
		}
		return b.String()
	case "SCARD":
		return fmt.Sprintf(":%d\r\n", len(ms.sets[args[1]]))
	case "SSCAN":
		s := ms.sets[args[1]]
		var b strings.Builder
		b.WriteString("*2\r\n" + bulk("0"))
		fmt.Fprintf(&b, "*%d\r\n", len(s))
		for m := range s {
			b.WriteString(bulk(m))
		}
		return b.String()
	case "ZCARD":
		return fmt.Sprintf(":%d\r\n", len(ms.zsets[args[1]]))
	case "ZRANGE":
		z := ms.zsets[args[1]]
		var b strings.Builder
		fmt.Fprintf(&b, "*%d\r\n", len(z)*2)
		for _, e := range z {
			b.WriteString(bulk(e.Member) + bulk(e.Score))
		}
		return b.String()
	default:
		return "-ERR unknown command\r\n"
	}
}

func TestManagerLifecycleAndOperations(t *testing.T) {
	ctx := context.Background()

	// Disconnected manager returns ErrNotConnected.
	empty := NewManager(ctx, ConnectParams{})
	if empty.IsConnected() || empty.IsAutoConnected() {
		t.Fatalf("expected disconnected manager")
	}
	if _, err := empty.ScanKeys(ctx, "*", "0", 10); !errors.Is(err, ErrNotConnected) {
		t.Fatalf("expected ErrNotConnected, got %v", err)
	}

	_, host, port := startMockRedis(t, "secret")
	mgr := NewManager(ctx, ConnectParams{})
	defer mgr.Close()

	info, err := mgr.Connect(ctx, ConnectParams{
		Host:     host,
		Port:     port,
		Password: "secret",
		DB:       1,
	})
	if err != nil {
		t.Fatalf("Connect failed: %v", err)
	}
	if !info.Connected || info.ServerVersion != "7.2.4" || info.UsedMemoryHuman != "1.25M" || info.DB != 1 {
		t.Fatalf("unexpected SessionInfo: %+v", info)
	}

	keysResp, err := mgr.ScanKeys(ctx, "*", "0", 100)
	if err != nil {
		t.Fatalf("ScanKeys failed: %v", err)
	}
	if len(keysResp.Keys) != 5 || keysResp.HasMore {
		t.Fatalf("unexpected ScanKeys: %+v", keysResp)
	}

	// Inspect string
	strDet, err := mgr.GetKey(ctx, "app:name")
	if err != nil || strDet.Type != "string" || *strDet.StringValue != "ccdb" || strDet.TTL != 120 {
		t.Fatalf("unexpected string detail: %+v err=%v", strDet, err)
	}

	// Inspect hash
	hDet, err := mgr.GetKey(ctx, "user:1")
	if err != nil || hDet.Type != "hash" || len(hDet.HashEntries) != 2 {
		t.Fatalf("unexpected hash detail: %+v err=%v", hDet, err)
	}

	// Inspect missing key -> ErrKeyNotFound
	if _, err := mgr.GetKey(ctx, "does:not:exist"); !errors.Is(err, ErrKeyNotFound) {
		t.Fatalf("expected ErrKeyNotFound, got %v", err)
	}

	// Mutate string + TTL, then update value without TTL (must preserve TTL via KEEPTTL)
	ttl := int64(300)
	updated, err := mgr.MutateKey(ctx, MutateKeyRequest{
		Key:   "app:new",
		Type:  "string",
		Op:    "set",
		Value: "hello",
		TTL:   &ttl,
	})
	if err != nil || *updated.StringValue != "hello" || updated.TTL != 300 {
		t.Fatalf("unexpected MutateKey result: %+v err=%v", updated, err)
	}
	kept, err := mgr.MutateKey(ctx, MutateKeyRequest{
		Key:   "app:new",
		Type:  "string",
		Op:    "set",
		Value: "hello-updated",
	})
	if err != nil || *kept.StringValue != "hello-updated" || kept.TTL != 300 {
		t.Fatalf("expected KEEPTTL to preserve 300s TTL, got %+v err=%v", kept, err)
	}

	// Execute CLI command
	cmdRes, err := mgr.ExecuteCommand(ctx, "PING", nil)
	if err != nil || cmdRes.Formatted != "PONG" {
		t.Fatalf("unexpected ExecuteCommand: %+v err=%v", cmdRes, err)
	}

	// Delete key
	delCount, err := mgr.DeleteKeys(ctx, []string{"app:new"})
	if err != nil || delCount != 1 {
		t.Fatalf("unexpected DeleteKeys: %d err=%v", delCount, err)
	}
}
