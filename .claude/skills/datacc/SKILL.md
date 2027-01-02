---
name: datacc
description: Where things are in datacc, how to run and test it, and its traps. Use at the start of any work on datacc's code (a fix, a new feature, a screen, PostgreSQL, Redis, Kafka, NATS or the API client) instead of exploring the repository or reading SPEC.md whole.
---

# Working on datacc

One Go program (`cmd/server`) with a React page inside it; Rıhtım shows it in a frame. `cmd/app` is the same for people's own computers.

| Subject | Go | Page (`web/src`) | Endpoints in SPEC.md |
| --- | --- | --- | --- |
| Routes, limits, login | `internal/api/server.go`, `handlers.go` | `App.tsx` (tabs, rail, state), `api.ts`, `types.ts` | 5.1, 5.2 |
| PostgreSQL | `internal/db` | `components/{SchemaExplorer,ConsolePane,ResultsGrid}.tsx`, `grid*.ts`, `sql*.ts` | 5.3 to 5.7 |
| PostgreSQL server (activity, sizes) | `internal/db/{activity,sizes}.go` | `components/Pg*.tsx`, `serverActivity.ts` | 5.5.1 |
| Redis | `internal/redis` (client of our own) | `components/Redis*.tsx`, `redis*.ts` | 5.8 |
| Kafka, NATS | `internal/kafka`, `internal/natsstudio` | `components/{Kafka,Nats}*.tsx`, `web/public/panels/{kafka,nats}` | 5.9, 5.10 |
| SSH tunnel of all four | `internal/sshtunnel` (`sshtest`: a server for tests) | `ssh.ts`, `components/{SshForm,HostKeyDialog}.tsx` | 5.2.1 |
| API client | `internal/httpclient` | `components/Http*.tsx`, `http*.ts` (`httpRequest`: the request and curl, `httpStore`: collections, `httpAnswer`: cookies and the filter, `httpCode`: as code); `openApi.ts`, `httpService.ts`: requests from a service's OpenAPI document | 5.11, 5.12 |
| In Rıhtım's frame | `internal/api/origin.go` | `palette.ts`, `panelAddress.ts` | 4, 5.12 |
| Colors, sizes | | `theme.css`, `palettes.css` | |

**SPEC.md is long: read one section.** `grep -n '^#' SPEC.md`, then `sed -n '<from>,<to>p' SPEC.md`. The same for `App.tsx` and `theme.css`:
search first, read the part. A changed endpoint or variable changes its section in the same pull request; what users see, `docs/`.

## Run and test

See it: skill `screenshots`. Its servers also serve the tests that need real ones (they skip without):

```bash
node scripts/shots.mjs up
export DATACC_TEST_PG_HOST=127.0.0.1 DATACC_TEST_PG_PORT=25432 DATACC_TEST_PG_PASSWORD=secret DATACC_TEST_REDIS_PORT=26379
go test ./internal/redis -run TestName                                    # Go, one test
cd web && node --test --experimental-strip-types tests/gridPaste.test.ts  # the page's logic; *.test.cjs open a page in a browser
```

At the end: skill `pull-request`.

## Rules that break easily

- Nothing in the browser's storage and no cookies; passwords only in memory (`cmd/app` alone keeps them, through `internal/keep`).
- A new connection to a server is dialed through `params.Dial`, not `net.Dialer`: otherwise it goes past the SSH tunnel.
- Paths are relative (`./api/…`): behind Rıhtım's proxy datacc is not at `/`.
- The Docker image stays under 20 MB: measure a new Go dependency first.
- `npm run build` overwrites `internal/api/dist/index.html`, a committed placeholder: `git checkout` it before you commit. The scripts do.
- Grid rows are exactly 26 px high (the list is virtual), and nothing may float over rows.
- Shortcuts in texts go through `keyHint()`; a test asks for it.
- A tree row opens with one click; a table's (or view's) only with its arrow: a click selects it, a double click opens its rows. No existing feature is dropped in a redesign.
- Older Rıhtıms install a new datacc by themselves: what they rely on (SPEC 4 and 5.12, variables, addresses) stays as it was.
- Merging to main publishes nothing; merging `chore(main): release X.Y.Z` does, and needs the owner's OK. Do not touch `VERSION` or
  `CHANGELOG.md`: release-please writes them.
- Tests of datacc inside the real window are in the rihtim repository (`scripts/ui-test`).

Update this file in the pull request that moves something or finds a new trap.
