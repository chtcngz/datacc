package main

import (
	"bufio"
	"context"
	"fmt"
	"math/rand"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
)

// appResult is what the application that shares the database with datacc went through.
type appResult struct {
	tps, p50, p95, p99, max float64
	refused                 int     // new connections the server turned down
	lockWait                float64 // longest wait for a lock, in seconds
	dataccConns             int     // most connections datacc held
}

// app plays the live application with pgbench: 20 connections, rate transactions a second (0: as
// many as it can). Another connection is opened every 200 ms, as an application's pool would.
func app(seconds, rate int) appResult {
	dir, err := os.MkdirTemp("", "app")
	must(err)
	defer os.RemoveAll(dir)
	args := []string{"-h", "127.0.0.1", "-p", strconv.Itoa(cfg.pgPort), "-U", "app", "-n", "-c", "20", "-j", "2", "-M", "prepared",
		"-T", strconv.Itoa(seconds), "-l", "--log-prefix", filepath.Join(dir, "log")}
	if rate > 0 {
		args = append(args, "-R", strconv.Itoa(rate))
	}
	var res appResult
	ctx, cancel := context.WithCancel(context.Background())
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		for ctx.Err() == nil {
			c, err := pgx.Connect(ctx, pgURL("app", "perf"))
			if err == nil {
				_ = c.Close(context.Background())
			} else if strings.Contains(err.Error(), "53300") || strings.Contains(err.Error(), "remaining connection slots") {
				res.refused++
			}
			var wait float64
			if admin.QueryRow(ctx, `select coalesce(max(extract(epoch from clock_timestamp()-query_start)),0)::float8
				from pg_stat_activity where usename = 'app' and wait_event_type = 'Lock' and state = 'active'`).Scan(&wait) == nil {
				res.lockWait = max(res.lockWait, wait)
			}
			res.dataccConns = max(res.dataccConns, dataccConns())
			select {
			case <-ctx.Done():
			case <-time.After(200 * time.Millisecond):
			}
		}
	}()
	out, err := exec.Command("pgbench", append(args, "perf")...).CombinedOutput()
	cancel()
	wg.Wait()
	if err != nil {
		must(fmt.Errorf("pgbench: %v: %s", err, out))
	}
	logs, _ := filepath.Glob(filepath.Join(dir, "log*"))
	var ms []float64
	for _, name := range logs {
		f, err := os.Open(name)
		must(err)
		sc := bufio.NewScanner(f)
		for sc.Scan() {
			if p := strings.Fields(sc.Text()); len(p) > 2 {
				us, err := strconv.ParseFloat(p[2], 64)
				if err == nil {
					ms = append(ms, us/1000)
				}
			}
		}
		f.Close()
	}
	sort.Float64s(ms)
	res.tps = float64(len(ms)) / float64(seconds)
	res.p50, res.p95, res.p99, res.max = percentile(ms, 50), percentile(ms, 95), percentile(ms, 99), percentile(ms, 100)
	return res
}

// scenario is a use of datacc while the application runs. It works until ctx ends.
type scenario struct {
	name string
	run  func(ctx context.Context)
}

func repeat(users int, pause time.Duration, sql func() string, limit int) func(context.Context) {
	return func(ctx context.Context) {
		load(ctx, users, pause, func(ctx context.Context, w, i int) reply { return query(ctx, sql(), limit, nil) })
	}
}

func fixed(sql string) func() string { return func() string { return sql } }

func mainScenarios() []scenario {
	page := func(table string, maxPage int) func() string {
		return func() string {
			return fmt.Sprintf(`SELECT * FROM "public"."%s" LIMIT 501 OFFSET %d;`, table, rand.Intn(maxPage)*500)
		}
	}
	return []scenario{
		{"browse: 3 users, first pages", repeat(3, time.Second, page("big10", 20), 500)},
		{"deep pages: 3 users", repeat(3, time.Second, page("big10", 20000), 500)},
		{"heavy query: 3 users", repeat(3, 0, fixed("select name, count(*), sum(amount) from big10 group by name order by 3 desc"), 500)},
		{"no LIMIT: 3 users", repeat(3, 0, fixed("select * from big10"), 500)},
		{"count rows: 3 users", repeat(3, 0, fixed("select count(*) from big10"), 1)},
		{"50 queries at once", repeat(50, 0, fixed("select count(*) from big1 where note like '%z%'"), 500)},
		{"100 consoles opened", func(ctx context.Context) {
			var wg sync.WaitGroup
			for i := range 100 {
				wg.Add(1)
				go func() {
					defer wg.Done()
					query(ctx, "select 1", 1, obj{"consoleId": fmt.Sprintf("many%d", i)})
				}()
			}
			wg.Wait()
			<-ctx.Done()
			for i := range 100 {
				within(5*time.Second, "POST", fmt.Sprintf("/console/many%d/close", i), nil)
			}
		}},
		{"open transaction on 1 row", func(ctx context.Context) {
			query(ctx, "update pgbench_branches set filler = 'x' where bid = 1", 1, obj{"consoleId": "tx", "manualTx": true})
			<-ctx.Done()
			within(5*time.Second, "POST", "/console/tx/close", nil)
		}},
		{"ALTER behind open SELECT", func(ctx context.Context) {
			query(ctx, "select * from pgbench_accounts limit 1", 1, obj{"consoleId": "read", "manualTx": true})
			query(ctx, "alter table pgbench_accounts alter column filler set default ''", 1, obj{"consoleId": "alter"})
			within(5*time.Second, "POST", "/console/read/close", nil)
			within(5*time.Second, "POST", "/console/alter/close", nil)
		}},
		{"5 exports of 100k rows", func(ctx context.Context) {
			load(ctx, 5, 0, func(ctx context.Context, w, i int) reply {
				return call(ctx, "POST", "/export", obj{"sql": "select * from big10", "format": "csv", "limit": 100000})
			})
		}},
		{"import of 1M rows", func(ctx context.Context) {
			call(ctx, "POST", "/import", importBody("imported", 1000000, true))
			<-ctx.Done()
			_, _ = admin.Exec(context.Background(), "drop table if exists imported")
		}},
	}
}

// groupMain answers the main question: what does using datacc do to an application on the same,
// already loaded database?
func groupMain() {
	capacity := cfg.capacity
	if capacity == 0 {
		most := app(15, 0)
		record("main", "capacity", fields{"tps": most.tps, "p95": most.p95})
		capacity = int(most.tps)
	}
	for _, percent := range strings.Split(cfg.levels, ",") {
		level, err := strconv.Atoi(percent)
		must(err)
		rate := capacity * level / 100
		var baseP95 []float64
		results := map[string][]appResult{}
		scenarios := []scenario{{"baseline", func(context.Context) {}}}
		for _, sc := range mainScenarios() {
			if strings.Contains(sc.name, cfg.only) {
				scenarios = append(scenarios, sc)
			}
		}
		for range cfg.reps {
			for _, sc := range scenarios {
				s := start()
				ctx, cancel := context.WithTimeout(context.Background(), time.Duration(cfg.seconds-3)*time.Second)
				var wg sync.WaitGroup
				wg.Add(1)
				go func() {
					defer wg.Done()
					time.Sleep(2 * time.Second) // the application is at work first
					sc.run(ctx)
				}()
				r := app(cfg.seconds, rate)
				wg.Wait()
				cancel()
				s.stop()
				waitIdle()
				results[sc.name] = append(results[sc.name], r)
				if sc.name == "baseline" {
					baseP95 = append(baseP95, r.p95)
				}
			}
		}
		base := median(baseP95)
		for _, sc := range scenarios {
			pick := func(of func(appResult) float64) float64 {
				var v []float64
				for _, r := range results[sc.name] {
					v = append(v, of(r))
				}
				return median(v)
			}
			p95 := pick(func(r appResult) float64 { return r.p95 })
			record("main", fmt.Sprintf("%d%% %s", level, sc.name), fields{
				"tps": pick(func(r appResult) float64 { return r.tps }), "wantedTps": rate,
				"p50": pick(func(r appResult) float64 { return r.p50 }), "p95": p95,
				"p99": pick(func(r appResult) float64 { return r.p99 }), "max": pick(func(r appResult) float64 { return r.max }),
				"p95change%": (p95/base - 1) * 100, "p95runs": pick95(results[sc.name]), "refused": pick(func(r appResult) float64 { return float64(r.refused) }),
				"lockWaitS": pick(func(r appResult) float64 { return r.lockWait }), "dataccConns": pick(func(r appResult) float64 { return float64(r.dataccConns) }),
			})
		}
	}
}

func pick95(runs []appResult) string {
	v := make([]string, len(runs))
	for i, r := range runs {
		v[i] = strconv.FormatFloat(r.p95, 'f', 1, 64)
	}
	return strings.Join(v, "/")
}

// waitIdle waits until nothing of datacc or the application is left in PostgreSQL.
func waitIdle() {
	for range 100 {
		if adminInt("select count(*) from pg_stat_activity where usename in ('datacc','app')") == 0 {
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
}
