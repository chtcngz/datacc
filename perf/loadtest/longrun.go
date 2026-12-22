package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"math/rand"
	"os/exec"
	"strings"
	"time"
)

var pgRestart = flag.String("pg-restart", "", "shell command that restarts the test PostgreSQL")

func groupResilience() {
	const g = "resilience"
	recovery := func(name, path string, body obj, breakIt func()) {
		s := start()
		within(5*time.Second, "POST", path, body)
		ctx, cancel := context.WithCancel(context.Background())
		var last time.Time // of a failure
		done := make(chan *stats)
		begin := time.Now()
		go func() {
			done <- load(ctx, 5, 20*time.Millisecond, func(ctx context.Context, w, i int) reply {
				r := call(ctx, "POST", path, body)
				if w == 0 && !r.ok() && ctx.Err() == nil {
					last = time.Now()
				}
				return r
			})
		}()
		time.Sleep(2 * time.Second)
		broke := time.Now()
		breakIt()
		took := time.Since(broke)
		time.Sleep(8 * time.Second)
		cancel()
		st := <-done
		f := st.fields()
		f["breakTookMs"] = float64(took.Milliseconds())
		if last.After(begin) {
			f["lastErrorAfterBreakMs"] = float64(last.Sub(broke).Milliseconds())
		}
		record(g, name, s.add(f))
		s.stop()
	}
	pg, redis := obj{"sql": "select 1"}, obj{"command": "PING"}
	recovery("PostgreSQL connections killed", "/query", pg, func() {
		_, _ = admin.Exec(context.Background(), "select pg_terminate_backend(pid) from pg_stat_activity where usename='datacc'")
	})
	if *pgRestart == "" {
		log.Print(errNoRestart)
	} else {
		recovery("PostgreSQL restarted", "/query", pg, func() {
			if out, err := exec.Command("sh", "-c", *pgRestart).CombinedOutput(); err != nil {
				must(fmt.Errorf("restart: %v: %s", err, out))
			}
		})
	}
	recovery("Redis connections killed", "/redis/command", redis, func() {
		c := dialRedis()
		_, _ = c.do("CLIENT", "KILL", "TYPE", "normal")
		c.c.Close()
	})

	s := start()
	ctx, cancel := context.WithCancel(context.Background())
	go load(ctx, 20, 0, func(ctx context.Context, w, i int) reply {
		return query(ctx, "select count(*) from big10", 1, nil)
	})
	time.Sleep(2 * time.Second)
	took := s.stop()
	cancel()
	waitIdle()
	record(g, "SIGTERM during 20 queries", fields{"seconds": took.Seconds(), "clean": strings.Contains(s.log.String(), "shutdown complete")})
}

// groupSoak keeps mixed work going for long and looks for what only grows.
func groupSoak() {
	const g = "soak"
	fresh := start().goroutines()
	_, err := admin.Exec(context.Background(), "truncate edit; insert into edit select g, 'old' from generate_series(1,100000) g")
	must(err)
	s := start()
	ctx, cancel := context.WithTimeout(context.Background(), cfg.soak)
	defer cancel()
	go func() {
		for n := 0; ctx.Err() == nil; n++ {
			now, peak := s.memory()
			record(g, "sample", fields{"minute": float64(n) / 2, "rssMB": now, "peakMB": peak, "files": s.openFiles(), "connections": dataccConns(), "alive": s.alive()})
			select {
			case <-ctx.Done():
			case <-time.After(30 * time.Second):
			}
		}
	}()
	f := load(ctx, 12, 100*time.Millisecond, func(ctx context.Context, w, i int) reply {
		switch rand.Intn(10) {
		case 0:
			return call(ctx, "GET", "/schema", nil)
		case 1:
			return call(ctx, "POST", "/export", obj{"sql": "select * from big10 limit 20000", "format": "csv"})
		case 2:
			return call(ctx, "POST", "/data/mutate", obj{"schema": "public", "table": "edit", "updates": updates(w*1000+1, 20, fmt.Sprint(i))})
		case 3:
			id := fmt.Sprintf("s%d-%d", w, i)
			r := query(ctx, "create temp table t(a int); select * from big1 limit 100", 500, obj{"consoleId": id})
			within(5*time.Second, "POST", "/console/"+id+"/close", nil)
			return r
		case 4:
			r, _, _ := scan(ctx, "*", "0", 500)
			return r
		case 5:
			return call(ctx, "GET", "/redis/key?key=big:hash", nil)
		case 6:
			c, stop := context.WithTimeout(ctx, 30*time.Millisecond) // a user who leaves
			defer stop()
			if r := query(c, "select pg_sleep(1)", 1, nil); r.err == nil {
				return r
			}
			return reply{status: 200}
		case 7:
			return query(ctx, "select 1", 1, obj{"database": fmt.Sprintf("side%d", rand.Intn(3)+1)})
		}
		return query(ctx, fmt.Sprintf("SELECT * FROM big10 LIMIT 501 OFFSET %d;", rand.Intn(100)*500), 500, nil)
	}).fields()
	if !s.alive() {
		record(g, "total", s.add(f))
		return
	}
	record(g, "total", s.add(f))
	// Unused connections to other databases close after 1 minute, those of the main one after 5.
	time.Sleep(6*time.Minute + 30*time.Second)
	now, _ := s.memory()
	conns, files := dataccConns(), s.openFiles()
	record(g, "6.5 minutes later", fields{"rssMB": now, "connections": conns, "files": files, "goroutines": s.goroutines(), "goroutinesFresh": fresh})
}
