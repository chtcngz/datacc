# What datacc can do

The full list, screen by screen. A short tour with pictures is in the [README](../README.md).

## SSH tunnel
- PostgreSQL, Redis, Kafka and NATS can be reached through an SSH server ("Connect through an SSH tunnel" in the connection dialog, or the SSH tab of a data source), with a password or a private key (OpenSSH or PEM, with or without a passphrase).
- Host and port are then as the SSH server sees them: `127.0.0.1` is that server itself. The brokers and the Schema Registry of a Kafka are reached the same way.
- The first time, datacc shows the key of the SSH server and asks. It asks again, with a warning, if the key changes.
- No port is opened on your computer. A tunnel that breaks is opened again with the next request.
- Not supported: several SSH servers in a row, an SSH agent, PuTTY's `.ppk` files (PuTTYgen exports them as OpenSSH).

## PostgreSQL
- **All databases of the connection:** every database on the server is in the tree and opens on click; each table tab and console keeps its own database, and a console switches with the selector in its toolbar.
- **Schema Explorer:** Database → Schema → Table/View/MatView/Foreign Table → Columns (color-coded type icons, `PK`/`NN` badges) & Indexes; search/filter; hover quick-open; the filter is always there; right-click actions (`Open Data`, `SELECT columns`, `INSERT` / `UPDATE` / `DELETE` templates, `View DDL`, `Copy Quoted Name`).
- **SQL Console:** Multi-tab CodeMirror 6 editor with PostgreSQL highlighting and schema-aware autocomplete, `Ctrl+Enter` / `Cmd+Enter` execution, active query cancellation (`POST /api/query/{queryId}/cancel`), safe `Format SQL`, **`Explain`** (`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` visual execution plan tree with timing bars & buffer stats), and in-memory **Query History**. Every statement of a run has its own result tab; `Tx: Manual` with Commit / Rollback; a warning before `UPDATE` / `DELETE` without `WHERE`; an error tells its line and column, and a button puts the cursor there; find and replace (`Ctrl+F`); open tabs survive a page reload (kept in server memory).
- **Navigation:** Search everywhere (`Shift` twice, on every screen) finds tables, columns, routines, Redis keys, Kafka topics, NATS streams and buckets, and actions, of all the servers datacc is connected to; `Tab` goes to the list of one kind. Redis is looked through a part at a time with pauses, so a server with millions of keys is not slowed down; a key's full name finds it at once, and `*` stands for anything. Also recent tabs (`Ctrl+E`), query history (`Ctrl+Alt+E`), and from the tree, the console or the grid: open data (`F4`), DDL (`Ctrl+B`), quick documentation (`Ctrl+Q`). Pinned tabs and results, code folding, grow and shrink the selection (`Ctrl+W` / `Ctrl+Shift+W`, or `Shift+Alt+Right` / `Shift+Alt+Left` in a browser, which closes its tab on `Ctrl+W`).
- **Editor keys (IntelliJ's):** in the SQL console, the JSON editors and the DDL view. Select a column with `Alt`+drag or the middle button, or turn on column selection mode (`Alt+Shift+Insert`) for dragging and `Shift`+arrows; a copied column is pasted one line to each caret. More carets: `Alt+Shift`+click, `Ctrl` twice and held with `↑`/`↓`, `Alt+J` for the next same text (`Alt+Shift+J` leaves the last one out, `Ctrl+Alt+Shift+J` takes all), `Alt+Shift+G` at the ends of the selected lines; `Escape` goes back to one. Lines: duplicate `Ctrl+D`, delete `Ctrl+Y` (redo is `Ctrl+Shift+Z`), move `Alt+Shift+↑/↓`, join `Ctrl+Shift+J`, new line `Shift+Enter` / `Ctrl+Alt+Enter`, comment `Ctrl+/` / `Ctrl+Shift+/`, toggle case `Ctrl+Shift+U`; go to line `Ctrl+G`, matching bracket `Ctrl+Shift+M`, fold `Ctrl+-` / `Ctrl+=` (all with `Shift`).
- **Structure:** Functions, types and triggers in the tree; create and modify tables, rename and drop objects through dialogs that show their SQL first. Import of Excel (`.xlsx`), CSV, TSV and JSON files into a table or a new one. Query parameters (`:name`, `$1`, `${name}`) are asked for before a run.
- **Diagram:** `Show Diagram` on a schema or a table draws the tables and their foreign keys; drag, zoom, keys only, save as SVG.
- **Compare:** `Compare With…` on a schema or a table shows the differences in structure or data, across databases of the server, and writes the script that makes one side like the other.
- **Server Activity:** `Server` in the top bar (also in the search and on the right-click menu of the data source) shows what every connection of the server does: running queries with their duration, who waits for whose lock as a tree, and transactions left open. A query can be stopped or a connection ended; each asks once more, and only what was shown is stopped. It is read every 2 seconds while the dialog is open. A user without `pg_read_all_stats` sees that others are there, not what they do. PostgreSQL 10 or later.
- **Table and Index Sizes:** in the same dialog, for each database: what the rows, long values and indexes of a table take, dead rows, and how often queries read it; indexes that no query uses and nothing else needs, with a `Drop…` that only writes the script into a console. A table that somebody has locked does not keep the list waiting.
- **Chart:** Bars, lines or dots from the rows of any result, with sums or averages, a series for each value of a column, and save as SVG.
- **Data Editor Grid & Value Editor:** Virtualized TanStack Table with resizable, movable and pinnable columns, sorting by several columns (`Alt`+click), sums of the selected cells, quick filter, DataGrip-style selection (row numbers, headers for columns, `Ctrl`/`Shift`+click, drag, `Shift`+arrows, `Ctrl+A`), typing over a cell, filtering by a cell's value, foreign key navigation (`F4`, and the rows that reference a row), `Ctrl+F5` reload, editing cells of `JOIN` results, `Grid`, `Record` (`Ctrl+Shift+Enter`), `Transpose` and `Chart` views side by side on the toolbar, `Save` and `Revert` that appear with the first unsaved change, server-side pagination (`Prev`/`Next` with `LIMIT`/`OFFSET`, docked in the bar below the grid; also for the result of a query in a console), direct in-cell editing (`NULL`/`DEFAULT`/bool chips, top-right amber dirty triangle), right-docked **Value Editor** (`Format JSON`/`Minify`), atomic PK-based transactions (`DELETE` → `UPDATE` → `INSERT`, `409 ROW_CONFLICT` guard, DML preview modal).
- **JSON everywhere:** Every JSON value (cells, Redis values, HTTP answers, Kafka and NATS messages) is colored, opens and closes by depth, and is copied whole or one part at a time, its numbers as they were written.
- **Copy, paste and export:** **Copy as** on the toolbar sets what `Ctrl+C` makes of the selected cells, and stays: SQL `INSERT` (one per row or one statement), `UPDATE`, `DELETE`, CSV, TSV, JSON or Markdown. Only the selected columns are written; one cell alone is copied as its value. `Ctrl+V` stages the clipboard's cells (from datacc, Excel or any tab-separated text) from the selected cell on: one value fills all the selected cells, and rows without a place below become new rows. Numbers with a decimal comma (`10,5`) are understood in decimal columns; one that could mean two numbers (`10,500`) is read as the other cells or your computer's language has it, or refused. The export button saves the selected rows, the rows in view or the whole table (up to `100,000` rows, with its filter and order) as Excel (`.xlsx`), CSV or JSON; the first two also in the other formats. In Excel files, numbers with more than 15 digits and times with a time zone are texts, because Excel would change them.
- **Lossless PostgreSQL Types:** Preserves `NULL` vs `""`, exact `NUMERIC`/`BIGINT` precision, `UUID`, `TIMESTAMPTZ`, `JSON`/`JSONB` (including `'null'::jsonb` vs SQL `NULL`), `ARRAY`, and `BYTEA`.

## Redis
- **Key Explorer:** Safe `SCAN`-based (never `KEYS *`) `:` namespace tree (a folder with a single key in it is written together with it) and flat list view, logical DB selector (`db0..dbN`), glob pattern filter (`user:*`), color-coded type badges (`STR`, `HASH`, `LIST`, `SET`, `ZSET`, `STRM`), the time left (`3h 21m`; the exact seconds in the tooltip), cursor pagination (`Load More`), and right-click menu. A search goes on until it finds keys or has read them all, and can be stopped. Names are in natural order (`user:2` before `user:10`), and the listed keys stay after an edit.
- **Type-Specific Editors:**
  - `STRING`: JSON auto-detection, `Format JSON`/`Minify`, binary hex preview, automatic **`KEEPTTL`** preservation when editing values.
  - `HASH`, `LIST` (`LPUSH`/`RPUSH`/`LSET`/Lua-free index remove), `SET`, `ZSET`.
  - `STREAM`: Inspect entries, start a new stream, add entries (`XADD`), and delete entries (`XDEL`).
  - Inline **TTL editor** (`EXPIRE` / `PERSIST`), inline **Key Rename** (`RENAMENX`), and `+ New Key` modal.
  - **No silent overwrites:** a change is saved only if what it replaces is still as you saw it (`WATCH`/`MULTI`). Otherwise datacc shows the current value and lets you overwrite or reload, and a key that expired or was deleted does not come back by itself.
- **Memory Analysis:** which kinds of keys (`user:*:profile`) take the memory, the largest keys, types, and keys that never expire. Small paced steps that slow down when Redis is busy; stops after 50,000 keys with an estimate for the rest.
- **Pub/Sub:** listen to channels and patterns (`news user:*`) on a connection of its own, filter, publish, and list active channels. Messages that come too fast are counted, not queued in Redis; a subscription that floods ends by itself.
- **Live commands:** every command that programs send to Redis (`MONITOR`), with time, database, client and values, a filter, and how often each command came. Watching costs Redis some speed, so only one can watch, for 10 seconds to 5 minutes, and it does not start on a busy server and ends when it gets busy (over 5,000 commands or 2 MB a second).
- **CLI Console & Server `INFO`:** The console, Pub/Sub and Live commands share the lower panel, which stays a strip until one of them is clicked. Interactive `redis:db0>` console with command history (`ArrowUp`/`ArrowDown`), quick chips (`PING`, `DBSIZE`, `INFO server`), latency readout, and a `Server` dialog with sectioned live `INFO` stats.
- **TLS:** custom CA, client certificate (mTLS) and server name, as PEM text or files in the connection dialog, or from the environment.
- **Slow Log:** the commands the server found slow (`SLOWLOG`), with duration, client, filter and sorting. The threshold can be changed and the log cleared there.

## Kafka
- **Reads like a visitor:** never joins a consumer group, commits an offset or creates a topic, and shows only committed transactions (`read_committed`). Works with Apache Kafka and Redpanda.
- **Messages:** topics with favorites and live record counts, all partitions in one list with the newest first (or the oldest), start by offset or time, live follow, scan of all partitions by text, regex or JSONPath, comparison of two records, JSON/CSV export.
- **Inside a topic:** who listens to it and how far behind, the offsets of each partition, and its settings with where each value comes from.
- **Schema Registry:** decodes Avro, Protobuf and JSON Schema (references included) without losing a digit; the raw bytes stay at hand.
- **Consumer groups & cluster:** lag per partition with its history, members, broker health, missing replicas, message rate and disk use.
- **Changes only if allowed:** create, expand, configure and delete topics, send messages, reset offsets, delete groups, ACLs. Off by default, and each change other than creating a topic asks for its target to be typed.
- **Security:** TLS, mTLS, SASL PLAIN and SCRAM.
- Details and limits: [docs/kafka.md](kafka.md).

## NATS
- **Reads without a trace:** streams, consumers, messages, KV buckets with their history, objects, server reports and a live sample. Browsing never consumes or acknowledges a message.
- **Changes in two steps:** off until allowed. Each one is previewed with the state it was planned on and confirmed by typing a code (one click when it only creates something); if the target changed in between, nothing is done.
- **Deleting a stream** needs a current snapshot that you have downloaded. The stream is closed to its writers first and compared again, so that no confirmed message is lost. Snapshots (`.rnats`, up to 64 MiB) are restored from the same screen.
- **Logins:** user and password, token, `.creds`, TLS and client certificates, JetStream domains.
- Details and limits: [docs/nats.md](nats.md).

## API client
- The last button of the rail, and a link on the connection dialog: it needs no connection.
- Laid out as in Postman: a list of methods (another one can be written), the address, and under it Params, Authorization (Bearer, Basic, API key), Headers, Body and Settings. The answer is under the request or beside it.
- The address and the params are the same thing: a change of one shows in the other. Params, headers and form fields have descriptions, can be switched off, and can be edited as one text.
- The body is form-data with files, x-www-form-urlencoded, raw (JSON, text, XML, HTML, JavaScript), a file, or a GraphQL query with its variables.
- Requests are saved in collections with folders.
- The answer with its status, time, size and headers; JSON is formatted without rounding its numbers, or shown as a table; pages (without their scripts and what they fetch) and images are shown, other bytes as hex. The cookies it sets have a list of their own.
- Search in an answer, or filter JSON with a path: `$.items[*].id`, `$..id`, `$.items[?(@.price > 50)]`.
- Any request as code: cURL, PowerShell, JavaScript, Python and Go. Logins are hidden on the screen and are in what is copied.
- Paste a `curl` command into the address. Import Postman collections and environments, and export them (without passwords and tokens; addresses and bodies are exported as they are). Scripts of a collection are not run.
- Import an OpenAPI 3 or Swagger 2 document (JSON): a request for each operation, in folders by its tag, with an example of its body and a description of each parameter. A login it asks for becomes a variable (`{{token}}`).
- A `{name}` in the path of an address has its value under Params.
- `{{name}}` takes its value from the chosen environment.
- Requests go out from datacc, not from the browser: no CORS, and services of the same Docker network are reached by their names. `HTTP_CLIENT=false` turns it off where people who open datacc should not reach that network.
- Collections and history are in memory, as everything else: export what you want to keep. Up to 10 MB of an answer, 20 MB of a file.
