# Running and configuring datacc

## The programs for your own computer

- **Saved connections:** connections, open tabs and API requests are kept in one encrypted file (`%LocalAppData%\datacc`, `~/Library/Application Support/datacc` or `~/.config/datacc`; `DATACC_HOME` changes it). Its key is in the system's own password store (Windows Credential Manager, macOS Keychain, Secret Service). Without such a store nothing is written and datacc says so. A connection can also be used without saving it.
- **Only this computer:** it listens on `127.0.0.1` and answers only at a secret address.
- **The two Windows programs share everything:** starting one while the other runs opens it in that one's process.
- **Checksums:** `SHA256SUMS.txt`, next to the files of each release.

## Docker

Without `PG_HOST`, `REDIS_HOST`, `KAFKA_BROKERS` or `NATS_HOST`, datacc opens with a connection form. What you enter there stays in the server's memory and is never written to disk.

On Linux, add `--add-host=host.docker.internal:host-gateway` to `docker run` so that the container reaches databases on the host.

To try it with an empty PostgreSQL 16 and Redis 7, run `docker compose up --build` in a clone of this repository (it uses the ports 5432, 6379 and 8080).

## Environment variables

| Variable | Default | Description |
|---|---|---|
| `PG_HOST` | `""` | PostgreSQL host (if set, auto-connects on startup) |
| `PG_PORT` | `5432` | PostgreSQL port (`1–65535`) |
| `PG_USER` | `postgres` | PostgreSQL username |
| `PG_PASSWORD` | `""` | PostgreSQL password |
| `PG_DATABASE` | `postgres` | Initial PostgreSQL database |
| `PG_SSLMODE` | `prefer` | `disable`, `allow`, `prefer`, `require`, `verify-ca`, `verify-full`. With `prefer`, a server on the internet must be encrypted. Only the last two also check that it is the right server |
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
| `ALLOWED_HOSTS` | `""` | Without an `AUTH_TOKEN`: further names datacc may be opened by, separated by commas (`db.example.com`). See [Who may use it](#who-may-use-it) |
| `DEFAULT_THEME` | `dark` | `dark` or `light` (`?theme=` URL parameter overrides) |
| `DEFAULT_ENGINE` | `""` | `postgres`, `redis`, `kafka` or `nats`: the screen to open with when several are connected (default: the first of these). `http`: the API client |
| `HTTP_CLIENT` | `true` | `false` turns the API client off |

## Who may use it

With an `AUTH_TOKEN`, whoever has the token. Without one:

- Only datacc's own page may use its API, not the pages of other sites. Programs such as `curl` still can.
- datacc opens by an IP address, `localhost`, a name without a dot (`http://datacc:8080`) or one below `.internal`. For any other name, set `AUTH_TOKEN`, or list the name in `ALLOWED_HOSTS`.
- A page of another site can show datacc in a frame only if its name is in `ALLOWED_HOSTS`.

This does not replace a token where other people reach the port: they can open datacc like you do. Publish it on `127.0.0.1`, as in the examples, or set `AUTH_TOKEN`.

A password that datacc remembers is used only for the server and the user it was entered for.

## Image tags

Tags published on Docker Hub (`getccapps/datacc`):
- `latest` — latest stable release
- `X.Y.Z` — pinned release (e.g. `0.18.0`)
- `X.Y` — latest patch in minor series (e.g. `0.18`)
- `X` — latest minor in major series (e.g. `0`)

## Kubernetes sidecar

```yaml
- name: datacc
  image: getccapps/datacc:latest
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

## Reverse proxy and `iframe`

Behind a name such as `your-app.example.com`, set `AUTH_TOKEN`, or `ALLOWED_HOSTS=your-app.example.com` where the proxy lets in only who may use it.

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

Inside a program that has a page for each service (Rıhtım), the rail leads to that service's page instead (`#engines=host`, [SPEC.md](../SPEC.md) 5.12).
