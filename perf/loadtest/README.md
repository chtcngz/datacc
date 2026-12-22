# datacc load test

Puts a real `datacc` binary under load and measures it, and what it does to an application on the same database. Everything runs on `127.0.0.1`: the addresses are fixed in the code and only ports can be set, so a run cannot reach another server. The test writes to, locks and kills connections on its PostgreSQL and Redis, so give it servers of its own.

## Set up

1. PostgreSQL 16 and Redis on ports `55432` and `56379`, with `trust` authentication and `max_connections = 100`. Never use a server that holds data you need.
2. Fill them: `bash perf/loadtest/seed.sh` (about 3 GB, a minute).
3. Build datacc with its UI (`cd web && npm ci && npm run build`), then `go build -o /tmp/datacc ./cmd/server`.
4. `pgbench` must be on the `PATH`.

## Run

```bash
go build -o /tmp/loadtest ./perf/loadtest
/tmp/loadtest -datacc /tmp/datacc main                      # the effect on a loaded database
/tmp/loadtest -datacc /tmp/datacc connections paging query  # any groups, one after another
```

| Group | What it measures |
| --- | --- |
| `main`, `main-redis` | Latency, refused connections and lock waits of an application (`pgbench`, 50% and 90% of capacity) while datacc is used |
| `suspicions` | Behaviour that reading the code made doubtful |
| `connections` | Pool, consoles, a full server, abandoned requests |
| `paging` | Deep pages, page sizes, rows lost or repeated between pages |
| `query` | Memory of large results, large schemas, cancelling |
| `write` | Large saves, conflicts, locks, deadlocks |
| `transfer` | Export and import, slow and broken downloads |
| `redis` | Many users on the one connection, large keys, mass deletes |
| `resilience`, `soak` | Restarts, shutdown, and `-soak` (30 minutes) of mixed work |

The UI has a test of its own: start datacc on port 18080 against the same servers, then `node perf/loadtest/ui.cjs` (needs Playwright).

Measurements are printed and added to `-out` (JSON lines). `-cpu 2` pins datacc to a CPU and `-mem-cgroup <dir>` puts it in a cgroup with a memory limit, which the large results need to be meaningful. `-pg-restart <command>` adds the restart test.

The capacity that `main` measures changes from run to run. To compare two builds, give both the same with `-capacity <tps>`, a little below what the machine reaches, and take turns between them.
