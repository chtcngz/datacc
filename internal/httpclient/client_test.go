package httpclient

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestSend(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/echo", func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		w.Header().Add("X-Two", "a")
		w.Header().Add("X-Two", "b")
		w.WriteHeader(201)
		fmt.Fprintf(w, "%s %s host=%s type=%s two=%q agent=%s %s", r.Method, r.URL.RequestURI(), r.Host, r.Header.Get("Content-Type"), r.Header["X-Many"], r.UserAgent(), b)
	})
	mux.HandleFunc("/form", func(w http.ResponseWriter, r *http.Request) {
		if err := r.ParseMultipartForm(1 << 20); err != nil {
			t.Error(err)
			return
		}
		f := r.MultipartForm.File["f"][0]
		in, _ := f.Open()
		b, _ := io.ReadAll(in)
		fmt.Fprintf(w, "%s|%s|%s|%s", r.FormValue("a"), f.Filename, f.Header.Get("Content-Type"), b)
	})
	mux.HandleFunc("/binary", func(w http.ResponseWriter, _ *http.Request) { w.Write([]byte{0, 255, 1}) })
	mux.HandleFunc("/big", func(w http.ResponseWriter, _ *http.Request) {
		io.WriteString(w, "x"+strings.Repeat("ş", MaxResponse/2+5)) // the limit falls inside a letter
	})
	mux.HandleFunc("/from", func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, "/echo", 302) })
	mux.HandleFunc("/loop", func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, "/loop", 302) })
	mux.HandleFunc("/events", func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, "data: 1\n\n")
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	})
	mux.HandleFunc("/slow", func(_ http.ResponseWriter, r *http.Request) { <-r.Context().Done() })
	srv := httptest.NewServer(mux)
	defer srv.Close()
	send := func(r Request) Response {
		t.Helper()
		r.URL = srv.URL + r.URL
		out, err := Send(context.Background(), r)
		if err != nil {
			t.Fatal(r.URL, err)
		}
		return out
	}

	r := send(Request{Method: "patch", URL: "/echo?a=1%202", Text: "body", Headers: []Header{{"content-type", "text/x"}, {"X-Many", "1"}, {"x-many", "2"}, {"Host", "other"}, {"User-Agent", "me"}, {"Content-Length", "9"}}})
	if want := `PATCH /echo?a=1%202 host=other type=text/x two=["1" "2"] agent=me body`; r.Status != 201 || r.StatusText != "Created" || r.Text != want || r.Size != len(want) {
		t.Errorf("%+v", r)
	}
	two := 0
	for _, h := range r.Headers {
		if h.Name == "X-Two" {
			two++
		}
	}
	if two != 2 {
		t.Error("a repeated header was lost", r.Headers)
	}
	r = send(Request{Method: "POST", URL: "/form", Headers: []Header{{"Content-Type", "multipart/form-data"}}, Parts: []Part{{Name: "a", Value: "é"}, {Name: "f", File: `q"1.txt`, Type: "text/plain", Data: base64.StdEncoding.EncodeToString([]byte("file"))}}})
	if r.Text != `é|q"1.txt|text/plain|file` {
		t.Error(r.Text)
	}
	if r = send(Request{Method: "GET", URL: "/binary"}); r.Data != "AP8B" || r.Text != "" || r.Size != 3 {
		t.Errorf("%+v", r)
	}
	if r = send(Request{Method: "GET", URL: "/big"}); r.Cut != "size" || r.Size != MaxResponse || len(r.Text) != MaxResponse-1 {
		t.Error(r.Cut, r.Size, len(r.Text))
	}
	if r = send(Request{Method: "GET", URL: "/from"}); r.Status != 201 || r.Redirects != 1 || !strings.HasSuffix(r.URL, "/echo") {
		t.Errorf("%+v", r)
	}
	if r = send(Request{Method: "GET", URL: "/from", NoRedirects: true}); r.Status != 302 {
		t.Errorf("%+v", r)
	}
	if r = send(Request{Method: "GET", URL: "/events", TimeoutMs: 300}); r.Cut != "time" || r.Text != "data: 1\n\n" {
		t.Errorf("%+v", r)
	}

	closed := httptest.NewServer(mux)
	closed.Close()
	for name, tc := range map[string]struct {
		r    Request
		want string
	}{
		"slow":        {Request{URL: srv.URL + "/slow", TimeoutMs: 50}, "no answer within 50ms"},
		"loop":        {Request{URL: srv.URL + "/loop"}, "more than 10 redirects"},
		"scheme":      {Request{URL: "file:///etc/passwd"}, "http://"},
		"no scheme":   {Request{URL: "localhost:80/a"}, "http://"},
		"method":      {Request{URL: srv.URL, Method: "a b"}, "method"},
		"link-local":  {Request{URL: "http://169.254.169.254/latest"}, "link-local"},
		"mapped":      {Request{URL: "http://[::ffff:169.254.169.254]/"}, "link-local"},
		"refused":     {Request{URL: closed.URL}, "host.docker.internal"},
		"broken file": {Request{URL: srv.URL, Data: "%"}, "damaged"},
	} {
		if _, err := Send(context.Background(), tc.r); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestCertificatesAndCancel(t *testing.T) {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/wait" {
			<-r.Context().Done()
		}
	}))
	defer srv.Close()
	srv.Config.ErrorLog = nil
	if _, err := Send(context.Background(), Request{URL: srv.URL}); err == nil || !strings.Contains(err.Error(), "not trusted") {
		t.Error(err)
	}
	if r, err := Send(context.Background(), Request{URL: srv.URL, SkipVerify: true}); err != nil || r.Status != 200 {
		t.Error(r, err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	time.AfterFunc(50*time.Millisecond, cancel)
	if _, err := Send(ctx, Request{URL: srv.URL + "/wait", SkipVerify: true}); !errors.Is(err, context.Canceled) {
		t.Error(err)
	}
}
