# Contributing to datacc

Thank you for your interest in contributing to **datacc**!

## Project Scope
- **Supported engines:** PostgreSQL, Redis, Kafka and NATS, plus an API client that stays small (no scripts, no accounts). datacc is meant to be enough on its own for the components of a project; each engine must fit the image budget below.
- **Image budget:** The final `FROM scratch` Docker image **must stay strictly under 20 MB** (`20971520` bytes). Measure a new Go dependency before adding it (the Redis client and the Protobuf reader are our own for this reason).
- **Sidecar & security invariants:**
  - Never use `Set-Cookie`, `document.cookie`, `localStorage`, or `sessionStorage`.
  - Keep all frontend asset and API paths strictly relative (`base: './'`, `./api/...`).
  - Never send `X-Frame-Options`, nor `CSP frame-ancestors` where there is an `AUTH_TOKEN`.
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

## Releases

Releases are fully automated via [`release-please`](https://github.com/googleapis/release-please) and [`.github/workflows/release.yml`](.github/workflows/release.yml):

1. Commit to `main` using [Conventional Commits](https://www.conventionalcommits.org/) (`fix:` → patch, `feat:` → minor, `feat!:` / `BREAKING CHANGE:` → major).
2. `release-please` opens/updates a **Release PR** that bumps [`VERSION`](VERSION), `web/package.json`, and [`CHANGELOG.md`](CHANGELOG.md).
3. Merging the Release PR automatically creates the `vX.Y.Z` tag and GitHub Release, runs frontend + Go tests, checks the `< 20 MB` image size gate, builds & pushes multi-arch (`linux/amd64`, `linux/arm64`) images to Docker Hub, and syncs this `README.md`.

Manual tag pushes matching `v*` and `workflow_dispatch` runs also trigger the test and Docker Hub publish jobs.

Required GitHub repository settings:
- **Secrets (`Settings → Secrets and variables → Actions`):** `DOCKERHUB_TOKEN` (Read & Write PAT) and optional `DOCKERHUB_USERNAME` (defaults to `getccapps`).
- **Workflow permissions (`Settings → Actions → General`):** Enable *Allow GitHub Actions to create and approve pull requests*.

## Brand assets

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
