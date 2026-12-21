# Security Policy

## Security Model
`datacc` is designed to run as a lightweight, ephemeral sidecar:
- **In-memory only:** Database credentials and `AUTH_TOKEN` are never written to disk, cookies, `localStorage`, or `sessionStorage`.
- **Constant-time auth:** When `AUTH_TOKEN` is configured, all `/api/*` endpoints except `/api/health` validate tokens using `crypto/subtle.ConstantTimeCompare`.
- **Query URL scrubbing:** Initial `?token=...` parameters are read into memory and immediately stripped from the URL bar with `history.replaceState`.
- **SQL injection protection:** Visual mutations (`POST /api/data/mutate`) validate target tables and primary keys against `pg_catalog`, double-quote all identifiers, and bind every value using parameterized queries (`$1, $2, ...`).
- **Hardened container:** Runs `FROM scratch` as non-root `USER 65532:65532` with no shell, package manager, or unnecessary OS binaries.

## Reporting a Vulnerability
Please do **not** open a public GitHub issue for security vulnerabilities.
Instead, use GitHub's **Private Vulnerability Reporting** feature on the repository (`Security` tab → `Report a vulnerability`), including steps to reproduce and potential impact.
