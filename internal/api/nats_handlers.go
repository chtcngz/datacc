package api

import (
	"encoding/json"
	"errors"
	"io"
	"log"
	"mime"
	"net/http"
	"strings"

	"datacc/internal/natsstudio"
)

const (
	maxNATSRequest = 16 << 20 // a payload of 1 MiB as JSON, however much of it is escaped
	maxNATSArchive = 65 << 20 // the 64 MiB an archive may hold, and a little so that more is told from it
)

// serveNATS answers /api/nats/<name>. Errors are one word in message, which the screen puts into a sentence.
func (s *Server) serveNATS(w http.ResponseWriter, r *http.Request, name string) {
	if s.nats == nil {
		writeError(w, http.StatusNotFound, ErrorDetail{Code: "BAD_REQUEST", Message: "NATS is not available"})
		return
	}
	if name == "session" && r.Method == http.MethodGet {
		writeJSON(w, http.StatusOK, s.nats.Info())
		return
	}
	if name == "streams" && r.Method == http.MethodGet {
		names, err := s.nats.StreamNames(r.Context())
		natsAnswer(w, map[string][]string{"streams": names}, err)
		return
	}
	if r.Method != http.MethodPost {
		writeMethodNotAllowed(w)
		return
	}
	// A page of another site can send a form, but neither of these without being asked about first.
	wanted := "application/json"
	if name == "upload" {
		wanted = "application/octet-stream"
	}
	if kind, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); kind != wanted {
		writeError(w, http.StatusUnsupportedMediaType, ErrorDetail{Code: "BAD_REQUEST", Message: "the request must be " + wanted})
		return
	}
	session := s.nats.Session()
	if name == "upload" {
		data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxNATSArchive))
		if err != nil {
			natsAnswer(w, nil, errors.New("limit"))
			return
		}
		ref, err := session.Upload(r.URL.Query().Get("id"), data)
		natsAnswer(w, map[string]string{"file": ref}, err)
		return
	}

	var body struct {
		ID      string             `json:"id"`
		Ref     string             `json:"ref"`
		Write   *bool              `json:"write"`
		Command natsstudio.Command `json:"command"`
	}
	var params natsstudio.Params
	var into any = &body
	if name == "session/connect" {
		into = &params
		s.withKept("nats", r)
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxNATSRequest)).Decode(into); err != nil {
		natsAnswer(w, nil, errors.New("invalid"))
		return
	}
	switch name {
	case "session/connect":
		if !openTunnel(w, r, &params.Config) {
			return
		}
		info, err := s.nats.Connect(params)
		natsAnswer(w, info, err)
	case "session/open":
		conn, err := s.nats.Open(body.Write)
		natsAnswer(w, conn, err)
	case "session/disconnect":
		natsAnswer(w, s.nats.Disconnect(), nil)
	case "run":
		res, err := session.Run(body.ID, body.Command)
		if body.Command.Op == "commit" {
			logChange(body.Command.Name, err)
		}
		natsAnswer(w, res, err)
	case "text":
		text, err := session.Full(body.ID, body.Ref)
		natsAnswer(w, map[string]string{"text": text}, err)
	case "payload":
		data, err := session.Payload(body.ID, body.Ref)
		natsBytes(w, data, err)
	case "archive":
		data, _, err := session.Archive(body.ID, body.Ref)
		natsBytes(w, data, err)
	case "archive/saved":
		// Said by the page once it has all of it: only then may the stream be deleted.
		_, saved, err := session.Archive(body.ID, body.Ref)
		if err == nil {
			saved()
		}
		natsAnswer(w, struct{}{}, err)
	default:
		writeError(w, http.StatusNotFound, ErrorDetail{Code: "BAD_REQUEST", Message: "not found"})
	}
}

func natsAnswer(w http.ResponseWriter, v any, err error) {
	if err != nil {
		writeError(w, http.StatusBadRequest, ErrorDetail{Code: "BAD_REQUEST", Message: err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, v)
}

func natsBytes(w http.ResponseWriter, data []byte, err error) {
	if err != nil {
		natsAnswer(w, nil, err)
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	_, _ = w.Write(data)
}

// logChange tells which kind of change was made, not to what.
func logChange(challenge string, err error) {
	op, _, _ := strings.Cut(challenge, " ")
	if !natsstudio.IsWrite(op) {
		op = "unknown"
	}
	outcome := "ok"
	if err != nil {
		outcome = err.Error()
	}
	log.Printf("nats: %s: %s", op, outcome)
}
