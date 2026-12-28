# HTTP API

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `GET` | `/api/health` | Public | Fast non-blocking health probe (`dbConnected`, `redisConnected`, `kafkaConnected`, `natsConnected`, `authRequired`, `defaultTheme`) |
| `GET` | `/api/session` | Token | Current PostgreSQL session info |
| `POST` | `/api/session/connect` | Token | Open in-memory PostgreSQL connection |
| `GET` | `/api/schema` | Token | Bulk `pg_catalog` schema/table/column/index tree |
| `GET` | `/api/table/ddl` | Token | Generate `CREATE TABLE` / `CREATE VIEW` / constraint & index DDL |
| `POST` | `/api/query` | Token | Execute SQL with lossless type conversion & editability metadata; `limit` and `offset` choose the page of rows |
| `POST` | `/api/query/{queryId}/cancel` | Token | Cancel an active PostgreSQL query |
| `GET` | `/api/activity` | Token | What the connections of the PostgreSQL server do, and who waits for whom |
| `POST` | `/api/activity/stop` | Token | Stop the query of a connection (`cancel`) or end the connection (`terminate`), if it is still the one that was shown |
| `GET` | `/api/sizes` | Token | Sizes and use of the tables and indexes of a database (`?database=`) |
| `POST` | `/api/data/mutate` | Token | Atomic PK-based bulk `DELETE` → `UPDATE` → `INSERT` transaction |
| `POST` | `/api/export` | Token | Streaming CSV / JSON / Excel export (up to `100,000` rows) |
| `POST` | `/api/xlsx` | Token | Makes an Excel file of the rows in the body |
| `GET` | `/api/redis/session` | Token | Current Redis session & stats |
| `POST` | `/api/redis/session/connect` | Token | Open in-memory Redis connection |
| `POST` | `/api/redis/db` | Token | Switch active Redis logical DB (`SELECT`) |
| `GET` | `/api/redis/keys` | Token | `SCAN` keys + pipelined `TYPE`/`TTL`; with a pattern it reads on until `count` match or 200 ms have passed (`scanned`: keys read) |
| `GET` / `PUT` / `DELETE` | `/api/redis/key` | Token | Inspect, create/update/rename/TTL/mutate (`xadd`/`xdel`), or delete keys |
| `POST` | `/api/redis/command` | Token | Execute arbitrary Redis command |
| `GET` | `/api/redis/info` | Token | Parsed live Redis `INFO` metrics |
| `POST` | `/api/redis/monitor` | Token | Watch the commands that Redis runs for some `seconds` (server-sent events) |
| `POST` | `/api/redis/pubsub/subscribe` | Token | Listen to `channels` and `patterns` (server-sent events) |
| `POST` | `/api/redis/pubsub/publish` | Token | Publish a `message` to a `channel` |
| `GET` | `/api/redis/pubsub/channels` | Token | Channels that somebody listens to |
| `GET` | `/api/redis/memory` | Token | One page of the memory analysis (`pattern`, `cursor`) |
| `GET` / `PUT` / `DELETE` | `/api/redis/slowlog` | Token | Read the slow log, set its threshold (`slowerThanUs`), or clear it |
| `GET` | `/api/kafka/session` | Token | Current Kafka connection, without its secrets |
| `POST` | `/api/kafka/session/connect` | Token | Open in-memory Kafka connection |
| `GET` | `/api/kafka/cluster`, `groups`, `records`, `counts`, `listeners`, `lag`, `members`, `stats`, `health` | Token | What the Kafka screen shows |
| `POST` | `/api/kafka/manage` | Token | One confirmed change, if changes are allowed |
| `GET` | `/api/nats/session` | Token | Current NATS connection, without its secrets |
| `POST` | `/api/nats/session/connect`, `open`, `disconnect` | Token | Set, use and end the in-memory NATS connection |
| `POST` | `/api/nats/run` | Token | One read, the preview of a change, or its confirmation |
| `POST` | `/api/nats/text`, `payload`, `archive`, `archive/saved`, `upload` | Token | Whole answers, payloads and stream snapshots |
| `POST` | `/api/http/send` | Token | Send a request of the API client |
| `GET`, `PUT` | `/api/http/store` | Token | Its collections, environments and history, in memory |

For the full request/response schema, see [SPEC.md](../SPEC.md).
