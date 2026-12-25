package main

import (
	"os"
	"path/filepath"
	"testing"

	"datacc/internal/kafka"
)

func TestKafkaConfig(t *testing.T) {
	if got := kafkaConfig(); got != (kafka.Params{}) {
		t.Errorf("nothing set: %+v", got)
	}
	file := filepath.Join(t.TempDir(), "ca.pem")
	if err := os.WriteFile(file, []byte("from file"), 0o600); err != nil {
		t.Fatal(err)
	}
	for k, v := range map[string]string{
		"KAFKA_BROKERS": " a:1,b:2 ", "KAFKA_TLS": "TRUE", "KAFKA_TLS_CA_FILE": file, "KAFKA_TLS_CA": "ignored", "KAFKA_TLS_CERT": "cert", "KAFKA_TLS_KEY": "key",
		"KAFKA_SASL_MECHANISM": "scram-sha-256", "KAFKA_SASL_USERNAME": "u", "KAFKA_SASL_PASSWORD": " p ",
		"KAFKA_REGISTRY_URL": "http://r", "KAFKA_MANAGE": "1", "KAFKA_OWN_BROKER": "9092=k:19092",
	} {
		t.Setenv(k, v)
	}
	want := kafka.Params{
		Brokers: "a:1,b:2", TLS: true, CA: "from file", Cert: "cert", Key: "key", Mechanism: "SCRAM-SHA-256", Username: "u", Password: " p ",
		Registry: "http://r", Manage: true, Own: "9092=k:19092",
	}
	if got := kafkaConfig(); got != want {
		t.Errorf("got %+v", got)
	}
}
