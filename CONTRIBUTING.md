# Contributing to datacc

Thank you for your interest in contributing to **datacc**!

## Project Scope
- **Supported engines:** PostgreSQL and Redis only. We intentionally avoid adding other database drivers to keep the binary compact and maintainable.
- **Image budget:** The final `FROM scratch` Docker image **must stay strictly under 20 MB** (`20971520` bytes). Do not add heavy Go dependencies (the Redis client is pure Go RESP2 with zero external deps).
- **Sidecar & security invariants:**
  - Never use `Set-Cookie`, `document.cookie`, `localStorage`, or `sessionStorage`.
  - Keep all frontend asset and API paths strictly relative (`base: './'`, `./api/...`).
  - Never send `X-Frame-Options` or `CSP frame-ancestors 'none'`.
  - Keep credentials in memory only; never persist connection secrets to disk.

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

# Docker build + size check
docker build -t datacc:dev .
docker image inspect datacc:dev --format '{{.Size}}'
```

## Pull Requests
1. Keep changes focused and small.
2. Add or update unit tests for backend logic (`internal/api`, `internal/db`, `internal/redis`) and frontend logic (`web/tests`).
3. Ensure `npm run typecheck`, `npm test`, `npm run build`, `go vet ./...`, `go test -race ./...`, and the `< 20 MB` Docker check pass before opening a PR.
4. For architectural or API contract changes, update [SPEC.md](SPEC.md) in the same PR.
