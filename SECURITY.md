# Security Policy

## Security Model
`datacc` is designed to run as a lightweight, ephemeral sidecar:
- **In-memory only:** Database credentials and `AUTH_TOKEN` are never written to disk, cookies, `localStorage`, or `sessionStorage`.
- **Own page only:** Without an `AUTH_TOKEN`, the API answers only datacc's own page, at an address of its own ([Who may use it](docs/configuration.md#who-may-use-it)).
- **Saved secrets stay with their server:** a remembered password or certificate is used only for the host, port and user it was entered for.
- **SSH tunnels:** an SSH server that is not known, or has another key than before, is shown with its fingerprint. Nothing is sent to it until you accept it.
- **Constant-time auth:** When `AUTH_TOKEN` is configured, all `/api/*` endpoints except `/api/health` validate tokens using `crypto/subtle.ConstantTimeCompare`.
- **Query URL scrubbing:** Initial `?token=...` parameters are read into memory and immediately stripped from the URL bar with `history.replaceState`.
- **SQL injection protection:** Visual mutations (`POST /api/data/mutate`) validate target tables and primary keys against `pg_catalog`, double-quote all identifiers, and bind every value using parameterized queries (`$1, $2, ...`).
- **Hardened container:** Runs `FROM scratch` as non-root `USER 65532:65532` with no shell, package manager, or unnecessary OS binaries.

The programs for people's own computers (`cmd/app`) differ in this:
- **Encrypted storage:** saved connections, tabs and API requests are in one AES-256-GCM file. The key is in the system's password store; without one, nothing is written. The page never gets a saved secret back, and a saved secret is only used for the host, port and user it was saved for.
- **Local only:** they listen on `127.0.0.1`, at a path that starts with a random secret, and check `Host` and `Origin`. The browser is opened with an address that works once, for 60 seconds, so the secret is not on a command line.
- They do not protect against other programs that run as the same user of the computer.

## Reporting a Vulnerability
Please do **not** open a public GitHub issue for security vulnerabilities.
Instead, use GitHub's **Private Vulnerability Reporting** feature on the repository (`Security` tab → `Report a vulnerability`), including steps to reproduce and potential impact.
