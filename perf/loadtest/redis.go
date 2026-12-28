package main

import (
	"bufio"
	"cmp"
	"context"
	"fmt"
	"io"
	"net"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

// redisConn is a connection past datacc, to play the application and to check results.
type redisConn struct {
	c net.Conn
	r *bufio.Reader
}

func dialRedis() *redisConn {
	c, err := net.Dial("tcp", fmt.Sprintf("127.0.0.1:%d", cfg.redisPort))
	must(err)
	return &redisConn{c, bufio.NewReaderSize(c, 1<<16)}
}

// do returns the first line of the answer and skips the rest of a bulk string. Arrays are not read.
func (r *redisConn) do(args ...string) (string, error) {
	var b strings.Builder
	fmt.Fprintf(&b, "*%d\r\n", len(args))
	for _, a := range args {
		fmt.Fprintf(&b, "$%d\r\n%s\r\n", len(a), a)
	}
	if _, err := io.WriteString(r.c, b.String()); err != nil {
		return "", err
	}
	line, err := r.r.ReadString('\n')
	if err != nil {
		return "", err
	}
	line = strings.TrimSpace(line)
	if n, err := strconv.Atoi(strings.TrimPrefix(line, "$")); strings.HasPrefix(line, "$") && err == nil && n >= 0 {
		buf := make([]byte, n+2)
		_, err := io.ReadFull(r.r, buf)
		return string(buf[:n]), err
	}
	return line, nil
}

// redisApp plays the live application on Redis: 20 connections, a GET each millisecond.
func redisApp(ctx context.Context) *stats {
	conns := make([]*redisConn, 20)
	for i := range conns {
		conns[i] = dialRedis()
		defer conns[i].c.Close()
	}
	return load(ctx, len(conns), time.Millisecond, func(_ context.Context, w, i int) reply {
		begin := time.Now()
		n := (w*50021 + i*7919) % 1000000
		_, err := conns[w].do("GET", fmt.Sprintf("user:%d:%d", n%1000, n))
		return reply{status: 200, err: err, ms: since(begin)}
	})
}

func command(ctx context.Context, cmd string) reply {
	return call(ctx, "POST", "/redis/command", obj{"command": cmd})
}

func scan(ctx context.Context, pattern, cursor string, count int) (reply, []string, string) {
	r := call(ctx, "GET", fmt.Sprintf("/redis/keys?pattern=%s&cursor=%s&count=%d", url.QueryEscape(pattern), cursor, count), nil)
	var out struct {
		Cursor string
		Keys   []struct{ Key string }
	}
	r.into(&out)
	keys := make([]string, len(out.Keys))
	for i, k := range out.Keys {
		keys[i] = k.Key
	}
	return r, keys, out.Cursor
}

// seedKeys writes n keys under prefix.
func seedKeys(prefix string, n int) {
	r := dialRedis()
	defer r.c.Close()
	for from := 0; from < n; from += 50000 {
		_, err := r.do("EVAL", "for i=tonumber(ARGV[1]),tonumber(ARGV[2]) do redis.call('SET',ARGV[3]..i,'x') end return 1", "0",
			strconv.Itoa(from), strconv.Itoa(min(from+50000, n)-1), prefix)
		must(err)
	}
}

func groupMainRedis() {
	scenarios := []scenario{
		{"baseline", func(context.Context) {}},
		{"browse keys: 3 users", func(ctx context.Context) {
			load(ctx, 3, 500*time.Millisecond, func(ctx context.Context, w, i int) reply { r, _, _ := scan(ctx, "*", "0", 200); return r })
		}},
		{"rare filter to the end: 3 users", func(ctx context.Context) {
			cursors := []string{"0", "0", "0"}
			load(ctx, 3, 0, func(ctx context.Context, w, i int) reply {
				r, _, next := scan(ctx, "rare:*", cursors[w], 500)
				cursors[w] = next
				return r
			})
		}},
		{"memory analysis: 3 users", func(ctx context.Context) {
			cursors := []string{"0", "0", "0"}
			load(ctx, 3, 0, func(ctx context.Context, w, i int) reply {
				r := call(ctx, "GET", "/redis/memory?cursor="+cursors[w], nil)
				var out struct{ Cursor string }
				r.into(&out)
				cursors[w] = cmp.Or(out.Cursor, "0")
				return r
			})
		}},
		{"pub/sub: 3 users listen, 2000 messages a second", func(ctx context.Context) {
			for range 3 {
				go call(ctx, "POST", "/redis/pubsub/subscribe", obj{"channels": []string{"perf"}})
			}
			pub := dialRedis()
			defer pub.c.Close()
			load(ctx, 1, 10*time.Millisecond, func(context.Context, int, int) reply {
				begin := time.Now()
				_, err := pub.do("EVAL", "for i=1,20 do redis.call('PUBLISH','perf',string.rep('x',200)) end return 1", "0")
				return reply{status: 200, err: err, ms: since(begin)}
			})
		}},
		{"live commands while the application runs", func(ctx context.Context) {
			load(ctx, 1, 500*time.Millisecond, func(ctx context.Context, w, i int) reply {
				return call(ctx, "POST", "/redis/monitor", obj{"seconds": 10})
			})
		}},
		{"KEYS * in the console", func(ctx context.Context) {
			load(ctx, 1, time.Second, func(ctx context.Context, w, i int) reply { return command(ctx, "KEYS *") })
		}},
		{"open a 100 MB string", func(ctx context.Context) {
			load(ctx, 1, time.Second, func(ctx context.Context, w, i int) reply { return call(ctx, "GET", "/redis/key?key=big:string", nil) })
		}},
		{"regex delete of 100k keys", func(ctx context.Context) {
			call(ctx, "POST", "/redis/keys/delete-regex", obj{"regex": "^del:", "scanPattern": "del:*", "maxKeys": 100000})
		}},
		{"DEL of 100k keys in one command", func(ctx context.Context) {
			keys := make([]string, 100000)
			for i := range keys {
				keys[i] = fmt.Sprintf("del:%d", i)
			}
			call(ctx, "DELETE", "/redis/key", obj{"keys": keys})
		}},
	}
	for _, sc := range scenarios {
		seedKeys("del:", 100000)
		s := start()
		ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
		var wg sync.WaitGroup
		wg.Add(1)
		go func() { defer wg.Done(); time.Sleep(time.Second); sc.run(ctx) }()
		app := redisApp(ctx)
		wg.Wait()
		cancel()
		record("main-redis", sc.name, s.add(app.fields()))
		s.stop()
	}
}

func groupRedis() {
	s := start()
	for _, users := range []int{1, 5, 10, 25, 50} {
		var health *stats
		var wg sync.WaitGroup
		wg.Add(1)
		go func() {
			defer wg.Done()
			health = loadFor(8*time.Second, 1, 50*time.Millisecond, func(ctx context.Context, w, i int) reply { return call(ctx, "GET", "/health", nil) })
		}()
		f := loadFor(8*time.Second, users, 0, func(ctx context.Context, w, i int) reply {
			ctx = inWindow(ctx, window{fmt.Sprint("user", w), 0})
			switch i % 3 {
			case 0:
				r, _, _ := scan(ctx, "*", strconv.Itoa((w*977+i)*64), 200)
				return r
			case 1:
				return call(ctx, "GET", "/redis/key?key=big:hash", nil)
			}
			return command(ctx, "GET user:1:1")
		}).fields()
		wg.Wait()
		f["perSecond"] = float64(f["ok"].(int)) / 8
		f["healthP95"] = health.fields()["p95"]
		record("redis", fmt.Sprintf("%d users, mixed", users), s.add(f))
	}

	for _, count := range []int{200, 500} {
		begin, seen, pages, dup, cursor := time.Now(), map[string]bool{}, 0, 0, "0"
		for {
			r, keys, next := scan(context.Background(), "user:*", cursor, count)
			if !r.ok() {
				must(fmt.Errorf("scan: %s", r.code()))
			}
			pages++
			for _, k := range keys {
				if seen[k] {
					dup++
				}
				seen[k] = true
			}
			if cursor = next; cursor == "0" {
				break
			}
		}
		record("redis", fmt.Sprintf("list all keys, %d a page", count), fields{"keys": len(seen), "missing": 1000000 - len(seen), "duplicates": dup, "pages": pages, "seconds": since(begin) / 1000})
	}
	begin, pages, empty, found, cursor, first := time.Now(), 0, 0, 0, "0", 0
	for {
		_, keys, next := scan(context.Background(), "rare:*", cursor, 200)
		pages++
		if len(keys) == 0 {
			empty++
		} else if first == 0 {
			first = pages
		}
		found += len(keys)
		if cursor = next; cursor == "0" {
			break
		}
	}
	record("redis", "20 rare keys among 1M", fields{"pages": pages, "emptyPages": empty, "found": found, "firstHitPage": first, "seconds": since(begin) / 1000})
	s.stop()

	s = start()
	r := within(time.Minute, "GET", "/redis/key?key=big:string", nil)
	record("redis", "view a 100 MB string", s.add(fields{"ms": r.ms, "ok": r.ok(), "answerMB": float64(r.size) / (1 << 20)}))
	if s.alive() {
		record("redis", "4 views of a 100 MB string", s.add(loadFor(10*time.Second, 4, 0, func(ctx context.Context, w, i int) reply { return call(ctx, "GET", "/redis/key?key=big:string", nil) }).fields()))
	}
	s.stop()

	s = start()
	done := make(chan reply)
	go func() {
		done <- within(time.Minute, "POST", "/redis/keys/delete-regex", obj{"regex": "nothing-matches", "dryRun": true})
	}()
	time.Sleep(20 * time.Millisecond)
	other, health := within(time.Minute, "GET", "/redis/key?key=user:1:1", nil), within(time.Minute, "GET", "/health", nil)
	r = <-done
	record("redis", "regex scan of 250k keys", fields{"ms": r.ms, "otherUserMs": other.ms, "healthAfterMs": health.ms})

	seedKeys("del:", 100000)
	r = within(time.Minute, "POST", "/redis/keys/delete-regex", obj{"regex": "^del:", "scanPattern": "del:*", "maxKeys": 100000})
	var del struct{ DeletedCount, ScannedCount int }
	r.into(&del)
	record("redis", "regex delete of 100k keys", fields{"ms": r.ms, "deleted": del.DeletedCount, "error": errCode(r)})

	// Two users, each in a database of their own.
	var wg sync.WaitGroup
	for u := 1; u <= 2; u++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			user := window{fmt.Sprint("user", u), u}
			for i := range 200 {
				user.within(5*time.Second, "POST", "/redis/db", obj{"db": u})
				user.within(5*time.Second, "PUT", "/redis/key", obj{"key": fmt.Sprintf("two:%d:%d", u, i), "type": "string", "op": "set", "value": "x"})
			}
		}()
	}
	wg.Wait()
	wrong := 0
	c := dialRedis()
	defer c.c.Close()
	for u := 1; u <= 2; u++ {
		_, _ = c.do("SELECT", strconv.Itoa(3-u))
		for i := range 200 {
			if v, _ := c.do("EXISTS", fmt.Sprintf("two:%d:%d", u, i)); v == ":1" {
				wrong++
			}
		}
	}
	for u := 1; u <= 2; u++ {
		_, _ = c.do("SELECT", strconv.Itoa(u))
		_, _ = c.do("FLUSHDB")
	}
	record("redis", "2 users in different databases", fields{"writes": 400, "inWrongDatabase": wrong})
	s.stop()
}

func errCode(r reply) string {
	if r.ok() {
		return ""
	}
	return r.code()
}
