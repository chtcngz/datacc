# Contributing to datacc

Thank you for your interest in contributing to **datacc**!

## Project Scope
- **Supported engines:** PostgreSQL, Redis, Kafka and NATS, plus an API client that stays small (no scripts, no accounts). datacc is meant to be enough on its own for the components of a project; each engine must fit the image budget below.
- **Image budget:** The final `FROM scratch` Docker image **must stay strictly under 20 MB** (`20971520` bytes). Measure a new Go dependency before adding it (the Redis client and the Protobuf reader are our own for this reason).
- **Sidecar & security invariants:**
  - Never use `Set-Cookie`, `document.cookie`, `localStorage`, or `sessionStorage`.
  - Keep all frontend asset and API paths strictly relative (`base: './'`, `./api/...`).
  - Never send `X-Frame-Options` or `CSP frame-ancestors 'none'`.
  - Keep credentials in memory only; never persist connection secrets to disk. The one exception is the program for people's own computers (`cmd/app`), which keeps them through `internal/keep`: encrypted, with the key in the system's password store. `cmd/server` (the Docker image) must not import `cmd/app`'s packages.

## Local Development

```bash
# Frontend
cd web
npm ci
npm run typecheck
npm test
npm run build

# Backend
go vet ./...
go test -race -v ./...

# The programs for people's own computers (cmd/app), after the frontend build
sh scripts/build-apps.sh 0.0.0 /tmp/apps

# Docker build + size check
docker build -t datacc:dev .
docker image inspect datacc:dev --format '{{.Size}}'
```

## Pull Requests
1. Keep changes focused and small.
2. Add or update unit tests for backend logic (`internal/api`, `internal/db`, `internal/redis`) and frontend logic (`web/tests`).
3. Ensure `npm run typecheck`, `npm test`, `npm run build`, `go vet ./...`, `go test -race ./...`, and the `< 20 MB` Docker check pass before opening a PR.
4. For architectural or API contract changes, update [SPEC.md](SPEC.md) in the same PR.
