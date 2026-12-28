package api

import (
	"encoding/json"
	"errors"
	"net/http"

	"datacc/internal/db"
)

func (s *Server) handleActivity(w http.ResponseWriter, r *http.Request) {
	activity, err := s.db.Activity(r.Context())
	if err != nil {
		s.writeDBError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, activity)
}

func (s *Server) handleStopBackend(w http.ResponseWriter, r *http.Request) {
	var req db.StopRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxRequestBodyBytes)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, ErrorDetail{Code: "BAD_REQUEST", Message: "invalid request body"})
		return
	}
	stopped, err := s.db.StopBackend(r.Context(), req)
	if errors.Is(err, db.ErrBadStop) {
		writeError(w, http.StatusBadRequest, ErrorDetail{Code: "BAD_REQUEST", Message: err.Error()})
		return
	}
	if err != nil {
		s.writeDBError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"stopped": stopped})
}

func (s *Server) handleSizes(w http.ResponseWriter, r *http.Request) {
	sess, err := s.db.InDatabase(r.Context(), r.URL.Query().Get("database"))
	if err != nil {
		s.writeDBError(w, err)
		return
	}
	sizes, err := sess.Sizes(r.Context())
	if err != nil {
		s.writeDBError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, sizes)
}
