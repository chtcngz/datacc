// Package httpclient sends the requests of the API client. They go out from datacc, not from the browser,
// which would let a page read only what the other server allows (CORS), and which could not reach the
// services next to datacc by their names.
package httpclient

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net"
	"net/http"
	"net/netip"
	"net/textproto"
	"net/url"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"
)

const (
	// MaxResponse is how much of an answer is read.
	MaxResponse    = 10 << 20
	defaultTimeout = 30 * time.Second
	maxTimeout     = 5 * time.Minute
)

type Header struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}

// Part is a field of a multipart form, or a file where File is its name.
type Part struct {
	Name  string `json:"name"`
	Value string `json:"value"`
	File  string `json:"file"`
	Type  string `json:"type"`
	Data  string `json:"data"` // base64
}

type Request struct {
	Method  string   `json:"method"`
	URL     string   `json:"url"`
	Headers []Header `json:"headers"`
	// The body: one of the three.
	Text  string `json:"text"`
	Data  string `json:"data"` // base64
	Parts []Part `json:"parts"`

	TimeoutMs int `json:"timeoutMs"`
	// NoRedirects shows the redirect itself, SkipVerify takes any certificate.
	NoRedirects bool `json:"noRedirects"`
	SkipVerify  bool `json:"skipVerify"`
}

type Response struct {
	Status     int      `json:"status"`
	StatusText string   `json:"statusText"`
	Proto      string   `json:"proto"`
	URL        string   `json:"url"` // after the redirects
	Redirects  int      `json:"redirects"`
	Headers    []Header `json:"headers"`
	Text       string   `json:"text"`
	Data       string   `json:"data"` // base64, where the body is not text
	Size       int      `json:"size"` // of what was read
	// Cut tells why the body is not whole: "size", "time" or "connection".
	Cut        string `json:"cut,omitempty"`
	DurationMs int64  `json:"durationMs"`
}

var errLinkLocal = errors.New("link-local addresses are not reached: in a cloud, they hold the machine's own credentials")

// allowed refuses the address after its name was looked up, on each connection, redirects included.
func allowed(_, address string, _ syscall.RawConn) error {
	at, err := netip.ParseAddrPort(address)
	if err != nil {
		return err
	}
	ip := at.Addr().Unmap()
	if ip.IsLinkLocalUnicast() || ip == netip.MustParseAddr("fd00:ec2::254") {
		return errLinkLocal
	}
	return nil
}

func body(r Request) (io.Reader, string, error) {
	switch {
	case len(r.Parts) > 0:
		var b bytes.Buffer
		w := multipart.NewWriter(&b)
		quote := strings.NewReplacer("\\", "\\\\", `"`, "\\\"", "\r", "%0D", "\n", "%0A").Replace
		for _, p := range r.Parts {
			if p.File == "" {
				if err := w.WriteField(p.Name, p.Value); err != nil {
					return nil, "", err
				}
				continue
			}
			data, err := base64.StdEncoding.DecodeString(p.Data)
			if err != nil {
				return nil, "", fmt.Errorf("the file %s is damaged", p.File)
			}
			kind := p.Type
			if kind == "" || strings.ContainsAny(kind, "\r\n") {
				kind = "application/octet-stream"
			}
			h := textproto.MIMEHeader{}
			h.Set("Content-Disposition", fmt.Sprintf(`form-data; name="%s"; filename="%s"`, quote(p.Name), quote(p.File)))
			h.Set("Content-Type", kind)
			f, err := w.CreatePart(h)
			if err != nil {
				return nil, "", err
			}
			f.Write(data)
		}
		w.Close()
		return &b, w.FormDataContentType(), nil
	case r.Data != "":
		data, err := base64.StdEncoding.DecodeString(r.Data)
		if err != nil {
			return nil, "", errors.New("the file is damaged")
		}
		return bytes.NewReader(data), "", nil
	case r.Text != "":
		return strings.NewReader(r.Text), "", nil
	}
	return nil, "", nil
}

// Send makes the request and reads its answer. An answer that came is no error, whatever its status.
func Send(ctx context.Context, r Request) (Response, error) {
	target, err := url.Parse(strings.TrimSpace(r.URL))
	if err != nil {
		return Response{}, errors.New("the address is not valid")
	}
	if (target.Scheme != "http" && target.Scheme != "https") || target.Host == "" {
		return Response{}, errors.New("the address needs http:// or https:// and a host")
	}
	timeout := time.Duration(r.TimeoutMs) * time.Millisecond
	if timeout <= 0 {
		timeout = defaultTimeout
	}
	ctx, cancel := context.WithTimeout(ctx, min(timeout, maxTimeout))
	defer cancel()
	content, kind, err := body(r)
	if err != nil {
		return Response{}, err
	}
	req, err := http.NewRequestWithContext(ctx, strings.ToUpper(r.Method), target.String(), content)
	if err != nil {
		return Response{}, errors.New("the method or the address is not valid")
	}
	req.Header.Set("User-Agent", "datacc")
	seen := map[string]bool{}
	for _, h := range r.Headers {
		name := textproto.CanonicalMIMEHeaderKey(strings.TrimSpace(h.Name))
		if name == "Host" {
			req.Host = h.Value
			continue
		}
		if name == "Content-Length" || name == "" {
			continue // counted here
		}
		if !seen[name] {
			req.Header.Del(name)
		}
		seen[name] = true
		req.Header.Add(name, h.Value)
	}
	if kind != "" { // it names the boundary
		req.Header.Set("Content-Type", kind)
	}

	dialer := &net.Dialer{Timeout: 10 * time.Second, Control: allowed}
	transport := &http.Transport{
		Proxy: http.ProxyFromEnvironment, DialContext: dialer.DialContext, ForceAttemptHTTP2: true, DisableKeepAlives: true,
		TLSClientConfig: &tls.Config{InsecureSkipVerify: r.SkipVerify}, //nolint:gosec // asked for with this request
	}
	redirects := 0
	client := &http.Client{Transport: transport, CheckRedirect: func(_ *http.Request, via []*http.Request) error {
		if r.NoRedirects {
			return http.ErrUseLastResponse
		}
		if len(via) > 10 {
			return errors.New("more than 10 redirects")
		}
		redirects = len(via)
		return nil
	}}
	start := time.Now()
	resp, err := client.Do(req)
	if err != nil {
		return Response{}, explain(ctx, err, target, timeout)
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, MaxResponse+1))
	out := Response{
		Status: resp.StatusCode, StatusText: http.StatusText(resp.StatusCode), Proto: resp.Proto, URL: resp.Request.URL.String(), Redirects: redirects,
		Headers: []Header{}, DurationMs: time.Since(start).Milliseconds(),
	}
	if _, text, ok := strings.Cut(resp.Status, " "); ok && text != "" {
		out.StatusText = text
	}
	switch {
	case len(data) > MaxResponse:
		data, out.Cut = data[:MaxResponse], "size"
	case errors.Is(ctx.Err(), context.DeadlineExceeded):
		out.Cut = "time" // an endless answer, such as events: what came is shown
	case ctx.Err() != nil:
		return Response{}, ctx.Err()
	case err != nil:
		out.Cut = "connection"
	}
	out.Size = len(data)
	if text := data; readable(text, out.Cut != "") {
		out.Text = strings.ToValidUTF8(string(text), "") // a letter cut in half at the end
	} else {
		out.Data = base64.StdEncoding.EncodeToString(data)
	}
	for name, values := range resp.Header {
		for _, v := range values {
			out.Headers = append(out.Headers, Header{name, v})
		}
	}
	return out, nil
}

// readable: valid UTF-8 without a zero byte. The last letter of a body that was cut may be half.
func readable(b []byte, cut bool) bool {
	for i := 0; cut && i < utf8.UTFMax-1 && len(b) > 0 && !utf8.Valid(b[max(0, len(b)-utf8.UTFMax):]); i++ {
		b = b[:len(b)-1]
	}
	return utf8.Valid(b) && !bytes.ContainsRune(b, 0)
}

// explain says what went wrong in words that help.
func explain(ctx context.Context, err error, target *url.URL, timeout time.Duration) error {
	var asked *url.Error
	if errors.As(err, &asked) {
		err = asked.Err
	}
	host := target.Hostname()
	var dns *net.DNSError
	var cert *tls.CertificateVerificationError
	switch {
	case errors.Is(err, errLinkLocal):
		return errLinkLocal
	case errors.Is(ctx.Err(), context.DeadlineExceeded):
		return fmt.Errorf("no answer within %s", timeout)
	case ctx.Err() != nil:
		return ctx.Err()
	case errors.As(err, &dns) && dns.IsNotFound:
		return fmt.Errorf("the host %s was not found", host)
	case errors.As(err, &cert):
		return fmt.Errorf("the certificate is not trusted: %v", cert.Err)
	case errors.Is(err, syscall.ECONNREFUSED):
		ip := net.ParseIP(host)
		if host == "localhost" || (ip != nil && ip.IsLoopback()) {
			return fmt.Errorf("%s refused the connection. In a container, this address is the container itself: for a service on the computer, use host.docker.internal", target.Host)
		}
		return fmt.Errorf("%s refused the connection", target.Host)
	}
	return err
}
