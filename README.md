<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/chtcngz/datacc/main/assets/brand/datacc-wordmark-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/chtcngz/datacc/main/assets/brand/datacc-wordmark-light.svg" />
    <img alt="datacc — PostgreSQL, Redis, Kafka & NATS Web IDE with an API client" src="https://raw.githubusercontent.com/chtcngz/datacc/main/assets/brand/datacc-wordmark-dark.svg" width="440" />
  </picture>
</p>

<p align="center">
  <strong>Lightweight PostgreSQL, Redis, Kafka &amp; NATS Web IDE with a small API client, packaged as a single <code>FROM scratch</code> Docker sidecar (&lt; 20 MB).</strong><br />
  Built for standalone use, prefix-preserving subpath reverse proxies (<code>/explorer/&lt;id&gt;/</code>), and <code>iframe</code> embedding with cookie-less token authentication.
</p>

<p align="center">
  <a href="https://github.com/chtcngz/datacc/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/chtcngz/datacc/ci.yml?branch=main&label=CI&style=flat-square" /></a>
  <a href="https://hub.docker.com/r/getccapps/datacc"><img alt="Docker Hub" src="https://img.shields.io/docker/v/getccapps/datacc?sort=semver&label=Docker%20Hub&style=flat-square&color=2496ED" /></a>
  <a href="https://hub.docker.com/r/getccapps/datacc"><img alt="Image Size" src="https://img.shields.io/docker/image-size/getccapps/datacc/latest?label=image%20size&style=flat-square&color=57965c" /></a>
  <a href="https://hub.docker.com/r/getccapps/datacc"><img alt="Docker Pulls" src="https://img.shields.io/docker/pulls/getccapps/datacc?style=flat-square&color=0db7ed" /></a>
  <a href="./LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" /></a>
</p>

---

## Why `datacc`?

| | |
|---|---|
| **Tiny footprint** | Static Go binary + embedded React SPA running `FROM scratch` as non-root `65532:65532` (CI-enforced `< 20 MB`). |
| **PostgreSQL + Redis + Kafka + NATS** | One small tool for the databases and brokers of a project (pure-Go clients, no JVM). |
| **API client** | Requests, collections, environments and history; reads curl commands and Postman files. |
| **DataGrip-inspired UI** | Islands **Dark & Light** themes, resizable panels, virtualized grid, direct in-cell editing, visual `EXPLAIN` plan tree, and SQL generators. |
| **Sidecar & iframe native** | Relative `./assets/` and `./api/` paths, subpath-tolerant router (`/explorer/<id>/`), no `X-Frame-Options` or `CSP frame-ancestors`. |
| **Cookie-less & stateless** | Zero `Set-Cookie`, `localStorage`, or `sessionStorage`; credentials live strictly in memory and are never written to disk (the programs for your own computer keep them encrypted). |

---

## On Your Own Computer (No Docker)

One file, nothing to install. Download it from the [latest release](https://github.com/chtcngz/datacc/releases/latest):

| File | |
|---|---|
| `datacc-desktop.exe` | Windows, in a window of its own (needs WebView2, which Windows 11 has; opens the browser without it) |
| `datacc-browser.exe` | Windows, in your browser, with an icon next to the clock |
| `datacc-browser-macos-*.tar.gz`, `datacc-browser-linux-*.tar.gz` | macOS and Linux, in your browser |

- **Saved connections:** connections, open tabs and API requests are kept in one encrypted file (`%LocalAppData%\datacc`, `~/Library/Application Support/datacc` or `~/.config/datacc`; `DATACC_HOME` changes it). Its key is in the system's own password store (Windows Credential Manager, macOS Keychain, Secret Service). Without such a store nothing is written and datacc says so. A connection can also be used without saving it.
- **Only this computer:** it listens on `127.0.0.1` and answers only at a secret address.
- **The two Windows programs share everything:** starting one while the other runs opens it in that one's process.
- **First start:** the files are not signed, so Windows may show "Windows protected your PC": *More info* → *Run anyway*. On macOS run `xattr -d com.apple.quarantine datacc` once. `SHA256SUMS.txt` holds the checksums.

---

## Docker Quick Start

Pull the image:

```bash
docker pull getccapps/datacc:latest
```

### 1. PostgreSQL + Redis (Dual-Engine)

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
  -e REDIS_DB=0 \
  -e AUTH_TOKEN=change-me \
  -e DEFAULT_THEME=dark \
  getccapps/datacc:latest
```

Switch between **PostgreSQL** and **Redis** at any time from the left vertical rail.
Inside a program that has a page for each service (Rıhtım), the rail leads to that service's page instead (`#engines=host`, [SPEC.md](SPEC.md) 5.12).

### 2. PostgreSQL Only

```bash
docker run --rm -p 8080:8080 \
  -e PG_HOST=postgres \
  -e PG_PORT=5432 \
  -e PG_USER=postgres \
  -e PG_PASSWORD=secret \
  -e PG_DATABASE=appdb \
  -e PG_SSLMODE=disable \
  getccapps/datacc:latest
```

### 3. Redis Only

```bash
docker run --rm -p 8080:8080 \
  -e REDIS_HOST=redis \
  -e REDIS_PORT=6379 \
  -e REDIS_PASSWORD=secret \
  -e REDIS_DB=0 \
  getccapps/datacc:latest
```

### 4. Manual In-Memory Connection (No ENV Credentials)

Start with no `PG_HOST`, `REDIS_HOST`, `KAFKA_BROKERS` or `NATS_HOST` and connect through the built-in connection dialog:

```bash
docker run --rm -p 8080:8080 getccapps/datacc:latest
```

Open `http://127.0.0.1:8080/` — credentials stay strictly in server memory.

### 5. Docker Compose Demo Stack

Spin up PostgreSQL 16 + Redis 7 + `datacc` in one command:

```bash
docker compose up --build
```

Open `http://127.0.0.1:8080/`.

### 6. Kubernetes Sidecar Example

```yaml
- name: datacc
  image: getccapps/datacc:0.5.0
  ports:
    - containerPort: 8080
  env:
    - name: PG_HOST
      value: "127.0.0.1"
    - name: PG_USER
      valueFrom:
        secretKeyRef:
          name: db-credentials
          key: username
    - name: PG_PASSWORD
      valueFrom:
        secretKeyRef:
          name: db-credentials
          key: password
    - name: AUTH_TOKEN
      valueFrom:
        secretKeyRef:
          name: datacc-auth
          key: token
  securityContext:
    runAsNonRoot: true
    runAsUser: 65532
    readOnlyRootFilesystem: true
    allowPrivilegeEscalation: false
  readinessProbe:
    httpGet:
      path: /api/health
      port: 8080
    periodSeconds: 10
```

---

## Subpath Reverse Proxy & `iframe` Embedding

`datacc` works seamlessly behind a reverse proxy **with or without** stripping the path prefix:

```nginx
location /explorer/ {
    proxy_pass http://datacc:8080;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_buffering off; # recommended for streaming CSV/JSON exports
}
```

Embed directly in an `iframe`:

```html
<iframe
  src="https://your-app.example.com/explorer/project-1/?token=YOUR_TOKEN&theme=light"
  style="width: 100%; height: 100vh; border: 0;"
></iframe>
```

On first load, `datacc` reads `?token=` into **in-memory JS state**, strips it from the URL via `history.replaceState` (preserving `?theme=` and trailing slashes), and attaches `X-Auth-Token` to all `./api/...` calls. `?theme=dark|light` always overrides `DEFAULT_THEME`.

---

## Features

### PostgreSQL
- **All databases of the connection:** every database on the server is in the tree and opens on click; each table tab and console keeps its own database, and a console switches with the selector in its toolbar.
- **Schema Explorer:** Database → Schema → Table/View/MatView/Foreign Table → Columns (color-coded type icons, `PK`/`NN` badges) & Indexes; search/filter; hover quick-open; right-click actions (`Open Data`, `SELECT columns`, `INSERT` / `UPDATE` / `DELETE` templates, `View DDL`, `Copy Quoted Name`).
- **SQL Console:** Multi-tab CodeMirror 6 editor with PostgreSQL highlighting and schema-aware autocomplete, `Ctrl+Enter` / `Cmd+Enter` execution, active query cancellation (`POST /api/query/{queryId}/cancel`), safe `Format SQL`, **`Explain`** (`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` visual execution plan tree with timing bars & buffer stats), and in-memory **Query History**. Every statement of a run has its own result tab; `Tx: Manual` with Commit / Rollback; a warning before `UPDATE` / `DELETE` without `WHERE`; find and replace (`Ctrl+F`); open tabs survive a page reload (kept in server memory).
- **Navigation:** Search everywhere (`Shift` twice), recent tabs (`Ctrl+E`), query history (`Ctrl+Alt+E`), and from the tree, the console or the grid: open data (`F4`), DDL (`Ctrl+B`), quick documentation (`Ctrl+Q`). Pinned tabs and results, code folding, grow and shrink the selection (`Ctrl+W` or `Shift+Alt+Right`, `Shift+Alt+Left`).
- **Structure:** Functions, types and triggers in the tree; create and modify tables, rename and drop objects through dialogs that show their SQL first. Import of CSV, TSV and JSON files into a table or a new one. Query parameters (`:name`, `$1`, `${name}`) are asked for before a run.
- **Diagram:** `Show Diagram` on a schema or a table draws the tables and their foreign keys; drag, zoom, keys only, save as SVG.
- **Compare:** `Compare With…` on a schema or a table shows the differences in structure or data, across databases of the server, and writes the script that makes one side like the other.
- **Chart:** Bars, lines or dots from the rows of any result, with sums or averages, a series for each value of a column, and save as SVG.
- **Data Editor Grid & Value Editor:** Virtualized TanStack Table with resizable, movable and pinnable columns, sorting by several columns (`Alt`+click), sums of the selected cells, quick filter, DataGrip-style selection (row numbers, headers for columns, `Ctrl`/`Shift`+click, drag, `Shift`+arrows, `Ctrl+A`), typing over a cell, filtering by a cell's value, foreign key navigation (`F4`, and the rows that reference a row), `Ctrl+F5` reload, editing cells of `JOIN` results, transposed and single-record views (`Ctrl+Shift+Enter`), server-side pagination (`Prev`/`Next` with `LIMIT`/`OFFSET`), direct in-cell editing (`NULL`/`DEFAULT`/bool chips, top-right amber dirty triangle), right-docked **Value Editor** (`Format JSON`/`Minify`), atomic PK-based transactions (`DELETE` → `UPDATE` → `INSERT`, `409 ROW_CONFLICT` guard, DML preview modal).
- **JSON everywhere:** Every JSON value (cells, Redis values, HTTP answers, Kafka and NATS messages) is colored, opens and closes by depth, and is copied whole or one part at a time, its numbers as they were written.
- **SQL Generators & Export:** Right-click menu for all selected rows (copy or export to file as SQL `INSERT` / multi-row `INSERT` / `UPDATE` / `DELETE`, CSV, TSV, JSON, Markdown; `Open in New Console: SQL INSERT`, `Set NULL`, `Duplicate`, `Delete`), plus streaming CSV/JSON exports (up to `100,000` rows) and `SQL Inserts (.sql)` download.
- **Lossless PostgreSQL Types:** Preserves `NULL` vs `""`, exact `NUMERIC`/`BIGINT` precision, `UUID`, `TIMESTAMPTZ`, `JSON`/`JSONB` (including `'null'::jsonb` vs SQL `NULL`), `ARRAY`, and `BYTEA`.

### Redis
- **Key Explorer:** Safe `SCAN`-based (never `KEYS *`) `:` namespace tree and flat list view, logical DB selector (`db0..dbN`), glob pattern filter (`user:*`), color-coded type badges (`STR`, `HASH`, `LIST`, `SET`, `ZSET`, `STRM`), TTL pills, cursor pagination (`Load More`), and right-click menu.
- **Type-Specific Editors:**
  - `STRING`: JSON auto-detection, `Format JSON`/`Minify`, binary hex preview, automatic **`KEEPTTL`** preservation when editing values.
  - `HASH`, `LIST` (`LPUSH`/`RPUSH`/`LSET`/Lua-free index remove), `SET`, `ZSET`.
  - `STREAM`: Inspect entries, add entries (`XADD`), and delete entries (`XDEL`).
  - Inline **TTL editor** (`EXPIRE` / `PERSIST`), inline **Key Rename** (`RENAMENX`), and `+ New Key` modal.
  - **No silent overwrites:** a change is saved only if what it replaces is still as you saw it (`WATCH`/`MULTI`). Otherwise datacc shows the current value and lets you overwrite or reload, and a key that expired or was deleted does not come back by itself.
- **Memory Analysis:** which kinds of keys (`user:*:profile`) take the memory, the largest keys, types, and keys that never expire. Small paced steps that slow down when Redis is busy; stops after 50,000 keys with an estimate for the rest.
- **Pub/Sub:** listen to channels and patterns (`news user:*`) on a connection of its own, filter, publish, and list active channels. Messages that come too fast are counted, not queued in Redis; a subscription that floods ends by itself.
- **CLI Console & Server `INFO`:** Interactive `redis:db0>` console with command history (`ArrowUp`/`ArrowDown`), quick chips (`PING`, `DBSIZE`, `INFO server`), latency readout, and a `Server` dialog with sectioned live `INFO` stats.
- **TLS:** custom CA, client certificate (mTLS) and server name, as PEM text or files in the connection dialog, or from the environment.
- **Slow Log:** the commands the server found slow (`SLOWLOG`), with duration, client, filter and sorting. The threshold can be changed and the log cleared there.

### Kafka
- **Reads like a visitor:** never joins a consumer group, commits an offset or creates a topic, and shows only committed transactions (`read_committed`). Works with Apache Kafka and Redpanda.
- **Messages:** topics with favorites, partitions as a scale to jump on, start by offset or time, live follow, scan of all partitions by text, regex or JSONPath, comparison of two records, JSON/CSV export.
- **Schema Registry:** decodes Avro, Protobuf and JSON Schema (references included) without losing a digit; the raw bytes stay at hand.
- **Consumer groups & cluster:** lag per partition with its history, members, broker health, missing replicas, message rate and disk use.
- **Changes only if allowed:** create, expand, configure and delete topics, send messages, reset offsets, delete groups, ACLs. Off by default, and each change asks for its target to be typed.
- **Security:** TLS, mTLS, SASL PLAIN and SCRAM.
- Details and limits: [docs/kafka.md](docs/kafka.md).

---

### NATS
- **Reads without a trace:** streams, consumers, messages, KV buckets with their history, objects, server reports and a live sample. Browsing never consumes or acknowledges a message.
- **Changes in two steps:** off until allowed. Each one is previewed with the state it was planned on and confirmed by typing a code; if the target changed in between, nothing is done.
- **Deleting a stream** needs a current snapshot that you have downloaded. The stream is closed to its writers first and compared again, so that no confirmed message is lost. Snapshots (`.rnats`, up to 64 MiB) are restored from the same screen.
- **Logins:** user and password, token, `.creds`, TLS and client certificates, JetStream domains.
- Details and limits: [docs/nats.md](docs/nats.md).

### API client
- The last button of the rail, and a link on the connection dialog: it needs no connection.
- Any method, params, headers, login (Bearer, Basic, API key), JSON, text, form, multipart with files and a file as the body.
- The answer with its status, time, size and headers; JSON is formatted without rounding its numbers, images are shown, everything can be saved.
- Paste a `curl` command into the address, or copy a request as one. Import Postman collections and environments, and export them (without passwords and tokens; addresses and bodies are exported as they are). Scripts of a collection are not run.
- `{{name}}` takes its value from the chosen environment.
- Requests go out from datacc, not from the browser: no CORS, and services of the same Docker network are reached by their names. `HTTP_CLIENT=false` turns it off where people who open datacc should not reach that network.
- Collections and history are in memory, as everything else: export what you want to keep. Up to 10 MB of an answer, 20 MB of a file.

## Configuration (Environment Variables)

| Variable | Default | Description |
|---|---|---|
| `PG_HOST` | `""` | PostgreSQL host (if set, auto-connects on startup) |
| `PG_PORT` | `5432` | PostgreSQL port (`1–65535`) |
| `PG_USER` | `postgres` | PostgreSQL username |
| `PG_PASSWORD` | `""` | PostgreSQL password |
| `PG_DATABASE` | `postgres` | Initial PostgreSQL database |
| `PG_SSLMODE` | `prefer` | `disable`, `allow`, `prefer`, `require`, `verify-ca`, `verify-full` |
| `PG_STATEMENT_TIMEOUT` | `30` | Seconds after which a statement is stopped (`0`: no limit) |
| `PG_LOCK_TIMEOUT` | `5` | Seconds a statement waits for a lock (`0`: no limit) |
| `PG_IDLE_TX_TIMEOUT` | `300` | Seconds after which an unused open transaction is rolled back |
| `PG_MAX_CONNECTIONS` | `10` | Connections to the server in total, consoles included (`3–100`) |
| `PG_MAX_QUERIES` | `3` | Queries that run at once; more of them wait their turn |
| `PG_READ_ONLY` | `false` | `true`: no changes to data or tables |
| `PG_GIVE_WAY` | `true` | While it makes the transactions of others pile up or slow down: stops long queries, exports and imports, and puts pauses between short ones |
| `PG_LIVE` | `false` | `true`: a server others depend on. Read-only, with tighter defaults (10 s, 2 s, 60 s, 5 connections, 1 query), and heavy statements ask first |
| `REDIS_HOST` | `""` | Redis host (if set, auto-connects on startup) |
| `REDIS_PORT` | `6379` | Redis port (`1–65535`) |
| `REDIS_USERNAME` | `""` | Redis 6+ ACL username (optional) |
| `REDIS_PASSWORD` | `""` | Redis password (optional) |
| `REDIS_DB` | `0` | Initial Redis logical DB index |
| `REDIS_TLS` | `false` | Set `true` or `1` to enable TLS |
| `REDIS_TLS_CA_FILE` | `""` | PEM file of the CA that signed the server's certificate (default: the system's CAs) |
| `REDIS_TLS_CERT_FILE` / `REDIS_TLS_KEY_FILE` | `""` | PEM files of the client certificate and its key, for servers that ask for one |
| `REDIS_TLS_SERVER_NAME` | `""` | Name to expect in the server's certificate, if it is not `REDIS_HOST` |
| `KAFKA_BROKERS` | `""` | Brokers, `host:port` separated by commas (if set, opens on startup) |
| `KAFKA_TLS` | `false` | `true` for TLS. `KAFKA_TLS_CA_FILE`, `KAFKA_TLS_CERT_FILE` and `KAFKA_TLS_KEY_FILE` name PEM files; without `_FILE` the variables hold the PEM text |
| `KAFKA_SASL_MECHANISM` | `""` | `PLAIN`, `SCRAM-SHA-256` or `SCRAM-SHA-512`, with `KAFKA_SASL_USERNAME` and `KAFKA_SASL_PASSWORD` |
| `KAFKA_REGISTRY_URL` | `""` | Schema Registry, with `KAFKA_REGISTRY_USERNAME`, `KAFKA_REGISTRY_PASSWORD` and `KAFKA_REGISTRY_CA_FILE` if it needs them |
| `KAFKA_MANAGE` | `false` | `true`: changes are allowed. Otherwise Kafka is only read |
| `KAFKA_OWN_BROKER` | `""` | `port=host:port`: where the broker that names itself `localhost:port` is reached from datacc |
| `NATS_HOST` | `""` | NATS server (if set, opens on startup), with `NATS_PORT` (`4222`) and `NATS_DOMAIN` for a JetStream domain |
| `NATS_USER`, `NATS_PASSWORD` | `""` | Login. Or `NATS_TOKEN`, or `NATS_CREDS_FILE` (`NATS_CREDS` holds the content of the `.creds` file) |
| `NATS_LOGINS` | `""` | Several logins to try in turn, as JSON: `[{"user":"a","password":"b"},{"token":"t"},{"creds":"…"},{}]`, `{}` being none |
| `NATS_TLS` | `false` | `true` for TLS, `NATS_TLS_FIRST` for a handshake before anything else. `NATS_TLS_CA_FILE`, `NATS_TLS_CERT_FILE`, `NATS_TLS_KEY_FILE` as for Kafka. `NATS_TLS_PINNED_CERT_FILE`: the server's own certificate, trusted alone and whatever name it has |
| `NATS_MANAGE` | `false` | `true`: changes are allowed from the start. Otherwise NATS is only read until they are allowed on the screen |
| `PORT` | `8080` | HTTP listen port |
| `LISTEN_ADDR` | `:<PORT>` | Explicit bind address (overrides `PORT` if set) |
| `AUTH_TOKEN` | `""` | Optional token enforced via `X-Auth-Token` header or `?token=` query param |
| `DEFAULT_THEME` | `dark` | `dark` or `light` (`?theme=` URL parameter overrides) |
| `DEFAULT_ENGINE` | `""` | `postgres`, `redis`, `kafka` or `nats`: the screen to open with when several are connected (default: the first of these). `http`: the API client |
| `HTTP_CLIENT` | `true` | `false` turns the API client off |

---

## HTTP API Overview

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `GET` | `/api/health` | Public | Fast non-blocking health probe (`dbConnected`, `redisConnected`, `kafkaConnected`, `natsConnected`, `authRequired`, `defaultTheme`) |
| `GET` | `/api/session` | Token | Current PostgreSQL session info |
| `POST` | `/api/session/connect` | Token | Open in-memory PostgreSQL connection |
| `GET` | `/api/schema` | Token | Bulk `pg_catalog` schema/table/column/index tree |
| `GET` | `/api/table/ddl` | Token | Generate `CREATE TABLE` / `CREATE VIEW` / constraint & index DDL |
| `POST` | `/api/query` | Token | Execute SQL with lossless type conversion & editability metadata |
| `POST` | `/api/query/{queryId}/cancel` | Token | Cancel an active PostgreSQL query |
| `POST` | `/api/data/mutate` | Token | Atomic PK-based bulk `DELETE` → `UPDATE` → `INSERT` transaction |
| `POST` | `/api/export` | Token | Streaming CSV / JSON export (up to `100,000` rows) |
| `GET` | `/api/redis/session` | Token | Current Redis session & stats |
| `POST` | `/api/redis/session/connect` | Token | Open in-memory Redis connection |
| `POST` | `/api/redis/db` | Token | Switch active Redis logical DB (`SELECT`) |
| `GET` | `/api/redis/keys` | Token | `SCAN` keys + pipelined `TYPE`/`TTL` |
| `GET` / `PUT` / `DELETE` | `/api/redis/key` | Token | Inspect, create/update/rename/TTL/mutate (`xadd`/`xdel`), or delete keys |
| `POST` | `/api/redis/command` | Token | Execute arbitrary Redis command |
| `GET` | `/api/redis/info` | Token | Parsed live Redis `INFO` metrics |
| `POST` | `/api/redis/pubsub/subscribe` | Token | Listen to `channels` and `patterns` (server-sent events) |
| `POST` | `/api/redis/pubsub/publish` | Token | Publish a `message` to a `channel` |
| `GET` | `/api/redis/pubsub/channels` | Token | Channels that somebody listens to |
| `GET` | `/api/redis/memory` | Token | One page of the memory analysis (`pattern`, `cursor`) |
| `GET` / `PUT` / `DELETE` | `/api/redis/slowlog` | Token | Read the slow log, set its threshold (`slowerThanUs`), or clear it |
| `GET` | `/api/kafka/session` | Token | Current Kafka connection, without its secrets |
| `POST` | `/api/kafka/session/connect` | Token | Open in-memory Kafka connection |
| `GET` | `/api/kafka/cluster`, `groups`, `records`, `lag`, `members`, `stats`, `health` | Token | What the Kafka screen shows |
| `POST` | `/api/kafka/manage` | Token | One confirmed change, if changes are allowed |
| `GET` | `/api/nats/session` | Token | Current NATS connection, without its secrets |
| `POST` | `/api/nats/session/connect`, `open`, `disconnect` | Token | Set, use and end the in-memory NATS connection |
| `POST` | `/api/nats/run` | Token | One read, the preview of a change, or its confirmation |
| `POST` | `/api/nats/text`, `payload`, `archive`, `archive/saved`, `upload` | Token | Whole answers, payloads and stream snapshots |
| `POST` | `/api/http/send` | Token | Send a request of the API client |
| `GET`, `PUT` | `/api/http/store` | Token | Its collections, environments and history, in memory |

For the full request/response schema, see [SPEC.md](SPEC.md).

---

## Image Tags & Automated Releases

Tags published on Docker Hub (`getccapps/datacc`):
- `latest` — latest stable release
- `X.Y.Z` — pinned release (e.g. `0.5.0`)
- `X.Y` — latest patch in minor series (e.g. `0.5`)
- `X` — latest minor in major series (e.g. `0`)

Releases are fully automated via [`release-please`](https://github.com/googleapis/release-please) and [`.github/workflows/release.yml`](.github/workflows/release.yml):

1. Commit to `main` using [Conventional Commits](https://www.conventionalcommits.org/) (`fix:` → patch, `feat:` → minor, `feat!:` / `BREAKING CHANGE:` → major).
2. `release-please` opens/updates a **Release PR** that bumps [`VERSION`](VERSION), `web/package.json`, and [`CHANGELOG.md`](CHANGELOG.md).
3. Merging the Release PR automatically creates the `vX.Y.Z` tag and GitHub Release, runs frontend + Go tests, checks the `< 20 MB` image size gate, builds & pushes multi-arch (`linux/amd64`, `linux/arm64`) images to Docker Hub, and syncs this `README.md`.

Manual tag pushes matching `v*` and `workflow_dispatch` runs also trigger the test and Docker Hub publish jobs.

Required GitHub repository settings:
- **Secrets (`Settings → Secrets and variables → Actions`):** `DOCKERHUB_TOKEN` (Read & Write PAT) and optional `DOCKERHUB_USERNAME` (defaults to `getccapps`).
- **Workflow permissions (`Settings → Actions → General`):** Enable *Allow GitHub Actions to create and approve pull requests*.

---

## Brand Assets

Source SVGs live in [`assets/brand/`](assets/brand/) and exported PNGs in [`assets/brand/png/`](assets/brand/png/):

| Asset | Dimensions | Recommended Use |
|---|---|---|
| `datacc-icon-512.png` | `512×512` | Docker Hub repository logo |
| `datacc-social-preview-1280x640.png` | `1280×640` | GitHub social preview / banner |
| `datacc-icon-1024.png` / `256` / `128` / `64` | Square | App, desktop & toolbar icons |
| `datacc-icon-light-512.png` | `512×512` | Light-background variant |
| `datacc-wordmark-dark.svg` / `light.svg` | `500×112` | Docs & README headers |
| `datacc-icon-mono.svg` | `512×512` | Monochrome `currentColor` mark |
| `web/public/favicon.svg` | `64×64` | Browser favicon (`./favicon.svg`) |

---

## Development

```bash
# 1. Frontend
cd web
npm ci
npm run typecheck
npm run build   # builds web/dist and syncs internal/api/dist

# 2. Go backend
cd ..
go vet ./...
go test -race -v ./...

# 3. The programs for people's own computers (cmd/app); after the frontend build
go run ./cmd/app
sh scripts/build-apps.sh 0.0.0 /tmp/apps

# 4. Docker build & size check
docker build -t datacc:dev .
docker image inspect datacc:dev --format '{{.Size}}'
```

See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md) for guidelines and security policy.

## License

Released under the [MIT License](LICENSE). Copyright (c) 2026 chtcngz.
