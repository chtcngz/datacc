# ccdb

Lightweight **PostgreSQL + Redis** web IDE packaged as a single `FROM scratch` Docker sidecar (**~11.5 MB**, strictly `< 20 MB`). Built for standalone use, subpath reverse proxies (`/explorer/<id>/`), and `iframe` embedding with cookie-less token authentication.

> **Supported engines:** PostgreSQL and Redis only (zero extra database drivers).

## Features

### PostgreSQL (DataGrip-Lite New UI)
- **Islands Dark & Light themes** (`?theme=dark|light` overrides `DEFAULT_THEME`).
- **Schema Explorer:** Database → Schema → Table/View → Column (color-coded type icons, PK/NN badges) & Indexes; search/filter; hover quick-open; right-click templates (`Open Data`, `SELECT columns`, `INSERT` / `UPDATE` / `DELETE` templates, `View DDL`, `Copy Quoted Name`).
- **SQL Console:** Multi-tab CodeMirror 6 editor with PostgreSQL highlighting and schema/table/column autocomplete, `Ctrl+Enter` / `Cmd+Enter` execution, query cancellation (`POST /api/query/{queryId}/cancel`), safe `Format SQL`, **`Explain`** (`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` visual plan tree), and in-memory **Query History**.
- **Data Editor Grid & Value Editor:** Virtualized TanStack Table with column resizing, sorting, quick filter, crosshair highlights, server-side pagination (`Prev`/`Next`), direct in-cell editing (`NULL`/`DEFAULT`/bool chips, top-right amber dirty triangle), right-docked **Value Editor** (`Format JSON`/`Minify`), atomic PK-based transactions (`POST /api/data/mutate` with `ROW_CONFLICT` protection and DML preview), row right-click SQL generators (`Copy Row as SQL INSERT/UPDATE/DELETE/JSON`), and streaming CSV/JSON/SQL-Insert export (`POST /api/export`).
- **Lossless Types:** Preserves `NULL` vs `""`, exact `NUMERIC`/`BIGINT`, `UUID`, `TIMESTAMPTZ`, `JSON`/`JSONB`, `ARRAY`, `BYTEA`.

### Redis (Pure-Go RESP2, Zero Extra Dependencies)
- **Key Explorer:** `SCAN`-based (never `KEYS *`) `:` namespace tree and flat view, DB index selector (`db0..dbN`), glob pattern filtering, color-coded type badges (`STR`, `HASH`, `LIST`, `SET`, `ZSET`, `STRM`), TTL pills, pagination (`Load More`), and right-click context menu.
- **Type-Specific Editors:** `STRING` (JSON auto-detect + `Format JSON`/`Minify`, `KEEPTTL` preservation), `HASH`, `LIST` (`LPUSH`/`RPUSH`/`LSET`/Lua-free index remove), `SET`, `ZSET`, `STREAM` (`XADD`/`XDEL`), inline **TTL editor**, inline **Rename key**, and `+ New Key` modal.
- **Redis Console & Server INFO:** Interactive `redis:db0>` CLI console with command history (`ArrowUp`/`ArrowDown`) and live `INFO` stats modal.

### Sidecar, ReverseProxy & Security
- **Cookie-less `AUTH_TOKEN`:** No `Set-Cookie`, `localStorage`, or `sessionStorage`. Reads `?token=...` once into memory, strips it via `history.replaceState`, and sends `X-Auth-Token`.
- **Subpath tolerant:** Relative `./assets/...` and `./api/...` paths; Go router normalizes prefix-preserving reverse proxy paths (`/explorer/<id>/api/...`).
- **Iframe-friendly:** Never sends `X-Frame-Options` or `CSP frame-ancestors 'none'`.
- **Graceful lifecycle:** Built-in `/ccdb -healthcheck` and clean `SIGTERM`/`SIGINT` shutdown (`CancelAll` → HTTP shutdown → close PG/Redis connections).

## Quick Start (Docker Compose)

```bash
docker compose up --build
```

Open `http://127.0.0.1:8080/`. Both PostgreSQL and Redis are auto-connected; switch between them from the left vertical rail.

## Standalone Docker Run

```bash
docker build -t ccdb:mvp .

docker run --rm -p 8080:8080 \
  -e PG_HOST=host.docker.internal \
  -e PG_PORT=5432 \
  -e PG_USER=postgres \
  -e PG_PASSWORD=secret \
  -e PG_DATABASE=postgres \
  -e PG_SSLMODE=disable \
  -e REDIS_HOST=host.docker.internal \
  -e REDIS_PORT=6379 \
  -e AUTH_TOKEN=change-me \
  -e DEFAULT_THEME=dark \
  ccdb:mvp
```

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `PG_HOST` | `""` | PostgreSQL host (if set, auto-connects on startup) |
| `PG_PORT` | `5432` | PostgreSQL port |
| `PG_USER` | `postgres` | PostgreSQL user |
| `PG_PASSWORD` | `""` | PostgreSQL password |
| `PG_DATABASE` | `postgres` | PostgreSQL database |
| `PG_SSLMODE` | `prefer` | `disable`, `allow`, `prefer`, `require`, `verify-ca`, `verify-full` |
| `REDIS_HOST` | `""` | Redis host (if set, auto-connects on startup) |
| `REDIS_PORT` | `6379` | Redis port |
| `REDIS_USERNAME` | `""` | Redis ACL username (optional) |
| `REDIS_PASSWORD` | `""` | Redis password (optional) |
| `REDIS_DB` | `0` | Initial Redis logical DB index |
| `REDIS_TLS` | `false` | Set `true`/`1` to enable TLS |
| `PORT` | `8080` | HTTP listen port (`LISTEN_ADDR` takes precedence) |
| `AUTH_TOKEN` | `""` | Optional bearer token enforced via `X-Auth-Token` / `?token=` |
| `DEFAULT_THEME` | `dark` | `dark` or `light` (`?theme=` URL param overrides) |

## Development

```bash
# Frontend
cd web
npm ci
npm run typecheck
npm run build

# Backend tests
go vet ./...
go test -race ./...
```

See [SPEC.md](SPEC.md) for the complete architecture and HTTP API contract.
