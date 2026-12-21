# Changelog

All notable changes to **datacc** are documented in this file.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versioning follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.7.0](https://github.com/chtcngz/datacc/compare/v0.6.0...v0.7.0) (2026-12-21)


### Features

* **redis:** DataGrip UI overhaul, regex bulk delete (SCAN+UNLINK), and Redis Properties modal ([fe54ded](https://github.com/chtcngz/datacc/commit/fe54deda326ddf21fbaf53a4c6cf6e8f920f80f7))

## [0.6.0](https://github.com/chtcngz/datacc/compare/v0.5.0...v0.6.0) (2026-12-21)


### Features

* 1:1 DataGrip UI, Data Sources Properties modal, copy-paste DBs, and native multi-arch Docker build ([d570f46](https://github.com/chtcngz/datacc/commit/d570f46c9031a8246cdc7aaf1c66d81e20b966be))

## [0.5.0] - 2026-12-21

### Changed
- **BREAKING:** Renamed project, Go module, binary, Docker image, and repository from `ccdb`/`dbcc` to **`datacc`** (`getccapps/datacc`, `github.com/chtcngz/datacc`).
- Overhauled `README.md` with Docker quick-start scenarios, Kubernetes sidecar example, Nginx subpath/iframe embedding guide, and shields.io badges.

### Added
- Complete SVG & PNG brand logo kit (`assets/brand/`), browser favicon (`./favicon.svg`), and `DataccLogoIcon` UI mark.
- Runtime version injection via `VERSION`, `-version` CLI flag, `/api/health` `version` field, and OCI image version label.
- Automated semantic versioning with `release-please` and multi-arch (`linux/amd64`, `linux/arm64`) Docker Hub auto-publishing workflow (`.github/workflows/release.yml`).
- MIT `LICENSE`, `CONTRIBUTING.md`, `SECURITY.md`, `.gitattributes`, and GitHub issue templates.

## [0.4.0] - 2026-12-21

### Added
- **PostgreSQL:** `GET /api/table/ddl` (`CREATE TABLE`/`VIEW`/constraint/index DDL viewer), visual `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` execution plan tree, in-memory Query History, and server-side grid pagination (`LIMIT`/`OFFSET`).
- **Redis:** Inline key rename (`RENAMENX`), Stream `XADD`/`XDEL` editor actions, `GET /api/redis/info` live stats modal, and runtime second-engine connection dialog.
- Initial `README.md`, `docker-compose.yml`, and CI workflow (`.github/workflows/ci.yml`).

## [0.3.0] - 2026-12-21

### Added
- **Redis IDE (`internal/redis`):** Zero-dependency pure-Go RESP2 client (TLS, ACL username/password, logical DB selector).
- Safe `SCAN`-based key explorer (tree & flat views), glob pattern filter, cursor pagination, and type/TTL badges.
- Editors for all 6 Redis data types (`STRING`, `HASH`, `LIST`, `SET`, `ZSET`, `STREAM`) with `KEEPTTL` preservation on string updates.
- Interactive Redis CLI console and vertical-rail PostgreSQL/Redis engine switcher.

## [0.2.5] - 2026-12-21

### Added
- **PostgreSQL DataGrip-Lite IDE:** Islands Dark & Light themes, Schema Explorer, multi-tab CodeMirror 6 SQL Console, virtualized TanStack data grid, direct in-cell editing, Value Editor, atomic PK-based transactions (`409 ROW_CONFLICT` guard), query cancellation (`499 QUERY_CANCELLED`), and streaming CSV/JSON exports.
- Row & table SQL generators (`INSERT`, `UPDATE`, `DELETE`, `JSON`, `SELECT columns`).
- Subpath-tolerant routing (`/explorer/<id>/`), cookie-less `AUTH_TOKEN`, iframe compatibility, `SIGTERM` graceful shutdown, and `< 20 MB` `FROM scratch` Docker image.
