package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

var client = &http.Client{Transport: &http.Transport{MaxIdleConnsPerHost: 500}}

type obj = map[string]any

type reply struct {
	status int
	body   []byte
	size   int64
	ms     float64
	err    error
}

func (r reply) ok() bool { return r.err == nil && r.status < 300 }

// code is the error code of the API, "timeout" or "transport".
func (r reply) code() string {
	if r.err != nil {
		if os.IsTimeout(r.err) || strings.Contains(r.err.Error(), "deadline") {
			return "timeout"
		}
		return "transport"
	}
	var e struct {
		Error struct{ Code, Message string }
	}
	_ = json.Unmarshal(r.body, &e)
	if e.Error.Code == "" {
		return strconv.Itoa(r.status)
	}
	return fmt.Sprintf("%d %s: %.90s", r.status, e.Error.Code, e.Error.Message)
}

func (r reply) into(v any) { _ = json.Unmarshal(r.body, v) }

// window is a browser window: each has its own Redis database and Redis console connection.
type window struct {
	id      string
	redisDB int
}

type windowKey struct{}

func inWindow(ctx context.Context, w window) context.Context {
	return context.WithValue(ctx, windowKey{}, w)
}

// call makes a request and reads the whole answer, keeping at most 32 MiB of it.
func call(ctx context.Context, method, path string, body any) reply {
	var rd io.Reader
	switch b := body.(type) {
	case nil:
	case io.Reader:
		rd = b
	default:
		data, err := json.Marshal(b)
		must(err)
		rd = bytes.NewReader(data)
	}
	start := time.Now()
	req, err := http.NewRequestWithContext(ctx, method, fmt.Sprintf("http://127.0.0.1:%d/api%s", cfg.port, path), rd)
	must(err)
	if w, ok := ctx.Value(windowKey{}).(window); ok {
		req.Header.Set("X-Window-Id", w.id)
		req.Header.Set("X-Redis-DB", strconv.Itoa(w.redisDB))
	}
	resp, err := client.Do(req)
	if err != nil {
		return reply{err: err, ms: since(start)}
	}
	defer resp.Body.Close()
	kept, err := io.ReadAll(io.LimitReader(resp.Body, 32<<20))
	rest := int64(0)
	if err == nil {
		rest, err = io.Copy(io.Discard, resp.Body)
	}
	return reply{status: resp.StatusCode, body: kept, size: int64(len(kept)) + rest, err: err, ms: since(start)}
}

func since(t time.Time) float64 { return float64(time.Since(t).Microseconds()) / 1000 }

func within(d time.Duration, method, path string, body any) reply {
	return window{}.within(d, method, path, body)
}

func (w window) within(d time.Duration, method, path string, body any) reply {
	ctx, cancel := context.WithTimeout(context.Background(), d)
	defer cancel()
	if w.id != "" {
		ctx = inWindow(ctx, w)
	}
	return call(ctx, method, path, body)
}

func query(ctx context.Context, sql string, limit int, extra obj) reply {
	body := obj{"sql": sql, "limit": limit}
	for k, v := range extra {
		body[k] = v
	}
	return call(ctx, "POST", "/query", body)
}

func q(sql string, limit int, extra obj) reply {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	return query(ctx, sql, limit, extra)
}

// stats collects replies of many workers.
type stats struct {
	mu    sync.Mutex
	ms    []float64
	bad   map[string]int
	bytes int64
}

func (s *stats) add(r reply) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.bytes += r.size
	if r.ok() {
		s.ms = append(s.ms, r.ms)
		return
	}
	if s.bad == nil {
		s.bad = map[string]int{}
	}
	s.bad[r.code()]++
}

func (s *stats) fields() fields {
	s.mu.Lock()
	defer s.mu.Unlock()
	sort.Float64s(s.ms)
	f := fields{"ok": len(s.ms), "p50": percentile(s.ms, 50), "p95": percentile(s.ms, 95), "p99": percentile(s.ms, 99), "max": percentile(s.ms, 100)}
	if len(s.bad) > 0 {
		f["errors"] = s.bad
	}
	return f
}

// load runs n workers until ctx ends; a request that ctx cuts off is not counted.
func load(ctx context.Context, n int, pause time.Duration, do func(ctx context.Context, worker, i int) reply) *stats {
	s := &stats{}
	var wg sync.WaitGroup
	for w := range n {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; ctx.Err() == nil; i++ {
				r := do(ctx, w, i)
				if ctx.Err() == nil {
					s.add(r)
				}
				select {
				case <-ctx.Done():
				case <-time.After(pause):
				}
			}
		}()
	}
	wg.Wait()
	return s
}

func loadFor(d time.Duration, n int, pause time.Duration, do func(ctx context.Context, worker, i int) reply) *stats {
	ctx, cancel := context.WithTimeout(context.Background(), d)
	defer cancel()
	return load(ctx, n, pause, do)
}

// server is a running datacc.
type server struct {
	cmd    *exec.Cmd
	log    *bytes.Buffer
	exited chan struct{}
}

func start() *server {
	script := `[ -n "$0" ] && echo $$ > "$0/cgroup.procs"; `
	args := []string{"exec", cfg.datacc}
	if cfg.cpu != "" {
		args = []string{"exec", "taskset", "-c", cfg.cpu, cfg.datacc}
	}
	s := &server{cmd: exec.Command("sh", "-c", script+strings.Join(args, " "), cfg.memCgroup), log: &bytes.Buffer{}, exited: make(chan struct{})}
	s.cmd.Env = append(os.Environ(),
		fmt.Sprintf("LISTEN_ADDR=127.0.0.1:%d", cfg.port),
		"PG_HOST=127.0.0.1", fmt.Sprintf("PG_PORT=%d", cfg.pgPort), "PG_USER=datacc", "PG_DATABASE=perf", "PG_SSLMODE=disable",
		"REDIS_HOST=127.0.0.1", fmt.Sprintf("REDIS_PORT=%d", cfg.redisPort))
	s.cmd.Stderr = s.log
	must(s.cmd.Start())
	go func() { _ = s.cmd.Wait(); close(s.exited) }()
	for range 100 {
		if within(time.Second, "GET", "/health", nil).ok() {
			return s
		}
		time.Sleep(50 * time.Millisecond)
	}
	must(fmt.Errorf("datacc did not start: %s", s.log))
	return nil
}

func (s *server) alive() bool {
	select {
	case <-s.exited:
		return false
	default:
		return true
	}
}

// stop ends datacc and returns how long that took.
func (s *server) stop() time.Duration {
	begin := time.Now()
	if s.alive() {
		_ = s.cmd.Process.Signal(syscall.SIGTERM)
	}
	select {
	case <-s.exited:
	case <-time.After(60 * time.Second):
		_ = s.cmd.Process.Kill()
		<-s.exited
	}
	client.CloseIdleConnections()
	return time.Since(begin)
}

// goroutines ends datacc with a dump of its goroutines and counts them.
func (s *server) goroutines() int {
	_ = s.cmd.Process.Signal(syscall.SIGQUIT)
	<-s.exited
	client.CloseIdleConnections()
	return strings.Count(s.log.String(), "\ngoroutine ")
}

// memory returns the resident memory now and at its highest, in MiB.
func (s *server) memory() (now, peak float64) {
	data, _ := os.ReadFile(fmt.Sprintf("/proc/%d/status", s.cmd.Process.Pid))
	for _, line := range strings.Split(string(data), "\n") {
		f := strings.Fields(line)
		if len(f) < 2 {
			continue
		}
		kb, _ := strconv.ParseFloat(f[1], 64)
		switch f[0] {
		case "VmRSS:":
			now = kb / 1024
		case "VmHWM:":
			peak = kb / 1024
		}
	}
	return now, peak
}

func (s *server) openFiles() int {
	files, _ := filepath.Glob(fmt.Sprintf("/proc/%d/fd/*", s.cmd.Process.Pid))
	return len(files)
}

// add puts the state of datacc into the fields of a measurement.
func (s *server) add(f fields) fields {
	select {
	case <-s.exited:
	case <-time.After(300 * time.Millisecond): // a killed process may take a moment to be gone
	}
	if !s.alive() {
		f["crashed"] = s.cmd.ProcessState.String()
		return f
	}
	_, f["peakMB"] = s.memory()
	return f
}
