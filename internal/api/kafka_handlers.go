package api

import (
	"encoding/json"
	"mime"
	"net/http"

	"datacc/internal/kafka"
)

// serveKafka answers /api/kafka/<name>. The connection is handled here, the rest by the Kafka session.
func (s *Server) serveKafka(w http.ResponseWriter, r *http.Request, name string) {
	if s.kafka == nil {
		writeError(w, http.StatusNotFound, ErrorDetail{Code: "BAD_REQUEST", Message: "Kafka is not available"})
		return
	}
	switch name {
	case "session":
		if r.Method != http.MethodGet {
			writeMethodNotAllowed(w)
			return
		}
		writeJSON(w, http.StatusOK, s.kafka.Info())
	case "session/connect":
		if r.Method != http.MethodPost {
			writeMethodNotAllowed(w)
			return
		}
		s.handleKafkaConnect(w, r)
	default:
		s.kafka.Serve(w, r, "/"+name)
	}
}

func (s *Server) handleKafkaConnect(w http.ResponseWriter, r *http.Request) {
	// A page of another site can send a form, but no JSON without being asked about first.
	if kind, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); kind != "application/json" {
		writeError(w, http.StatusUnsupportedMediaType, ErrorDetail{Code: "BAD_REQUEST", Message: "the request must be JSON"})
		return
	}
	s.withKept("kafka", r)
	var params kafka.Params
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&params); err != nil {
		writeError(w, http.StatusBadRequest, ErrorDetail{Code: "BAD_REQUEST", Message: "invalid request body"})
		return
	}
	if !openTunnel(w, r, &params.Config) {
		return
	}
	info, err := s.kafka.Connect(r.Context(), params)
	if err != nil {
		writeError(w, http.StatusBadRequest, ErrorDetail{Code: "BAD_REQUEST", Message: err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, info)
}
