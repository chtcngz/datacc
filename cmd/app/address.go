package main

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"datacc/internal/keep"
)

const (
	keptAddress    = "address"
	ticketLifetime = time.Minute
)

// address is where datacc is reached: http://127.0.0.1:<port>/<secret>/. The secret keeps out other users
// and programs of the computer, and other sites open in the browser. As a part of the path it stays over a
// reload of the page, without a cookie.
type address struct {
	Port   int    `json:"port"`
	Secret string `json:"secret"`

	mu      sync.Mutex
	tickets map[string]time.Time
}

func (a *address) host() string { return "127.0.0.1:" + strconv.Itoa(a.Port) }
func (a *address) base() string { return "http://" + a.host() + "/" + a.Secret + "/" }

func randomText() string {
	raw := make([]byte, 24)
	_, _ = rand.Read(raw) // it never fails, as its documentation says
	return base64.RawURLEncoding.EncodeToString(raw)
}

// listen opens the port, that of the last run if it is free: a page left open then goes on.
func listen(store *keep.Store) (net.Listener, *address, error) {
	a := &address{tickets: map[string]time.Time{}}
	if json.Unmarshal(store.Get(keptAddress), a) != nil || len(a.Secret) < 32 {
		a.Port, a.Secret = 0, randomText()
	}
	l, err := net.Listen("tcp", a.host())
	if err != nil {
		if l, err = net.Listen("tcp", "127.0.0.1:0"); err != nil {
			return nil, nil, err
		}
	}
	a.Port = l.Addr().(*net.TCPAddr).Port
	if data, err := json.Marshal(a); err == nil {
		store.Put(keptAddress, data)
	}
	return l, a, nil
}

// ticketURL leads to datacc once, and soon. What starts a browser can be seen by the computer's other
// users in the list of processes, so it does not get the secret.
func (a *address) ticketURL() string {
	ticket := randomText()
	a.mu.Lock()
	defer a.mu.Unlock()
	a.tickets[ticket] = time.Now().Add(ticketLifetime)
	return "http://" + a.host() + "/open/" + ticket
}

func (a *address) useTicket(ticket string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	until, ok := a.tickets[ticket]
	delete(a.tickets, ticket)
	for t, u := range a.tickets {
		if time.Now().After(u) {
			delete(a.tickets, t)
		}
	}
	return ok && time.Now().Before(until)
}

// guard lets only those through who know the secret, and takes it off the path.
func (a *app) guard(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// A site whose name was made to point at 127.0.0.1 comes with its own name.
		if r.Host != a.address.host() {
			http.Error(w, "unknown host", http.StatusForbidden)
			return
		}
		w.Header().Set("Referrer-Policy", "same-origin")
		if ticket, ok := strings.CutPrefix(r.URL.Path, "/open/"); ok && r.Method == http.MethodGet {
			if a.address.useTicket(ticket) {
				w.Header().Set("Cache-Control", "no-store")
				http.Redirect(w, r, "/"+a.address.Secret+"/", http.StatusSeeOther)
				return
			}
		}
		secret, rest, ok := strings.Cut(strings.TrimPrefix(r.URL.Path, "/"), "/")
		if !ok || subtle.ConstantTimeCompare([]byte(secret), []byte(a.address.Secret)) != 1 {
			http.Error(w, "datacc runs here, but this address does not lead to it any more. Start datacc again to open it.", http.StatusNotFound)
			return
		}
		if origin := r.Header.Get("Origin"); origin != "" && origin != "http://"+a.address.host() {
			http.Error(w, "unknown origin", http.StatusForbidden)
			return
		}
		if rest == "app/show" && r.Method == http.MethodPost {
			if err := a.show(r.URL.Query().Get("where")); err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
			w.WriteHeader(http.StatusNoContent)
			return
		}
		inner := r.Clone(r.Context())
		inner.URL.Path, inner.URL.RawPath = "/"+rest, ""
		next.ServeHTTP(w, inner)
	})
}
