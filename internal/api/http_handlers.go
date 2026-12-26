package api

import (
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"sync"

	"datacc/internal/httpclient"
)

const (
	maxHTTPRequest = 32 << 20 // with files as base64
	maxHTTPStore   = 8 << 20
)

// httpStore keeps the API client's collections, environments and history over a reload of the page. As
// everything else here, only in memory, unless there is a Keeper. The page that saves last wins.
type httpStore struct {
	mu   sync.Mutex
	data json.RawMessage
}

// serveHTTPClient answers /api/http/<name>.
func (s *Server) serveHTTPClient(w http.ResponseWriter, r *http.Request, name string) {
	if s.noHTTPClient {
		writeError(w, http.StatusForbidden, ErrorDetail{Code: "FORBIDDEN", Message: "the API client is turned off (HTTP_CLIENT)"})
		return
	}
	// A page of another site can send a form, but no JSON without being asked about first.
	if kind, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); r.Method != http.MethodGet && kind != "application/json" {
		writeError(w, http.StatusUnsupportedMediaType, ErrorDetail{Code: "BAD_REQUEST", Message: "the request must be JSON"})
		return
	}
	switch {
	case name == "send" && r.Method == http.MethodPost:
		var req httpclient.Request
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxHTTPRequest)).Decode(&req); err != nil {
			message := "invalid request body"
			if tooLarge := (*http.MaxBytesError)(nil); errors.As(err, &tooLarge) {
				message = "the request is too large: files can have about 24 MB together"
			}
			writeError(w, http.StatusBadRequest, ErrorDetail{Code: "BAD_REQUEST", Message: message})
			return
		}
		resp, err := httpclient.Send(r.Context(), req)
		if err != nil {
			writeError(w, http.StatusBadGateway, ErrorDetail{Code: "HTTP_ERROR", Message: err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, resp)
	case name == "store" && r.Method == http.MethodGet:
		s.httpStore.mu.Lock()
		data := s.httpStore.data
		s.httpStore.mu.Unlock()
		if data == nil {
			data = json.RawMessage("null")
		}
		writeJSON(w, http.StatusOK, data)
	case name == "store" && r.Method == http.MethodPut:
		data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxHTTPStore))
		if err != nil || !json.Valid(data) {
			writeError(w, http.StatusBadRequest, ErrorDetail{Code: "BAD_REQUEST", Message: "invalid request body"})
			return
		}
		s.httpStore.mu.Lock()
		s.httpStore.data = data
		if s.keep != nil {
			s.keep.Put(keptHTTP, data)
		}
		s.httpStore.mu.Unlock()
		w.WriteHeader(http.StatusNoContent)
	case name == "send" || name == "store":
		writeMethodNotAllowed(w)
	default:
		writeError(w, http.StatusNotFound, ErrorDetail{Code: "BAD_REQUEST", Message: "not found"})
	}
}
