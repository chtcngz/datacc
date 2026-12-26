package main

import (
	"context"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"datacc/internal/api"
	"datacc/internal/db"
	"datacc/internal/kafka"
	"datacc/internal/natsstudio"
	"datacc/internal/redis"
)

// Version is injected at build time via -ldflags "-X main.Version=<semver>".
var Version = "dev"

type appConfig struct {
	pg           db.ConnectParams
	redis        redis.ConnectParams
	kafka        kafka.Params
	nats         natsstudio.Profile
	natsLogins   []natsstudio.Login
	listenAddr   string
	port         string
	authToken    string
	allowedHosts []string
	defaultTheme string
	// defaultEngine is the engine shown first where both are connected.
	defaultEngine string
	noHTTPClient  bool
}

func main() {
	healthcheck := flag.Bool("healthcheck", false, "run HTTP healthcheck against local /api/health and exit")
	showVersion := flag.Bool("version", false, "print datacc version and exit")
	flag.Parse()

	if *showVersion {
		fmt.Printf("datacc %s\n", Version)
		os.Exit(0)
	}

	cfg := loadConfig()

	if *healthcheck {
		os.Exit(runHealthcheck(cfg.port))
	}

	rootCtx := context.Background()
	dbMgr := db.NewManager(rootCtx, cfg.pg)
	redisMgr := redis.NewManager(rootCtx, cfg.redis)

	kafkaMgr, err := kafka.NewManager(cfg.kafka)
	if err != nil {
		// The others still open, and the form can connect to Kafka.
		log.Printf("config: Kafka cannot be opened: %v", err)
	}

	natsSvc := natsstudio.NewService(rootCtx, cfg.nats, cfg.natsLogins)

	apiSrv, err := api.NewServer(dbMgr, api.Config{
		AuthToken:     cfg.authToken,
		AllowedHosts:  cfg.allowedHosts,
		DefaultTheme:  cfg.defaultTheme,
		DefaultEngine: cfg.defaultEngine,
		Version:       Version,
		Redis:         redisMgr,
		Kafka:         kafkaMgr,
		NATS:          natsSvc,
		NoHTTPClient:  cfg.noHTTPClient,
	})
	if err != nil {
		dbMgr.Close()
		redisMgr.Close()
		log.Fatalf("server: failed to initialize API server: %v", err)
	}

	httpSrv := &http.Server{
		Addr:              cfg.listenAddr,
		Handler:           apiSrv.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGTERM, syscall.SIGINT)
	defer signal.Stop(sigCh)

	errCh := make(chan error, 1)
	go func() {
		log.Printf("server: listening on %s (version=%s, authRequired=%t, pgAuto=%t, redisAuto=%t, kafkaAuto=%t, natsAuto=%t, defaultTheme=%s)",
			cfg.listenAddr, Version, cfg.authToken != "", dbMgr.IsAutoConnected(), redisMgr.IsAutoConnected(), kafkaMgr.Info().AutoConnected, natsSvc.Info().AutoConnected, normalizeTheme(cfg.defaultTheme))
		if err := httpSrv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
		close(errCh)
	}()

	select {
	case err := <-errCh:
		dbMgr.Close()
		redisMgr.Close()
		if err != nil {
			log.Fatalf("server: listen failed: %v", err)
		}
		return
	case sig := <-sigCh:
		log.Printf("server: received signal %s, shutting down gracefully", sig)
	}

	// 1. Cancel all active running queries, and the subscriptions, which would not end by themselves.
	dbMgr.CancelAll()
	redisMgr.EndSubscriptions()

	// 2. Gracefully shut down HTTP server (max 5s timeout).
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := httpSrv.Shutdown(shutdownCtx); err != nil {
		log.Printf("server: HTTP shutdown warning: %v", err)
	}

	// 3. Close database, Redis, Kafka & NATS connections.
	dbMgr.Close()
	redisMgr.Close()
	kafkaMgr.Close()
	natsSvc.Close()

	// 4. Clean exit log.
	log.Printf("server: shutdown complete")
}

func runHealthcheck(port string) int {
	client := &http.Client{Timeout: 2 * time.Second}
	url := fmt.Sprintf("http://127.0.0.1:%s/api/health", port)
	resp, err := client.Get(url)
	if err != nil {
		return 1
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusOK {
		return 0
	}
	return 1
}

func loadConfig() appConfig {
	pgPort := 5432
	if raw := strings.TrimSpace(os.Getenv("PG_PORT")); raw != "" {
		if p, err := strconv.Atoi(raw); err == nil && p >= 1 && p <= 65535 {
			pgPort = p
		} else {
			log.Printf("config: invalid PG_PORT %q, falling back to 5432", raw)
		}
	}

	port := strings.TrimSpace(os.Getenv("PORT"))
	if port == "" {
		port = "8080"
	}

	listenAddr := strings.TrimSpace(os.Getenv("LISTEN_ADDR"))
	if listenAddr == "" {
		listenAddr = ":" + port
	} else if strings.TrimSpace(os.Getenv("PORT")) == "" {
		if _, p, err := net.SplitHostPort(listenAddr); err == nil && p != "" {
			port = p
		}
	}

	redisPort := 6379
	if raw := strings.TrimSpace(os.Getenv("REDIS_PORT")); raw != "" {
		if p, err := strconv.Atoi(raw); err == nil && p >= 1 && p <= 65535 {
			redisPort = p
		} else {
			log.Printf("config: invalid REDIS_PORT %q, falling back to 6379", raw)
		}
	}
	redisDB := 0
	if raw := strings.TrimSpace(os.Getenv("REDIS_DB")); raw != "" {
		if d, err := strconv.Atoi(raw); err == nil && d >= 0 && d <= 255 {
			redisDB = d
		}
	}
	redisTLSRaw := strings.ToLower(strings.TrimSpace(os.Getenv("REDIS_TLS")))
	redisTLS := redisTLSRaw == "true" || redisTLSRaw == "1"

	natsProfile, natsLogins := natsConfig()
	return appConfig{
		pg: db.ConnectParams{
			Host:     strings.TrimSpace(os.Getenv("PG_HOST")),
			Port:     pgPort,
			User:     envOrDefault("PG_USER", "postgres"),
			Password: os.Getenv("PG_PASSWORD"),
			Database: envOrDefault("PG_DATABASE", "postgres"),
			SSLMode:  envOrDefault("PG_SSLMODE", "prefer"),
			Limits: db.Limits{
				StatementTimeoutSec: envInt("PG_STATEMENT_TIMEOUT"),
				LockTimeoutSec:      envInt("PG_LOCK_TIMEOUT"),
				IdleTxTimeoutSec:    envInt("PG_IDLE_TX_TIMEOUT"),
				MaxConnections:      envInt("PG_MAX_CONNECTIONS"),
				MaxQueries:          envInt("PG_MAX_QUERIES"),
				ReadOnly:            envBool("PG_READ_ONLY"),
				GiveWay:             envBool("PG_GIVE_WAY"),
				Live:                envBool("PG_LIVE"),
			},
		},
		redis: redis.ConnectParams{
			Host:     strings.TrimSpace(os.Getenv("REDIS_HOST")),
			Port:     redisPort,
			Username: strings.TrimSpace(os.Getenv("REDIS_USERNAME")),
			Password: os.Getenv("REDIS_PASSWORD"),
			DB:       redisDB,
			TLS:      redisTLS,

			TLSCA:         envFile("REDIS_TLS_CA_FILE"),
			TLSCert:       envFile("REDIS_TLS_CERT_FILE"),
			TLSKey:        envFile("REDIS_TLS_KEY_FILE"),
			TLSServerName: os.Getenv("REDIS_TLS_SERVER_NAME"),
		},
		kafka:         kafkaConfig(),
		nats:          natsProfile,
		natsLogins:    natsLogins,
		listenAddr:    listenAddr,
		port:          port,
		authToken:     os.Getenv("AUTH_TOKEN"),
		allowedHosts:  strings.Split(os.Getenv("ALLOWED_HOSTS"), ","),
		defaultTheme:  normalizeTheme(envOrDefault("DEFAULT_THEME", "dark")),
		defaultEngine: os.Getenv("DEFAULT_ENGINE"),
		noHTTPClient:  httpClientOff(),
	}
}

// kafkaConfig reads KAFKA_*. A PEM is given as a file (KAFKA_TLS_CA_FILE) or as its text (KAFKA_TLS_CA).
func kafkaConfig() kafka.Params {
	return kafka.Params{
		Brokers:   strings.TrimSpace(os.Getenv("KAFKA_BROKERS")),
		Own:       strings.TrimSpace(os.Getenv("KAFKA_OWN_BROKER")),
		TLS:       envOn("KAFKA_TLS"),
		CA:        envText("KAFKA_TLS_CA"),
		Cert:      envText("KAFKA_TLS_CERT"),
		Key:       envText("KAFKA_TLS_KEY"),
		Mechanism: strings.ToUpper(strings.TrimSpace(os.Getenv("KAFKA_SASL_MECHANISM"))),
		Username:  os.Getenv("KAFKA_SASL_USERNAME"),
		Password:  os.Getenv("KAFKA_SASL_PASSWORD"),

		Registry:         strings.TrimSpace(os.Getenv("KAFKA_REGISTRY_URL")),
		RegistryUser:     os.Getenv("KAFKA_REGISTRY_USERNAME"),
		RegistryPassword: os.Getenv("KAFKA_REGISTRY_PASSWORD"),
		RegistryCA:       envText("KAFKA_REGISTRY_CA"),

		Manage: envOn("KAFKA_MANAGE"),
	}
}

// natsConfig reads NATS_*. As for Kafka, a certificate, a key or a .creds file is a file (NATS_CREDS_FILE)
// or its text (NATS_CREDS). NATS_LOGINS are several, as JSON, to try in turn: [{"user":"a","password":"b"},
// {"token":"t"},{"creds":"..."},{}], where {} is none.
func natsConfig() (natsstudio.Profile, []natsstudio.Login) {
	p := natsstudio.Profile{
		Host:     strings.TrimSpace(os.Getenv("NATS_HOST")),
		Port:     4222,
		Domain:   strings.TrimSpace(os.Getenv("NATS_DOMAIN")),
		TLS:      envOn("NATS_TLS"),
		First:    envOn("NATS_TLS_FIRST"),
		CA:       envText("NATS_TLS_CA"),
		Cert:     envText("NATS_TLS_CERT"),
		Key:      envText("NATS_TLS_KEY"),
		User:     os.Getenv("NATS_USER"),
		Password: os.Getenv("NATS_PASSWORD"),
		Token:    os.Getenv("NATS_TOKEN"),
		Creds:    envText("NATS_CREDS"),
		Write:    envOn("NATS_MANAGE"),
	}
	if port := envInt("NATS_PORT"); port != nil {
		p.Port = *port
	}
	// The very certificate the server has, trusted whoever signed it and whatever names it holds.
	if text := envText("NATS_TLS_PINNED_CERT"); text != "" {
		if block, _ := pem.Decode([]byte(text)); block != nil {
			p.Pinned, _ = x509.ParseCertificate(block.Bytes)
		}
		if p.Pinned == nil {
			log.Printf("config: NATS_TLS_PINNED_CERT is not a certificate, using the CAs")
		}
	}
	var logins []natsstudio.Login
	if text := os.Getenv("NATS_LOGINS"); text != "" {
		if err := json.Unmarshal([]byte(text), &logins); err != nil {
			log.Printf("config: NATS_LOGINS is not a JSON list of logins") // the error could quote a password
			logins = nil
		}
	}
	return p, logins
}

// envText is the content of the file that key_FILE names, else the text in key.
func envText(key string) string {
	if text := envFile(key + "_FILE"); text != "" {
		return text
	}
	return os.Getenv(key)
}

// httpClientOff: HTTP_CLIENT=false (or 0).
func httpClientOff() bool {
	v := envBool("HTTP_CLIENT")
	return v != nil && !*v
}

func envOn(key string) bool {
	v := envBool(key)
	return v != nil && *v
}

// envInt is nil where the variable is not set or not a number.
func envInt(key string) *int {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return nil
	}
	n, err := strconv.Atoi(raw)
	if err != nil {
		log.Printf("config: invalid %s %q, using the default", key, raw)
		return nil
	}
	return &n
}

// envBool is nil where the variable is not set.
func envBool(key string) *bool {
	raw := strings.ToLower(strings.TrimSpace(os.Getenv(key)))
	if raw == "" {
		return nil
	}
	on := raw == "true" || raw == "1"
	return &on
}

// envFile returns the content of the file that the variable names, or "" if there is none.
func envFile(key string) string {
	path := strings.TrimSpace(os.Getenv(key))
	if path == "" {
		return ""
	}
	data, err := os.ReadFile(path)
	if err != nil {
		log.Printf("config: %s cannot be used: %v", key, err)
		return ""
	}
	return string(data)
}

func envOrDefault(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func normalizeTheme(t string) string {
	if strings.EqualFold(strings.TrimSpace(t), "light") {
		return "light"
	}
	return "dark"
}
