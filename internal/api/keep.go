package api

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"slices"
	"strings"
	"time"
)

// Keeper holds what a datacc of one person keeps from one run to the next. The server datacc has none:
// it keeps nothing.
type Keeper interface {
	// Get is what was last put under name, or nil.
	Get(name string) json.RawMessage
	Put(name string, data json.RawMessage)
	// Problem says why nothing outlives this run; "" if all is well.
	Problem() string
}

const (
	keptConnections = "connections"
	keptWorkspaces  = "workspaces"
	keptHTTP        = "http"
	keptTheme       = "theme"
	keptHostKeys    = "sshHostKeys"

	maxKeptConnections = 500
)

// keptConnection is a connection with its secrets. Data is what the UI connects with.
type keptConnection struct {
	ID     string                     `json:"id"`
	Engine string                     `json:"engine"`
	Name   string                     `json:"name"`
	At     int64                      `json:"at"` // when it was last connected to, in ms
	Data   map[string]json.RawMessage `json:"data"`
}

// shownConnection is what the page may know: Secrets names those that are held, without their values.
type shownConnection struct {
	keptConnection
	Secrets []string `json:"secrets"`
}

// secretFields are the secrets of an engine's connection, each with the fields that say whom it is for. A
// secret goes back only to the very same place and user.
var secretFields = throughSSH(map[string]map[string][]string{
	"postgres": {"password": {"host", "port", "user"}},
	"redis": {
		"password": {"host", "port", "username"},
		"tlsKey":   {"host", "port"},
		"tlsCert":  {"host", "port"},
	},
	"kafka": {
		"password":         {"brokers", "username"},
		"key":              {"brokers"},
		"cert":             {"brokers"},
		"registryPassword": {"registry", "registryUser"},
	},
	"nats": {
		"password": {"host", "port", "user"},
		"token":    {"host", "port"},
		"creds":    {"host", "port"},
		"key":      {"host", "port"},
		"cert":     {"host", "port"},
	},
})

// throughSSH adds the secrets of an SSH tunnel to each engine's. The same address behind another SSH server is
// another place.
func throughSSH(engines map[string]map[string][]string) map[string]map[string][]string {
	for _, fields := range engines {
		for name, place := range fields {
			fields[name] = append(place, "sshHost", "sshPort")
		}
		for _, name := range []string{"sshPassword", "sshKey", "sshPassphrase"} {
			fields[name] = []string{"sshHost", "sshPort", "sshUser"}
		}
	}
	return engines
}

func isEmptyJSON(v json.RawMessage) bool {
	v = bytes.TrimSpace(v)
	return len(v) == 0 || string(v) == `""` || string(v) == "null"
}

func sameFields(a, b map[string]json.RawMessage, names []string) bool {
	for _, name := range names {
		if isEmptyJSON(a[name]) && isEmptyJSON(b[name]) {
			continue
		}
		var x, y any
		if json.Unmarshal(a[name], &x) != nil || json.Unmarshal(b[name], &y) != nil || x != y {
			return false
		}
	}
	return true
}

// fillSecrets puts the kept secrets among names into the empty fields of data, if they are for the same place.
func (k keptConnection) fillSecrets(data map[string]json.RawMessage, names []string) {
	for name, place := range secretFields[k.Engine] {
		if slices.Contains(names, name) && isEmptyJSON(data[name]) && !isEmptyJSON(k.Data[name]) && sameFields(data, k.Data, place) {
			data[name] = k.Data[name]
		}
	}
}

func (k keptConnection) secrets() []string {
	held := []string{}
	for name := range secretFields[k.Engine] {
		if !isEmptyJSON(k.Data[name]) {
			held = append(held, name)
		}
	}
	slices.Sort(held)
	return held
}

func (k keptConnection) shown() shownConnection {
	bare := k
	bare.Data = make(map[string]json.RawMessage, len(k.Data))
	for name, v := range k.Data {
		if _, secret := secretFields[k.Engine][name]; !secret {
			bare.Data[name] = v
		}
	}
	return shownConnection{bare, k.secrets()}
}

// connections reads the list. The caller holds keepMu.
func (s *Server) connections() []keptConnection {
	var list []keptConnection
	_ = json.Unmarshal(s.keep.Get(keptConnections), &list)
	return list
}

func (s *Server) putConnections(list []keptConnection) {
	if data, err := json.Marshal(list); err == nil {
		s.keep.Put(keptConnections, data)
	}
}

// withKept gives the request to connect those of its keptSecrets that are kept for the connection its
// keptId names. Without one it is as it came.
func (s *Server) withKept(engine string, r *http.Request) {
	if s.keep == nil {
		return
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, maxRequestBodyBytes+1))
	r.Body = io.NopCloser(io.MultiReader(bytes.NewReader(body), r.Body))
	var data map[string]json.RawMessage
	var id string
	var names []string
	if err != nil || json.Unmarshal(body, &data) != nil || json.Unmarshal(data["keptId"], &id) != nil {
		return // whoever decodes it says what is wrong
	}
	_ = json.Unmarshal(data["keptSecrets"], &names)
	s.keepMu.Lock()
	list := s.connections()
	s.keepMu.Unlock()
	at := slices.IndexFunc(list, func(k keptConnection) bool { return k.ID == id && k.Engine == engine })
	if at < 0 {
		return
	}
	list[at].fillSecrets(data, names)
	// Those of the connection before are for another server.
	for _, name := range []string{"useCurrentPassword", "useCurrentTls", "useCurrentSsh", "keepSecrets"} {
		delete(data, name)
	}
	if full, err := json.Marshal(data); err == nil {
		r.Body = io.NopCloser(bytes.NewReader(full))
	}
}

// serveKeep answers /api/keep and what is below it.
func (s *Server) serveKeep(w http.ResponseWriter, r *http.Request, name string) {
	if s.keep == nil {
		writeError(w, http.StatusNotFound, ErrorDetail{Code: "BAD_REQUEST", Message: "this datacc keeps nothing"})
		return
	}
	if name == "" {
		if r.Method != http.MethodGet {
			writeMethodNotAllowed(w)
			return
		}
		s.keepMu.Lock()
		list := s.connections()
		s.keepMu.Unlock()
		shown := make([]shownConnection, len(list))
		for i, k := range list {
			shown[i] = k.shown()
		}
		writeJSON(w, http.StatusOK, struct {
			Connections []shownConnection `json:"connections"`
			Problem     string            `json:"problem,omitempty"`
		}{shown, s.keep.Problem()})
		return
	}
	if name == "theme" && r.Method == http.MethodPut {
		var body struct {
			Theme string `json:"theme"`
		}
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<10)).Decode(&body) != nil {
			writeError(w, http.StatusBadRequest, ErrorDetail{Code: "BAD_REQUEST", Message: "invalid request body"})
			return
		}
		data, _ := json.Marshal(normalizeTheme(body.Theme))
		s.keep.Put(keptTheme, data)
		w.WriteHeader(http.StatusNoContent)
		return
	}
	id, ok := strings.CutPrefix(name, "connections/")
	if !ok || id == "" || len(id) > 64 || strings.Contains(id, "/") {
		writeError(w, http.StatusNotFound, ErrorDetail{Code: "BAD_REQUEST", Message: "not found"})
		return
	}
	switch r.Method {
	case http.MethodPut:
		s.putConnection(w, r, id)
	case http.MethodDelete:
		s.keepMu.Lock()
		s.putConnections(slices.DeleteFunc(s.connections(), func(k keptConnection) bool { return k.ID == id }))
		s.keepMu.Unlock()
		w.WriteHeader(http.StatusNoContent)
	default:
		writeMethodNotAllowed(w)
	}
}

func (s *Server) putConnection(w http.ResponseWriter, r *http.Request, id string) {
	var body struct {
		Engine string                     `json:"engine"`
		Name   string                     `json:"name"`
		Data   map[string]json.RawMessage `json:"data"`
		// Keep names the secrets that stay as they are kept, because the page does not know them.
		Keep []string `json:"keep"`
		// From is the connection this one was copied from, which has them if it does not itself.
		From string `json:"from"`
		// Used: it was connected to just now.
		Used bool `json:"used"`
	}
	err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&body)
	if err != nil || body.Data == nil || secretFields[body.Engine] == nil {
		writeError(w, http.StatusBadRequest, ErrorDetail{Code: "BAD_REQUEST", Message: "invalid request body"})
		return
	}
	s.keepMu.Lock()
	defer s.keepMu.Unlock()
	list := s.connections()
	next := keptConnection{ID: id, Engine: body.Engine, Name: body.Name, Data: body.Data}
	at := slices.IndexFunc(list, func(k keptConnection) bool { return k.ID == id })
	if at >= 0 {
		next.At = list[at].At
	}
	for _, source := range []string{id, body.From} {
		if i := slices.IndexFunc(list, func(k keptConnection) bool { return k.ID == source && k.Engine == body.Engine }); i >= 0 {
			list[i].fillSecrets(next.Data, body.Keep)
		}
	}
	if body.Used {
		next.At = time.Now().UnixMilli()
	}
	switch {
	case at >= 0:
		list[at] = next
	case len(list) >= maxKeptConnections:
		writeError(w, http.StatusBadRequest, ErrorDetail{Code: "BAD_REQUEST", Message: "too many connections are saved"})
		return
	default:
		list = append(list, next)
	}
	s.putConnections(list)
	writeJSON(w, http.StatusOK, next.shown())
}

// theme is the one chosen last, where that is kept.
func (s *Server) theme() string {
	if s.keep != nil {
		var kept string
		if json.Unmarshal(s.keep.Get(keptTheme), &kept) == nil && kept != "" {
			return normalizeTheme(kept)
		}
	}
	return s.defaultTheme
}
