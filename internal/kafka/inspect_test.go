package kafka

import (
	"encoding/pem"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestLagPositions(t *testing.T) {
	for _, c := range []struct {
		commit, start, end int64
		lag                string
	}{
		{750, 0, 1000, "250"}, {10, 2, 10, "0"}, {-1, 0, 10, ""}, {1, 4, 10, ""}, {11, 1, 10, ""}, {0, 0, 9007199254740993, "9007199254740993"},
	} {
		lag, problem := lagAt(c.commit, c.start, c.end)
		if lag != c.lag || (problem == "") != (lag != "") {
			t.Errorf("%+v: %s %s", c, lag, problem)
		}
	}
}

func TestTLSSettings(t *testing.T) {
	srv := httptest.NewTLSServer(http.NotFoundHandler())
	defer srv.Close()
	p := Params{Brokers: "broker:9093", TLS: true, CA: "broken"}
	if _, err := p.options(); err == nil {
		t.Fatal("accepted invalid CA")
	}
	p.CA = string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: srv.Certificate().Raw}))
	if _, err := p.options(); err != nil {
		t.Fatal(err)
	}
	p.Cert = "broken"
	if _, err := p.options(); err == nil {
		t.Fatal("accepted invalid mTLS credentials")
	}
}

func TestRegistry(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/schemas/ids/42" {
			http.NotFound(w, r)
			return
		}
		w.Write([]byte(`{"schemaType":"JSON","schema":"{}"}`))
	}))
	defer srv.Close()
	p := page{Records: []record{
		{Value: []byte("\x00\x00\x00\x00\x2a{\"id\":9007199254740993}")},
		{Value: []byte("\x00\x00\x00\x00\x2b{}")}, {Value: nil}, {Value: []byte("raw")},
	}}
	registry{url: srv.URL}.decodePage(t.Context(), &p)
	if !strings.Contains(p.Records[0].Decoded, "9007199254740993") || p.Records[1].DecodeError == "" || p.Records[2].DecodeError != "" || string(p.Records[3].Value) != "raw" || p.Records[3].DecodeError == "" {
		t.Fatalf("%+v", p)
	}
}
