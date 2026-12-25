# Stage 1: Build frontend (Vite, base: './') on native build platform
FROM --platform=$BUILDPLATFORM node:22-alpine AS web-builder
WORKDIR /src/web

COPY web/package.json web/package-lock.json ./
RUN npm ci

COPY web/ ./
RUN npx tsc --noEmit && npx vite build

# Stage 2: Cross-compile static Go binary with embedded frontend (no QEMU needed)
FROM --platform=$BUILDPLATFORM golang:1.26-alpine AS go-builder
ARG VERSION=dev
# No defaults: one would win over the platform being built, and every image would hold amd64's binary.
ARG TARGETOS
ARG TARGETARCH
RUN apk add --no-cache ca-certificates

WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download

COPY cmd/ ./cmd/
COPY internal/ ./internal/
RUN rm -rf ./internal/api/dist
COPY --from=web-builder /src/web/dist ./internal/api/dist

RUN CGO_ENABLED=0 GOOS=${TARGETOS} GOARCH=${TARGETARCH} \
    go build -trimpath -ldflags="-s -w -X main.Version=${VERSION}" -o /out/datacc ./cmd/server

# Stage 3: Minimal scratch runtime
FROM scratch
ARG VERSION=dev

LABEL org.opencontainers.image.title="datacc" \
      org.opencontainers.image.description="Lightweight PostgreSQL, Redis, Kafka & NATS web IDE and API client (< 20 MB)" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.source="https://github.com/chtcngz/datacc" \
      org.opencontainers.image.licenses="MIT"

COPY --from=go-builder /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=go-builder /out/datacc /datacc

USER 65532:65532
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 CMD ["/datacc", "-healthcheck"]

ENTRYPOINT ["/datacc"]
