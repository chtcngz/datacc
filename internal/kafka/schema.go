package kafka

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"datacc/internal/sshtunnel"
)

type schema struct {
	Schema     string
	SchemaType string
	References []struct {
		Name, Subject string
		Version       int
	}
	Files map[string]string
	Named map[string]any
}

// registry is a Schema Registry and the login for it.
type registry struct {
	url, user, password, ca string
	ssh                     sshtunnel.Config
}

type decoder func([]byte) (string, error)

func (g registry) fetchSchema(ctx context.Context, id uint32) (decoder, error) {
	root, err := g.get(ctx, fmt.Sprintf("%s/schemas/ids/%d", g.url, id))
	if err != nil {
		return nil, err
	}
	root.Files = map[string]string{}
	root.Named = map[string]any{}
	seen := map[string]string{}
	var visit func(schema, int) error
	visit = func(s schema, depth int) error {
		if depth > 10 {
			return errors.New("schema reference depth exceeded")
		}
		for _, ref := range s.References {
			if ref.Name == "" || ref.Subject == "" || ref.Subject == "." || ref.Subject == ".." || ref.Version < 1 || strings.Contains(ref.Name, "..") || ref.Name == "record.proto" {
				return errors.New("invalid schema reference")
			}
			addr := fmt.Sprintf("%s/subjects/%s/versions/%d", g.url, url.PathEscape(ref.Subject), ref.Version)
			if prior, ok := seen[ref.Name]; ok {
				if prior != addr {
					return errors.New("ambiguous schema reference")
				}
				continue
			}
			if len(seen) >= 16 {
				return errors.New("too many schema references")
			}
			seen[ref.Name] = addr
			child, e := g.get(ctx, addr)
			if e != nil {
				return e
			}
			if e = visit(*child, depth+1); e != nil {
				return e
			}
			root.Files[ref.Name] = child.Schema
			if root.SchemaType == "" || root.SchemaType == "AVRO" {
				var v any
				if json.Unmarshal([]byte(child.Schema), &v) != nil {
					return errors.New("invalid Avro reference")
				}
				root.Named[ref.Name] = v
			}
		}
		return nil
	}
	if err = visit(*root, 0); err != nil {
		return nil, err
	}
	return compileSchema(*root)
}

// way is how a registry is reached: a client's connections are used again for the same one.
type way struct {
	ca  string
	ssh sshtunnel.Config
}

var registryClients sync.Map // way -> *http.Client

// registryClient trusts the public CAs and the one given for the registry ("": none). A redirect
// is not followed: it would take the login elsewhere.
func registryClient(ca string, ssh sshtunnel.Config) (*http.Client, error) {
	if c, ok := registryClients.Load(way{ca, ssh}); ok {
		return c.(*http.Client), nil
	}
	pool, err := x509.SystemCertPool()
	if err != nil {
		pool = x509.NewCertPool()
	}
	if ca != "" && !pool.AppendCertsFromPEM([]byte(ca)) {
		return nil, errors.New("invalid Schema Registry CA PEM")
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.TLSClientConfig = &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS12}
	if ssh.Tunneled() {
		transport.DialContext, transport.Proxy = ssh.Dial, nil
	}
	c := &http.Client{Transport: transport, Timeout: 3 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	registryClients.Store(way{ca, ssh}, c)
	return c, nil
}

func (g registry) get(ctx context.Context, addr string) (*schema, error) {
	req, err := http.NewRequestWithContext(ctx, "GET", addr, nil)
	if err != nil {
		return nil, err
	}
	if g.user != "" {
		req.SetBasicAuth(g.user, g.password)
	}
	client, err := registryClient(g.ca, g.ssh)
	if err != nil {
		return nil, err
	}
	res, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return nil, fmt.Errorf("registry returned %d", res.StatusCode)
	}
	b, err := io.ReadAll(io.LimitReader(res.Body, 1<<20+1))
	if err != nil {
		return nil, err
	}
	var s schema
	if len(b) > 1<<20 || json.Unmarshal(b, &s) != nil || s.Schema == "" {
		return nil, errors.New("invalid or oversized schema")
	}
	return &s, nil
}

// Decoding is opt-in and preserves the original bytes on every path.
func (g registry) decodePage(ctx context.Context, p *page) {
	ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	cache := map[uint32]decoder{}
	budget := 4 << 20
	decode := func(raw []byte) (string, error) {
		id := binary.BigEndian.Uint32(raw[1:5])
		if g.url == "" || budget <= 0 || ctx.Err() != nil {
			return "", errors.New("registry unavailable or page limit reached")
		}
		if len(raw) > 512<<10 {
			return "", errors.New("value exceeds schema decoding limit")
		}
		fn := cache[id]
		if fn == nil {
			var err error
			fn, err = g.fetchSchema(ctx, id)
			if err != nil {
				fn = func([]byte) (string, error) { return "", err }
			}
			cache[id] = fn
		}
		data, err := fn(raw[5:])
		if err != nil {
			return "", fmt.Errorf("schema %d: %w", id, err)
		}
		if len(data) > budget {
			return "", errors.New("decoded page limit reached")
		}
		budget -= len(data)
		return fmt.Sprintf("schema %d · %s", id, data), nil
	}
	framed := func(b []byte) bool { return len(b) >= 5 && b[0] == 0 }
	for i := range p.Records {
		r := &p.Records[i]
		// Keys are often plain text: only a framed key is looked up.
		if framed(r.Key) {
			var err error
			if r.KeyDecoded, err = decode(r.Key); err != nil {
				r.KeyError = err.Error()
			}
		}
		if r.Value == nil {
			continue
		}
		if !framed(r.Value) {
			r.DecodeError = "missing Confluent framing"
			continue
		}
		var err error
		if r.Decoded, err = decode(r.Value); err != nil {
			r.DecodeError = err.Error()
		}
	}
}
