<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/chtcngz/datacc/main/assets/brand/datacc-wordmark-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/chtcngz/datacc/main/assets/brand/datacc-wordmark-light.svg" />
    <img alt="datacc — PostgreSQL, Redis, Kafka & NATS Web IDE with an API client" src="https://raw.githubusercontent.com/chtcngz/datacc/main/assets/brand/datacc-wordmark-dark.svg" width="440" />
  </picture>
</p>

<p align="center">
  <strong>PostgreSQL, Redis, Kafka and NATS on one screen, with a small API client beside them.</strong><br />
  A Docker image under 20 MB, or a single program with nothing to install.
</p>

<p align="center">
  <a href="https://github.com/chtcngz/datacc/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/chtcngz/datacc/ci.yml?branch=main&label=CI&style=flat-square" /></a>
  <a href="https://hub.docker.com/r/getccapps/datacc"><img alt="Docker Hub" src="https://img.shields.io/docker/v/getccapps/datacc?sort=semver&label=Docker%20Hub&style=flat-square&color=2496ED" /></a>
  <a href="https://hub.docker.com/r/getccapps/datacc"><img alt="Image Size" src="https://img.shields.io/docker/image-size/getccapps/datacc/latest?label=image%20size&style=flat-square&color=57965c" /></a>
  <a href="https://hub.docker.com/r/getccapps/datacc"><img alt="Docker Pulls" src="https://img.shields.io/docker/pulls/getccapps/datacc?style=flat-square&color=0db7ed" /></a>
  <a href="./LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" /></a>
</p>

![A PostgreSQL table in datacc, with the database tree on the left](https://raw.githubusercontent.com/chtcngz/datacc/main/docs/images/postgres.webp)

## Get started

### On your computer

Download one file from the [latest release](https://github.com/chtcngz/datacc/releases/latest) and open it:

| System | File |
|---|---|
| Windows, in its own window | `datacc-desktop.exe` |
| Windows, in the browser | `datacc-browser.exe` |
| macOS and Linux, in the browser | `datacc-browser-macos-*.tar.gz`, `datacc-browser-linux-*.tar.gz` |

Your connections are kept in an encrypted file on your computer, and only this computer can reach datacc.

The files are not signed yet. If Windows warns at the first start, choose *More info*, then *Run anyway*. On macOS run `xattr -d com.apple.quarantine datacc` once.

### With Docker

```bash
docker run --rm -p 127.0.0.1:8080:8080 getccapps/datacc
```

Open <http://localhost:8080> and fill in the connection form. For a database on your own computer, the host is `host.docker.internal`.

To have it connected from the start, pass the connection along:

```bash
docker run --rm -p 127.0.0.1:8080:8080 \
  -e PG_HOST=host.docker.internal -e PG_USER=postgres -e PG_PASSWORD=secret \
  -e REDIS_HOST=host.docker.internal \
  getccapps/datacc
```

`KAFKA_BROKERS` and `NATS_HOST` work the same way. If others can reach the port, set `AUTH_TOKEN` too. All settings are on the [configuration page](https://github.com/chtcngz/datacc/blob/main/docs/configuration.md).

## A quick look

### PostgreSQL

Browse and edit tables like in a desktop IDE, write SQL with autocomplete, and see where a slow query spends its time. Diagrams, charts, comparison, import and export are there too.

![An SQL query and its execution plan as a tree](https://raw.githubusercontent.com/chtcngz/datacc/main/docs/images/explain.webp)

![Diagram of the tables and their foreign keys](https://raw.githubusercontent.com/chtcngz/datacc/main/docs/images/diagram.webp)

### Redis

Keys as a tree, an editor for each type, a console, Pub/Sub, the slow log and a memory analysis. If a value changed while you were editing it, datacc asks before overwriting.

![A Redis hash and the console below it](https://raw.githubusercontent.com/chtcngz/datacc/main/docs/images/redis.webp)

### Kafka

Read messages newest first or from any offset or time, follow them live, search all partitions, and see who listens to a topic, how far behind they are, and its settings. Understands Avro, Protobuf and JSON Schema. It only reads until you allow changes. [More](https://github.com/chtcngz/datacc/blob/main/docs/kafka.md)

![A Kafka message opened as JSON](https://raw.githubusercontent.com/chtcngz/datacc/main/docs/images/kafka.webp)

### NATS

Streams, consumers, messages, KV buckets and objects. Browsing never consumes a message, and changes are off until you allow them. [More](https://github.com/chtcngz/datacc/blob/main/docs/nats.md)

![A message of a NATS stream](https://raw.githubusercontent.com/chtcngz/datacc/main/docs/images/nats.webp)

### API client

Send requests, keep them in collections, paste a `curl` command or import from Postman.

![A request and its JSON answer](https://raw.githubusercontent.com/chtcngz/datacc/main/docs/images/api-client.webp)

## Learn more

| | |
|---|---|
| [Features](https://github.com/chtcngz/datacc/blob/main/docs/features.md) | Everything each screen can do |
| [Configuration](https://github.com/chtcngz/datacc/blob/main/docs/configuration.md) | Environment variables, Kubernetes, reverse proxy, `iframe` |
| [HTTP API](https://github.com/chtcngz/datacc/blob/main/docs/http-api.md) | The endpoints behind the interface |
| [Contributing](https://github.com/chtcngz/datacc/blob/main/CONTRIBUTING.md) | Development, releases, brand assets |
| [Security](https://github.com/chtcngz/datacc/blob/main/SECURITY.md) | Reporting a vulnerability |

datacc is also built into [Rıhtım](https://github.com/chtcngz/rihtim), a desktop app for Docker Compose projects.

Licensed under the [MIT License](https://github.com/chtcngz/datacc/blob/main/LICENSE).
