// Command loadtest puts a datacc binary under load, together with the PostgreSQL and Redis servers
// behind it. Everything it talks to must be on 127.0.0.1: see README.md.
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"net/url"
	"os"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

type config struct {
	datacc    string // binary
	port      int
	pgPort    int
	redisPort int
	memCgroup string
	cpu       string
	out       string
	seconds   int
	reps      int
	soak      time.Duration
	only      string
	capacity  int
	levels    string
}

var (
	cfg   config
	admin *pgxpool.Pool // looks at PostgreSQL from the side, not through datacc
)

func main() {
	flag.StringVar(&cfg.datacc, "datacc", "", "datacc binary to test")
	flag.IntVar(&cfg.port, "port", 18080, "port datacc listens on")
	flag.IntVar(&cfg.pgPort, "pg-port", 55432, "port of the test PostgreSQL on 127.0.0.1")
	flag.IntVar(&cfg.redisPort, "redis-port", 56379, "port of the test Redis on 127.0.0.1")
	flag.StringVar(&cfg.memCgroup, "mem-cgroup", "", "cgroup directory datacc is put in, for its memory limit")
	flag.StringVar(&cfg.cpu, "cpu", "", "CPU list datacc is pinned to (taskset)")
	flag.StringVar(&cfg.out, "out", "results.jsonl", "file the measurements are added to")
	flag.IntVar(&cfg.seconds, "seconds", 20, "seconds of one step")
	flag.IntVar(&cfg.reps, "reps", 3, "repetitions of the main test")
	flag.IntVar(&cfg.capacity, "capacity", 0, "transactions a second to take as the application's capacity in main, so that two builds get the same load; 0 measures it")
	flag.StringVar(&cfg.levels, "levels", "50,90", "percents of the capacity to run main at")
	flag.StringVar(&cfg.only, "only", "", "steps of main and query to run: those whose name contains this (main always has its baseline)")
	flag.DurationVar(&cfg.soak, "soak", 30*time.Minute, "length of the soak test")
	flag.Parse()
	log.SetFlags(log.Ltime)

	groups := map[string]func(){
		"main": groupMain, "main-redis": groupMainRedis, "suspicions": groupSuspicions, "connections": groupConnections,
		"paging": groupPaging, "query": groupQuery, "write": groupWrite, "transfer": groupTransfer,
		"redis": groupRedis, "resilience": groupResilience, "soak": groupSoak,
	}
	if cfg.datacc == "" || flag.NArg() == 0 {
		names := make([]string, 0, len(groups))
		for n := range groups {
			names = append(names, n)
		}
		sort.Strings(names)
		log.Fatalf("usage: loadtest -datacc <binary> [flags] <group>...\ngroups: %s", strings.Join(names, ", "))
	}
	var err error
	admin, err = pgxpool.New(context.Background(), pgURL("postgres", "perf"))
	must(err)
	defer admin.Close()
	for _, name := range flag.Args() {
		g, ok := groups[name]
		if !ok {
			log.Fatalf("unknown group %q", name)
		}
		log.Printf("== %s", name)
		g()
	}
}

// pgURL is always on 127.0.0.1: the load must never reach another server.
func pgURL(user, database string) string {
	u := url.URL{Scheme: "postgres", User: url.User(user), Host: fmt.Sprintf("127.0.0.1:%d", cfg.pgPort), Path: "/" + database, RawQuery: "sslmode=disable"}
	return u.String()
}

type fields map[string]any

// record prints a measurement and adds it to the results file.
func record(group, name string, f fields) {
	keys := make([]string, 0, len(f))
	for k := range f {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var b strings.Builder
	for _, k := range keys {
		if v, ok := f[k].(float64); ok {
			f[k] = float64(int64(v*10+0.5)) / 10
		}
		fmt.Fprintf(&b, " %s=%v", k, f[k])
	}
	log.Printf("%-12s %-34s%s", group, name, b.String())
	line, err := json.Marshal(map[string]any{"group": group, "name": name, "values": f})
	must(err)
	file, err := os.OpenFile(cfg.out, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	must(err)
	defer file.Close()
	_, err = file.Write(append(line, '\n'))
	must(err)
}

func must(err error) {
	if err != nil {
		log.Fatal(err)
	}
}

// percentile returns the p-th percentile (0-100) of sorted values, 0 if there are none.
func percentile(sorted []float64, p float64) float64 {
	if len(sorted) == 0 {
		return 0
	}
	i := int(p/100*float64(len(sorted))+0.5) - 1
	return sorted[max(0, min(i, len(sorted)-1))]
}

func median(v []float64) float64 {
	s := append([]float64(nil), v...)
	sort.Float64s(s)
	return percentile(s, 50)
}

func adminInt(sql string, args ...any) int {
	var n int
	if err := admin.QueryRow(context.Background(), sql, args...).Scan(&n); err != nil {
		return -1
	}
	return n
}

func dataccConns() int {
	return adminInt("select count(*) from pg_stat_activity where usename = 'datacc'")
}
