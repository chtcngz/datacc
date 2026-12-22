package api

import (
	"encoding/json"
	"io"
	"net/http"
	"sync"
)

// workspaceStore keeps the open tabs of the UI (SQL text, not results or credentials), so that a
// page reload brings them back. Only in memory: nothing is written to disk or to the browser.
type workspaceStore struct {
	mu   sync.Mutex
	data json.RawMessage
}

func (s *Server) handleGetWorkspace(w http.ResponseWriter) {
	s.workspace.mu.Lock()
	data := s.workspace.data
	s.workspace.mu.Unlock()
	if data == nil {
		data = json.RawMessage("null")
	}
	writeJSON(w, http.StatusOK, data)
}

func (s *Server) handlePutWorkspace(w http.ResponseWriter, r *http.Request) {
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxRequestBodyBytes))
	if err != nil || !json.Valid(data) {
		writeError(w, http.StatusBadRequest, ErrorDetail{Code: "BAD_REQUEST", Message: "invalid request body"})
		return
	}
	s.workspace.mu.Lock()
	s.workspace.data = data
	s.workspace.mu.Unlock()
	w.WriteHeader(http.StatusNoContent)
}
