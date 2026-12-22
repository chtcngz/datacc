package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os/exec"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
)

// openExport starts an export and reads only its first bytes, like a slow download.
func openExport(ctx context.Context, sql, format string) *http.Response {
	body := strings.NewReader(fmt.Sprintf(`{"sql":%q,"format":%q,"limit":100000}`, sql, format))
	req, err := http.NewRequestWithContext(ctx, "POST", fmt.Sprintf("http://127.0.0.1:%d/api/export", cfg.port), body)
	must(err)
	resp, err := client.Do(req)
	must(err)
	_, _ = io.ReadFull(resp.Body, make([]byte, 1000))
	return resp
}

func busy(n int, seconds float64, ids bool) *sync.WaitGroup {
	var wg sync.WaitGroup
	for i := range n {
		wg.Add(1)
		go func() {
			defer wg.Done()
			extra := obj{}
			if ids {
				extra["queryId"] = fmt.Sprintf("busy%d", i)
			}
			q(fmt.Sprintf("select pg_sleep(%f)", seconds), 1, extra)
		}()
	}
	time.Sleep(400 * time.Millisecond)
	return &wg
}

func groupSuspicions() {
	const g = "suspicions"
	s := start()
	go within(30*time.Second, "POST", "/redis/command", obj{"command": "BLPOP no-such-list 0"})
	time.Sleep(200 * time.Millisecond)
	check := exec.Command(cfg.datacc, "-healthcheck")
	check.Env = []string{fmt.Sprintf("PORT=%d", cfg.port)}
	checkErr := check.Run()
	health := within(30*time.Second, "GET", "/health", nil)
	record(g, "1 health during BLPOP", fields{"healthMs": health.ms, "healthcheckFailed": checkErr != nil})

	resp := openExport(context.Background(), "select * from big10 limit 100000", "csv")
	_, _ = admin.Exec(context.Background(), "select pg_terminate_backend(pid) from pg_stat_activity where usename='datacc' and query like '%big10%'")
	rest, err := io.ReadAll(resp.Body)
	resp.Body.Close()
	record(g, "2 export cut off by the server", fields{"status": resp.StatusCode, "clientSeesError": err != nil, "rows": strings.Count(string(rest), "\n"), "wantedRows": 100000})

	ctx, cancel := context.WithCancel(context.Background())
	resp = openExport(ctx, "select * from big10 limit 100000", "csv")
	conn := within(15*time.Second, "POST", "/session/connect", obj{"host": "127.0.0.1", "port": cfg.pgPort, "user": "datacc", "database": "perf", "sslMode": "disable"})
	record(g, "3a connect during a slow export", fields{"ms": conn.ms, "result": orOK(conn)})
	cancel()
	resp.Body.Close()
	time.Sleep(time.Second)
	resp = openExport(context.Background(), "select * from big10 limit 100000", "csv")
	record(g, "3b SIGTERM during a slow export", fields{"seconds": s.stop().Seconds(), "gaveUpAt": 60})
	resp.Body.Close()

	s = start()
	wg := busy(10, 6, true)
	eleventh := make(chan reply)
	go func() { eleventh <- q("select 1", 1, obj{"queryId": "waiting"}) }()
	time.Sleep(300 * time.Millisecond)
	var c struct{ Cancelled bool }
	within(5*time.Second, "POST", "/query/waiting/cancel", nil).into(&c)
	r := <-eleventh
	wg.Wait()
	record(g, "4 cancel of a queued query", fields{"cancelled": c.Cancelled, "ranAnyway": r.ok(), "waitedMs": r.ms})

	userA, userB := window{"a", 1}, window{"b", 2}
	userA.within(5*time.Second, "POST", "/redis/db", obj{"db": 1})
	userB.within(5*time.Second, "POST", "/redis/db", obj{"db": 2})
	userA.within(5*time.Second, "PUT", "/redis/key", obj{"key": "of-user-a", "type": "string", "op": "set", "value": "x"})
	rc := dialRedis()
	_, _ = rc.do("SELECT", "2")
	in2, _ := rc.do("DEL", "of-user-a")
	record(g, "5 write after another user's switch", fields{"wentToOtherDatabase": in2 == ":1"})

	var a, b struct{ Window string }
	within(5*time.Second, "POST", "/workspace", nil).into(&a)
	within(5*time.Second, "POST", "/workspace", nil).into(&b)
	within(5*time.Second, "PUT", "/workspace?window="+a.Window, obj{"tabs": "window A"})
	within(5*time.Second, "PUT", "/workspace?window="+b.Window, obj{"tabs": "window B"})
	got := within(5*time.Second, "POST", "/workspace?window="+a.Window, nil)
	record(g, "6 two windows' open tabs", fields{"windowAKept": strings.Contains(string(got.body), "window A")})
	s.stop()
}

func orOK(r reply) string {
	if r.ok() {
		return "ok"
	}
	return r.code()
}

func groupConnections() {
	const g = "connections"
	s := start()
	for _, n := range []int{1, 5, 10, 11, 25, 50, 100} {
		stop := make(chan int)
		go func() {
			most := 0
			for {
				select {
				case stop <- most:
					return
				case <-time.After(100 * time.Millisecond):
					most = max(most, dataccConns())
				}
			}
		}()
		f := loadFor(8*time.Second, n, 0, func(ctx context.Context, w, i int) reply {
			return query(ctx, "select pg_sleep(0.05)", 1, nil)
		}).fields()
		f["perSecond"], f["connections"] = float64(f["ok"].(int))/8, <-stop
		record(g, fmt.Sprintf("%d queries of 50 ms at once", n), s.add(f))
	}
	wg := busy(10, 10, false)
	var small, schema, health reply
	var wg2 sync.WaitGroup
	for to, do := range map[*reply]func() reply{
		&small:  func() reply { return within(time.Minute, "POST", "/query", obj{"sql": "select 1"}) },
		&schema: func() reply { return within(time.Minute, "GET", "/schema", nil) },
		&health: func() reply { return within(time.Minute, "GET", "/health", nil) },
	} {
		wg2.Add(1)
		go func() { defer wg2.Done(); *to = do() }()
	}
	wg2.Wait()
	wg.Wait()
	record(g, "others while 10 slow queries run", fields{"select1Ms": small.ms, "schemaMs": schema.ms, "healthMs": health.ms})

	for _, n := range []int{10, 50, 100} {
		st := &stats{}
		var wg sync.WaitGroup
		for i := range n {
			wg.Add(1)
			go func() {
				defer wg.Done()
				st.add(q("select 1", 1, obj{"consoleId": fmt.Sprintf("c%d-%d", n, i)}))
			}()
		}
		wg.Wait()
		f := st.fields()
		f["connections"] = dataccConns()
		app, err := pgx.Connect(context.Background(), pgURL("app", "perf"))
		f["appCanConnect"] = err == nil
		if err == nil {
			_ = app.Close(context.Background())
		}
		plain := within(20*time.Second, "POST", "/query", obj{"sql": "select 1"})
		f["dataccPlainQuery"] = orOK(plain)
		for i := range n {
			within(5*time.Second, "POST", fmt.Sprintf("/console/c%d-%d/close", n, i), nil)
		}
		time.Sleep(time.Second)
		f["connectionsAfterClose"] = dataccConns()
		record(g, fmt.Sprintf("%d consoles", n), f)
	}
	s.stop()
	waitIdle()

	s = start()
	f := loadFor(10*time.Second, 100, 0, func(ctx context.Context, w, i int) reply {
		return query(ctx, "select pg_sleep(0.2)", 1, obj{"database": fmt.Sprintf("side%d", w%10+1)})
	}).fields()
	f["connections"] = dataccConns()
	record(g, "10 databases, 10 queries each", f)
	s.stop()
	waitIdle()

	// The application has taken all connections already.
	s = start()
	var held []*pgx.Conn
	for {
		c, err := pgx.Connect(context.Background(), pgURL("app", "perf"))
		if err != nil {
			break
		}
		held = append(held, c)
	}
	// datacc's role is a superuser, as its default is: use up the reserved ones as well.
	var reserved []*pgx.Conn
	for {
		c, err := pgx.Connect(context.Background(), pgURL("datacc", "perf"))
		if err != nil {
			break
		}
		reserved = append(reserved, c)
	}
	full := within(30*time.Second, "POST", "/query", obj{"sql": "select 1", "consoleId": "late"})
	for _, c := range append(held, reserved...) {
		_ = c.Close(context.Background())
	}
	time.Sleep(500 * time.Millisecond)
	again := within(30*time.Second, "POST", "/query", obj{"sql": "select 1", "consoleId": "late"})
	record(g, "server full", fields{"appHeld": len(held), "ms": full.ms, "answer": orOK(full), "afterwards": orOK(again)})

	// Requests that their users gave up on.
	files := s.openFiles()
	for range 20 {
		var wg sync.WaitGroup
		for range 20 {
			wg.Add(1)
			go func() {
				defer wg.Done()
				within(50*time.Millisecond, "POST", "/query", obj{"sql": "select pg_sleep(5)"})
			}()
		}
		wg.Wait()
	}
	time.Sleep(2 * time.Second)
	after := within(10*time.Second, "POST", "/query", obj{"sql": "select 1"})
	record(g, "400 abandoned queries", fields{"connections": dataccConns(), "stillRunning": adminInt("select count(*) from pg_stat_activity where usename='datacc' and state='active'"),
		"filesBefore": files, "filesAfter": s.openFiles(), "nextQuery": orOK(after)})
	s.stop()
}

func groupPaging() {
	const g = "paging"
	s := start()
	for _, t := range []struct {
		table string
		rows  int
	}{{"big1", 1000000}, {"big10", 10000000}} {
		for _, order := range []string{"", " ORDER BY id", " ORDER BY amount"} {
			for _, at := range []struct {
				name string
				page int
			}{{"first", 0}, {"middle", t.rows / 500 / 2}, {"last", t.rows/500 - 1}} {
				n := 7
				if order == " ORDER BY amount" {
					n = 3
				}
				st := &stats{}
				for range n {
					st.add(q(fmt.Sprintf("SELECT * FROM %s%s LIMIT 501 OFFSET %d;", t.table, order, at.page*500), 500, nil))
				}
				record(g, fmt.Sprintf("%s%s, %s page", t.table, strings.ToLower(order), at.name), st.fields())
			}
		}
	}
	for _, size := range []int{100, 500, 1000, 5000, 10000} {
		for _, users := range []int{1, 10} {
			f := loadFor(5*time.Second, users, 0, func(ctx context.Context, w, i int) reply {
				return query(ctx, fmt.Sprintf("SELECT * FROM big10 LIMIT %d OFFSET %d;", size+1, i%20*size), size, nil)
			}).fields()
			record(g, fmt.Sprintf("%d rows a page, %d users", size, users), s.add(f))
		}
	}
	for _, table := range []string{"big1", "big10"} {
		record(g, "count "+table, fields{"ms": q("SELECT count(*) FROM "+table, 1, nil).ms})
	}
	for _, order := range []string{"", " ORDER BY id"} {
		for _, writing := range []bool{false, true} {
			ctx, cancel := context.WithCancel(context.Background())
			var wg sync.WaitGroup
			if writing {
				wg.Add(1)
				go func() {
					defer wg.Done()
					for ctx.Err() == nil {
						_, _ = admin.Exec(ctx, "update pagemove set n = n + 1 where id in (select (random()*19999)::int + 1 from generate_series(1,200))")
						time.Sleep(20 * time.Millisecond)
					}
				}()
			}
			seen, dup := map[float64]bool{}, 0
			for page := range 40 {
				r := q(fmt.Sprintf("SELECT * FROM pagemove%s LIMIT 501 OFFSET %d;", order, page*500), 500, nil)
				var out struct{ Rows [][]any }
				r.into(&out)
				for _, row := range out.Rows {
					id := row[0].(float64)
					if seen[id] {
						dup++
					}
					seen[id] = true
				}
				time.Sleep(50 * time.Millisecond)
			}
			cancel()
			wg.Wait()
			record(g, fmt.Sprintf("walk 20k rows%s, writes=%v", strings.ToLower(order), writing), fields{"duplicates": dup, "missing": 20000 - len(seen)})
		}
	}
	s.stop()
}

func groupQuery() {
	const g = "query"
	fresh := func(name string, do func(s *server) fields) {
		if !strings.Contains(name, cfg.only) {
			return
		}
		s := start()
		f := s.add(do(s))
		record(g, name, f)
		s.stop()
		waitIdle()
	}
	for _, rows := range []int{500, 1000, 2500, 5000, 10000} {
		fresh(fmt.Sprintf("%d rows of 100 KB", rows), func(*server) fields {
			r := q("select * from wide", rows, nil)
			return fields{"ms": r.ms, "answerMB": float64(r.size) / (1 << 20), "result": orOK(r)}
		})
	}
	fresh("10k rows of 8 KB jsonb", func(*server) fields {
		r := q("select * from docs", 10000, nil)
		return fields{"ms": r.ms, "answerMB": float64(r.size) / (1 << 20), "result": orOK(r)}
	})
	fresh("100 results of 10k rows", func(*server) fields {
		r := q(strings.Repeat("select * from big10 limit 10000;", 100), 10000, nil)
		return fields{"ms": r.ms, "answerMB": float64(r.size) / (1 << 20), "result": orOK(r)}
	})
	fresh("10 users, 10k rows each", func(*server) fields {
		return loadFor(8*time.Second, 10, 0, func(ctx context.Context, w, i int) reply {
			return query(ctx, "select * from big10 limit 10001", 10000, nil)
		}).fields()
	})
	fresh("10M rows: LIMIT in SQL or not", func(*server) fields {
		with, without := q("select * from big10 limit 500", 500, nil), q("select * from big10", 500, nil)
		return fields{"withLimitMs": with.ms, "withoutLimitMs": without.ms}
	})
	fresh("schema of 5000 tables", func(*server) fields {
		q("select 1", 1, obj{"database": "many"})
		st := &stats{}
		for range 5 {
			st.add(within(time.Minute, "GET", "/schema?database=many", nil))
		}
		f := st.fields()
		f["answerMB"] = float64(st.bytes) / 5 / (1 << 20)
		return f
	})
	fresh("schema of 5000 tables, 10 users", func(*server) fields {
		return loadFor(10*time.Second, 10, 0, func(ctx context.Context, w, i int) reply { return call(ctx, "GET", "/schema?database=many", nil) }).fields()
	})
	for name, sql := range map[string]string{
		"cancel a sort":                   "select name, count(*) from big10 group by name order by 2",
		"cancel while rows are discarded": "select * from big10 a, big10 b",
	} {
		for _, console := range []bool{false, true} {
			fresh(fmt.Sprintf("%s, console=%v", name, console), func(*server) fields {
				extra := obj{"queryId": "x"}
				if console {
					extra["consoleId"] = "x"
				}
				done := make(chan reply)
				go func() { done <- q(sql, 500, extra) }()
				time.Sleep(1500 * time.Millisecond)
				begin := time.Now()
				within(5*time.Second, "POST", "/query/x/cancel", nil)
				r := <-done
				return fields{"endedAfterMs": since(begin), "answer": r.code()}
			})
		}
	}
	fresh("user leaves during a sort", func(*server) fields {
		within(1500*time.Millisecond, "POST", "/query", obj{"sql": "select name, count(*) from big10 group by name order by 2"})
		begin := time.Now()
		for adminInt("select count(*) from pg_stat_activity where usename='datacc' and state='active'") > 0 && time.Since(begin) < 30*time.Second {
			time.Sleep(20 * time.Millisecond)
		}
		return fields{"serverStoppedAfterMs": since(begin)}
	})
}

func updates(from, n int, val string) []obj {
	out := make([]obj, n)
	for i := range out {
		out[i] = obj{"pk": obj{"id": from + i}, "changes": obj{"val": val}}
	}
	return out
}

func mutate(d time.Duration, body obj) reply {
	body["schema"], body["table"] = "public", "edit"
	return within(d, "POST", "/data/mutate", body)
}

func groupWrite() {
	const g = "write"
	ctx := context.Background()
	reset := func() {
		_, err := admin.Exec(ctx, "truncate edit; insert into edit select g, 'old' from generate_series(1,100000) g")
		must(err)
	}
	reset()
	s := start()
	for _, n := range []int{1, 100, 1000, 10000} {
		st := &stats{}
		for i := range 5 {
			st.add(mutate(time.Minute, obj{"updates": updates(1, n, fmt.Sprint("v", i))}))
		}
		f := st.fields()
		f["changed"] = adminInt("select count(*) from edit where val='v4'")
		record(g, fmt.Sprintf("save %d edits", n), f)
	}
	reset()
	bad := append(updates(1, 999, "half"), obj{"pk": obj{"id": 999999}, "changes": obj{"val": "x"}})
	r := mutate(time.Minute, obj{"updates": bad})
	record(g, "1000 edits, the last row is gone", fields{"answer": r.code(), "halfWritten": adminInt("select count(*) from edit where val='half'")})

	f := loadFor(8*time.Second, 50, 0, func(ctx context.Context, w, i int) reply {
		return call(ctx, "POST", "/data/mutate", obj{"schema": "public", "table": "edit", "updates": updates(5, 1, fmt.Sprint(w, "-", i))})
	}).fields()
	record(g, "50 users save the same row", f)
	f = loadFor(8*time.Second, 50, 0, func(ctx context.Context, w, i int) reply {
		return call(ctx, "POST", "/data/mutate", obj{"schema": "public", "table": "edit", "updates": updates(1000+w*100, 10, "y")})
	}).fields()
	f["perSecond"] = float64(f["ok"].(int)) / 8
	record(g, "50 users save 10 rows of their own", f)

	st := &stats{}
	var wg sync.WaitGroup
	for w := range 2 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for range 20 {
				up := updates(20000, 500, fmt.Sprint("d", w))
				if w == 1 {
					for i, j := 0, len(up)-1; i < j; i, j = i+1, j-1 {
						up[i], up[j] = up[j], up[i]
					}
				}
				st.add(mutate(time.Minute, obj{"updates": up}))
			}
		}()
	}
	wg.Wait()
	record(g, "2 users, same rows, opposite order", st.fields())

	tx, err := admin.Begin(ctx)
	must(err)
	_, err = tx.Exec(ctx, "update edit set n=1 where id=7")
	must(err)
	r = mutate(15*time.Second, obj{"updates": updates(7, 1, "z")})
	_ = tx.Rollback(ctx)
	record(g, "save a row another program locks", fields{"answer": orOK(r), "waitedMs": r.ms, "gaveUpAtMs": 15000})

	q("update edit set n=2 where id=8", 1, obj{"consoleId": "a", "manualTx": true})
	locks := adminInt("select count(*) from pg_stat_activity where usename='datacc' and state='idle in transaction'")
	r = mutate(5*time.Second, obj{"updates": updates(8, 1, "z")})
	within(5*time.Second, "POST", "/console/a/close", nil)
	time.Sleep(500 * time.Millisecond)
	r2 := mutate(5*time.Second, obj{"updates": updates(8, 1, "z")})
	record(g, "open transaction of a console", fields{"idleInTransaction": locks, "otherSave": orOK(r), "afterTabClosed": orOK(r2)})
	s.stop()
}

// importBody is the request of an import: a JSON line, then rows as CSV.
func importBody(table string, rows int, create bool) io.Reader {
	head := fmt.Sprintf(`{"schema":"public","table":%q,"columns":["id","body"]`, table)
	if create {
		head += fmt.Sprintf(`,"createSql":"create table %s(id bigint, body text)"`, table)
	}
	pr, pw := io.Pipe()
	go func() {
		pad := strings.Repeat("abcdefghij", 10)
		var b strings.Builder
		b.WriteString(head + "}\n")
		for i := range rows {
			fmt.Fprintf(&b, "%d,%s\n", i, pad)
			if b.Len() > 1<<16 || i == rows-1 {
				if _, err := io.WriteString(pw, b.String()); err != nil {
					return
				}
				b.Reset()
			}
		}
		pw.Close()
	}()
	return pr
}

func groupTransfer() {
	const g = "transfer"
	for _, format := range []string{"csv", "json"} {
		s := start()
		r := within(time.Minute, "POST", "/export", obj{"sql": "select * from big10 limit 100000", "format": format, "limit": 100000})
		record(g, "export 100k rows as "+format, s.add(fields{"ms": r.ms, "answerMB": float64(r.size) / (1 << 20), "result": orOK(r)}))
		s.stop()
	}
	s := start()
	r := within(2*time.Minute, "POST", "/export", obj{"sql": "select * from big10", "format": "csv", "limit": 100000})
	record(g, "export 100k of 10M rows", s.add(fields{"ms": r.ms, "result": orOK(r), "rows": strings.Count(string(r.body), "\n") - 1}))
	r = within(2*time.Minute, "POST", "/export", obj{"sql": "select * from wide", "format": "csv", "limit": 100000})
	record(g, "export 1 GB of wide rows", s.add(fields{"ms": r.ms, "answerMB": float64(r.size) / (1 << 20), "result": orOK(r)}))
	s.stop()

	s = start()
	ctx, cancel := context.WithCancel(context.Background())
	var slow []*http.Response
	for range 10 {
		slow = append(slow, openExport(ctx, "select * from big10 limit 100000", "csv"))
	}
	r = within(15*time.Second, "POST", "/query", obj{"sql": "select 1"})
	record(g, "select 1 beside 10 slow downloads", fields{"answer": orOK(r), "ms": r.ms, "gaveUpAtMs": 15000})
	cancel()
	for _, resp := range slow {
		resp.Body.Close()
	}
	time.Sleep(time.Second)
	r = within(15*time.Second, "POST", "/query", obj{"sql": "select 1"})
	record(g, "after the downloads were cut", fields{"answer": orOK(r), "connections": dataccConns()})
	s.stop()

	drop := func() { _, _ = admin.Exec(context.Background(), "drop table if exists imported") }
	const rowBytes = 109 // about: 100 of text, a number, 2 separators
	for name, mb := range map[string]int{"import 200 MB": 200, "import 1000 MB": 1000, "import over 1 GiB": 1100} {
		drop()
		s := start()
		r := within(5*time.Minute, "POST", "/import", importBody("imported", mb*1000000/rowBytes, true))
		record(g, name, s.add(fields{"seconds": r.ms / 1000, "result": orOK(r), "rows": adminInt("select count(*) from imported")}))
		s.stop()
	}
	drop()
	s = start()
	_, _ = admin.Exec(context.Background(), "create table imported(id bigint, body text)")
	r = within(time.Second, "POST", "/import", importBody("imported", 5000000, false))
	time.Sleep(time.Second)
	record(g, "import cut off after 1 s", fields{"answer": orOK(r), "rows": adminInt("select count(*) from imported"),
		"locksLeft": adminInt("select count(*) from pg_locks where relation='imported'::regclass")})
	drop()
	s.stop()
}

var errNoRestart = errors.New("set -pg-restart to a command that restarts the test PostgreSQL")
