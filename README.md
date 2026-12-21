<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/brand/datacc-wordmark-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./assets/brand/datacc-wordmark-light.svg" />
    <img alt="datacc — PostgreSQL & Redis Web IDE Sidecar" src="./assets/brand/datacc-wordmark-dark.svg" width="420" />
  </picture>
</p>

<p align="center">
  Lightweight <strong>PostgreSQL + Redis</strong> web IDE packaged as a single <code>FROM scratch</code> Docker sidecar (<strong>~11.5 MB</strong>, strictly <code>&lt; 20 MB</code>).<br />
  Built for standalone use, prefix-preserving subpath reverse proxies (<code>/explorer/&lt;id&gt;/</code>), and <code>iframe</code> embedding with cookie-less token auth.
</p>

---

## Features

### PostgreSQL (DataGrip-Lite New UI)
- **Islands Dark & Light themes** (`?theme=dark|light` overrides `DEFAULT_THEME`).
- **Schema Explorer:** Database → Schema → Table/View → Column (color-coded type icons, PK/NN badges) & Indexes; search/filter; hover quick-open; right-click templates (`Open Data`, `SELECT columns`, `INSERT` / `UPDATE` / `DELETE` templates, `View DDL`, `Copy Quoted Name`).
- **SQL Console:** Multi-tab CodeMirror 6 editor with PostgreSQL highlighting and schema/table/column autocomplete, `Ctrl+Enter` / `Cmd+Enter` execution, query cancellation, safe `Format SQL`, **`Explain`** (`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` visual plan tree), and in-memory **Query History**.
- **Data Editor Grid & Value Editor:** Virtualized TanStack Table with column resizing, sorting, quick filter, crosshair highlights, server-side pagination (`Prev`/`Next`), direct in-cell editing (`NULL`/`DEFAULT`/bool chips, top-right amber dirty triangle), right-docked **Value Editor** (`Format JSON`/`Minify`), atomic PK-based transactions (`ROW_CONFLICT` protection & DML preview), row right-click SQL generators (`Copy Row as SQL INSERT/UPDATE/DELETE/JSON`), and streaming CSV/JSON/SQL-Insert export.
- **Lossless Types:** Preserves `NULL` vs `""`, exact `NUMERIC`/`BIGINT`, `UUID`, `TIMESTAMPTZ`, `JSON`/`JSONB`, `ARRAY`, `BYTEA`.

### Redis (Pure-Go RESP2, Zero Extra Dependencies)
- **Key Explorer:** `SCAN`-based (never `KEYS *`) `:` namespace tree and flat view, DB selector (`db0..dbN`), glob pattern filtering, color-coded type badges (`STR`, `HASH`, `LIST`, `SET`, `ZSET`, `STRM`), TTL pills, `Load More`, and right-click context menu.
- **Type-Specific Editors:** `STRING` (JSON auto-detect + `Format JSON`/`Minify`, `KEEPTTL` preservation), `HASH`, `LIST` (`LPUSH`/`RPUSH`/`LSET`/Lua-free index remove), `SET`, `ZSET`, `STREAM` (`XADD`/`XDEL`), inline **TTL editor**, inline **Rename key**, and `+ New Key` modal.
- **Redis Console & Server INFO:** Interactive `redis:db0>` CLI console with command history (`ArrowUp`/`ArrowDown`) and live `INFO` stats modal.

### Sidecar, ReverseProxy & Security
- **Cookie-less `AUTH_TOKEN`:** No `Set-Cookie`, `localStorage`, or `sessionStorage`. Reads `?token=...` once into memory, strips it via `history.replaceState`, and sends `X-Auth-Token`.
- **Subpath tolerant:** Relative `./assets/...` and `./api/...` paths; Go router normalizes prefix-preserving reverse proxy paths (`/explorer/<id>/api/...`).
- **Iframe-friendly:** Never sends `X-Frame-Options` or `CSP frame-ancestors 'none'`.
- **Graceful lifecycle:** Built-in `/datacc -healthcheck` and clean `SIGTERM`/`SIGINT` shutdown (`CancelAll` → HTTP shutdown → close PG/Redis connections).

> **Supported engines:** PostgreSQL and Redis only.

---

## Quick Start

### Pull & Run from Docker Hub

```bash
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
  getccapps/datacc:latest
```

### Docker Compose Demo Stack

```bash
docker compose up --build
```

Open `http://127.0.0.1:8080/`. Both PostgreSQL and Redis auto-connect; switch between them from the left vertical rail.

---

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

---

## Automated Docker Hub Releases

Pushing a semver tag (`vX.Y.Z`) automatically runs [`.github/workflows/release.yml`](.github/workflows/release.yml):
1. Runs frontend `typecheck` + `build` and Go `vet` + `test -race`.
2. Verifies the `FROM scratch` image stays `< 20 MB` (`20971520` bytes).
3. Builds and pushes multi-arch (`linux/amd64`, `linux/arm64`) tags (`X.Y.Z`, `X.Y`, `X`, `latest`) to **`getccapps/datacc`**.
4. Syncs `README.md` to Docker Hub and creates a GitHub Release.

Required GitHub repository secrets:
- `DOCKERHUB_USERNAME` (defaults to `getccapps` if omitted)
- `DOCKERHUB_TOKEN` (Docker Hub Personal Access Token with Read & Write scope)

```bash
git tag -a v0.5.1 -m "datacc v0.5.1"
git push origin main --tags
```

---

## Brand Assets

Vector sources live in [`assets/brand/`](assets/brand/) and raster exports in [`assets/brand/png/`](assets/brand/png/):

| File | Size | Usage |
|---|---|---|
| `assets/brand/png/datacc-icon-512.png` | `512×512` | Docker Hub repository logo |
| `assets/brand/png/datacc-icon-1024.png` | `1024×1024` | App Store / high-DPI icon |
| `assets/brand/png/datacc-icon-256.png` / `128` / `64` | `256`/`128`/`64` | Desktop & toolbar icons |
| `assets/brand/png/datacc-icon-light-512.png` | `512×512` | Light-background icon variant |
| `assets/brand/png/datacc-social-preview-1280x640.png` | `1280×640` | GitHub social preview / banner |
| `assets/brand/datacc-wordmark-dark.svg` / `light.svg` | `460×112` | README & docs header |
| `assets/brand/datacc-icon-mono.svg` | `512×512` | Monochrome `currentColor` icon |
| `web/public/favicon.svg` | `64×64` | Browser favicon (`./favicon.svg`) |

---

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
