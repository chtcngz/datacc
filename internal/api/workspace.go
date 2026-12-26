package api

import (
	"encoding/json"
	"io"
	"net/http"
	"sync"
	"time"

	"datacc/internal/db"
)

// maxWorkspaces is how many windows are remembered.
const maxWorkspaces = 20

// workspaceStore keeps the open tabs of each window of the UI (SQL text, not results or credentials),
// so that a page reload brings them back. Only in memory, unless there is a Keeper: nothing is written to
// disk or to the browser.
type workspaceStore struct {
	mu       sync.Mutex
	byWindow map[string]*workspace
	keep     Keeper // nil: none
}

type workspace struct {
	data   json.RawMessage
	closed bool // no window shows it: a reload, or the next window, takes it over
	at     time.Time
}

// keptWorkspace is a workspace as the Keeper has it.
type keptWorkspace struct {
	Window string          `json:"window"`
	At     time.Time       `json:"at"`
	Data   json.RawMessage `json:"data"`
}

// restore takes over the workspaces of the run before. No window shows them any more.
func (s *workspaceStore) restore() {
	var list []keptWorkspace
	_ = json.Unmarshal(s.keep.Get(keptWorkspaces), &list)
	s.byWindow = make(map[string]*workspace, len(list))
	for _, k := range list {
		s.byWindow[k.Window] = &workspace{data: k.Data, closed: true, at: k.At}
	}
}

// save hands all to the Keeper. The caller holds s.mu.
func (s *workspaceStore) save() {
	if s.keep == nil {
		return
	}
	list := make([]keptWorkspace, 0, len(s.byWindow))
	for id, w := range s.byWindow {
		list = append(list, keptWorkspace{id, w.at, w.data})
	}
	if data, err := json.Marshal(list); err == nil {
		s.keep.Put(keptWorkspaces, data)
	}
}

// open finds the workspace of a window. One that has none takes over what was closed last. One whose
// workspace is still in use, as a duplicated browser tab, goes on with a copy.
func (s *workspaceStore) open(id string) (string, json.RawMessage) {
	s.mu.Lock()
	defer s.mu.Unlock()
	w := s.byWindow[id]
	if w == nil {
		for other, c := range s.byWindow {
			if c.closed && (w == nil || c.at.After(w.at)) {
				id, w = other, c
			}
		}
	}
	switch {
	case w == nil:
		return db.GenerateUUIDv4(), nil
	case !w.closed:
		return db.GenerateUUIDv4(), w.data
	}
	w.closed = false
	return id, w.data
}

func (s *workspaceStore) put(id string, data json.RawMessage) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.byWindow == nil {
		s.byWindow = make(map[string]*workspace)
	}
	s.byWindow[id] = &workspace{data: data, at: time.Now()}
	if len(s.byWindow) > maxWorkspaces {
		var oldest string
		for other, w := range s.byWindow {
			if oldest == "" || w.at.Before(s.byWindow[oldest].at) {
				oldest = other
			}
		}
		delete(s.byWindow, oldest)
	}
	s.save()
}

func (s *workspaceStore) close(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if w := s.byWindow[id]; w != nil {
		w.closed, w.at = true, time.Now()
		s.save()
	}
}

func (s *Server) handleWorkspace(w http.ResponseWriter, r *http.Request) {
	id := r.URL.Query().Get("window")
	switch r.Method {
	case http.MethodPost:
		id, data := s.workspace.open(id)
		if data == nil {
			data = json.RawMessage("null")
		}
		writeJSON(w, http.StatusOK, struct {
			Window    string          `json:"window"`
			Workspace json.RawMessage `json:"workspace"`
		}{id, data})
	case http.MethodPut:
		data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxRequestBodyBytes))
		if err != nil || !json.Valid(data) {
			writeError(w, http.StatusBadRequest, ErrorDetail{Code: "BAD_REQUEST", Message: "invalid request body"})
			return
		}
		s.workspace.put(id, data)
		w.WriteHeader(http.StatusNoContent)
	case http.MethodDelete:
		s.workspace.close(id)
		w.WriteHeader(http.StatusNoContent)
	default:
		writeMethodNotAllowed(w)
	}
}
