package api

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5/pgconn"

	"datacc/internal/db"
	"datacc/internal/kafka"
	"datacc/internal/natsstudio"
	"datacc/internal/sshtunnel"
	"datacc/internal/xlsx"
)

type healthResponse struct {
	Status             string `json:"status"`
	Version            string `json:"version,omitempty"`
	DBConnected        bool   `json:"dbConnected"`
	AutoConnected      bool   `json:"autoConnected"`
	RedisConnected     bool   `json:"redisConnected"`
	RedisAutoConnected bool   `json:"redisAutoConnected"`
	KafkaConnected     bool   `json:"kafkaConnected"`
	KafkaAutoConnected bool   `json:"kafkaAutoConnected"`
	NATSConnected      bool   `json:"natsConnected"`
	NATSAutoConnected  bool   `json:"natsAutoConnected"`
	AuthRequired       bool   `json:"authRequired"`
	DefaultTheme       string `json:"defaultTheme"`
}

type sessionResponse struct {
	Connected     bool      `json:"connected"`
	AutoConnected bool      `json:"autoConnected"`
	DefaultTheme  string    `json:"defaultTheme"`
	DefaultEngine string    `json:"defaultEngine,omitempty"`
	HTTPClient    bool      `json:"httpClient"`
	Keeps         bool      `json:"keeps,omitempty"`   // see Config.Keep
	CanQuit       bool      `json:"canQuit,omitempty"` // see Config.Quit
	Host          string    `json:"host"`
	Port          int       `json:"port"`
	Database      string    `json:"database"`
	User          string    `json:"user"`
	SSLMode       string    `json:"sslMode"`
	ServerVersion string    `json:"serverVersion"`
	Limits        db.Limits `json:"limits"`
	sshtunnel.Info
}

type cancelResponse struct {
	QueryID   string `json:"queryId"`
	Cancelled bool   `json:"cancelled"`
}

func (s *Server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	redisConn := false
	redisAuto := false
	if s.redis != nil {
		redisConn = s.redis.IsConnected()
		redisAuto = s.redis.IsAutoConnected()
	}
	var kafkaInfo kafka.Info
	if s.kafka != nil {
		kafkaInfo = s.kafka.Info()
	}
	var natsInfo natsstudio.Info
	if s.nats != nil {
		natsInfo = s.nats.Info()
	}
	writeJSON(w, http.StatusOK, healthResponse{
		Status:             "ok",
		Version:            s.version,
		DBConnected:        s.db.IsConnected(),
		AutoConnected:      s.db.IsAutoConnected(),
		RedisConnected:     redisConn,
		RedisAutoConnected: redisAuto,
		KafkaConnected:     kafkaInfo.Connected,
		KafkaAutoConnected: kafkaInfo.AutoConnected,
		NATSConnected:      natsInfo.Connected,
		NATSAutoConnected:  natsInfo.AutoConnected,
		AuthRequired:       s.authToken != "",
		DefaultTheme:       s.theme(),
	})
}

func (s *Server) handleSession(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.toSessionResponse(s.db.SessionInfo()))
}

func (s *Server) handleConnect(w http.ResponseWriter, r *http.Request) {
	s.withKept("postgres", r)
	r.Body = http.MaxBytesReader(w, r.Body, maxRequestBodyBytes)
	var req db.ConnectParams
	dec := json.NewDecoder(r.Body)
	if err := dec.Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, ErrorDetail{
			Code:    "BAD_REQUEST",
			Message: "invalid request body",
		})
		return
	}

	if !openTunnel(w, r, &req.Config) {
		return
	}
	info, err := s.db.Connect(r.Context(), req)
	if err != nil {
		writeError(w, http.StatusBadRequest, ErrorDetail{
			Code:    "BAD_REQUEST",
			Message: err.Error(),
		})
		return
	}
	writeJSON(w, http.StatusOK, s.toSessionResponse(info))
}

func (s *Server) handleTestConnection(w http.ResponseWriter, r *http.Request) {
	s.withKept("postgres", r)
	r.Body = http.MaxBytesReader(w, r.Body, maxRequestBodyBytes)
	var req db.ConnectParams
	dec := json.NewDecoder(r.Body)
	if err := dec.Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, ErrorDetail{
			Code:    "BAD_REQUEST",
			Message: "invalid request body",
		})
		return
	}

	if !openTunnel(w, r, &req.Config) {
		return
	}
	res, err := s.db.TestConnection(r.Context(), req)
	if err != nil {
		writeError(w, http.StatusBadRequest, ErrorDetail{
			Code:    "BAD_REQUEST",
			Message: err.Error(),
		})
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleSchema(w http.ResponseWriter, r *http.Request) {
	rawInclude := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("includeSystem")))
	includeSystem := rawInclude == "true" || rawInclude == "1"

	sess, err := s.db.InDatabase(r.Context(), r.URL.Query().Get("database"))
	if err != nil {
		s.writeDBError(w, err)
		return
	}
	schema, err := sess.GetSchema(r.Context(), includeSystem)
	if err != nil {
		s.writeDBError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, schema)
}

func (s *Server) handleTableDDL(w http.ResponseWriter, r *http.Request) {
	schemaName := strings.TrimSpace(r.URL.Query().Get("schema"))
	tableName := strings.TrimSpace(r.URL.Query().Get("table"))
	if schemaName == "" || tableName == "" {
		writeError(w, http.StatusBadRequest, ErrorDetail{
			Code:    "BAD_REQUEST",
			Message: "schema and table query parameters are required",
		})
		return
	}
	sess, err := s.db.InDatabase(r.Context(), r.URL.Query().Get("database"))
	if err != nil {
		s.writeDBError(w, err)
		return
	}
	ddl, err := sess.GetTableDDL(r.Context(), schemaName, tableName)
	if err != nil {
		s.writeDBError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, ddl)
}

func (s *Server) handleQuery(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxRequestBodyBytes)
	var req db.QueryRequest
	dec := json.NewDecoder(r.Body)
	if err := dec.Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, ErrorDetail{
			Code:    "BAD_REQUEST",
			Message: "invalid request body",
		})
		return
	}
	if strings.TrimSpace(req.SQL) == "" {
		writeError(w, http.StatusBadRequest, ErrorDetail{
			Code:    "BAD_REQUEST",
			Message: "sql must not be empty",
		})
		return
	}

	sess, err := s.db.InDatabase(r.Context(), req.Database)
	if err != nil {
		s.writeDBError(w, err)
		return
	}
	resp, err := sess.ExecuteQuery(r.Context(), req)
	if err != nil {
		s.writeDBError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleCancelQuery(w http.ResponseWriter, r *http.Request, queryID string) {
	cancelled, err := s.db.Cancel(r.Context(), queryID)
	if err != nil {
		s.writeDBError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, cancelResponse{
		QueryID:   queryID,
		Cancelled: cancelled,
	})
}

func (s *Server) handleQueryStatus(w http.ResponseWriter, queryID string) {
	writeJSON(w, http.StatusOK, s.db.QueryStatus(queryID))
}

func (s *Server) handleCloseConsole(w http.ResponseWriter, consoleID string) {
	s.db.CloseConsole(consoleID)
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleMutate(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxRequestBodyBytes)
	var req db.MutateRequest
	dec := json.NewDecoder(r.Body)
	dec.UseNumber()
	if err := dec.Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, ErrorDetail{
			Code:    "BAD_REQUEST",
			Message: "invalid request body",
		})
		return
	}

	sess, err := s.db.InDatabase(r.Context(), req.Database)
	if err != nil {
		s.writeDBError(w, err)
		return
	}
	resp, err := sess.MutateData(r.Context(), req)
	if err != nil {
		s.writeDBError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

// maxImportBodyBytes bounds a file to import. It is streamed, not held in memory.
const maxImportBodyBytes = 1 << 30

// maxImportHeaderBytes bounds the first line, which says where the rows go.
const maxImportHeaderBytes = 1 << 20

func (s *Server) handleImport(w http.ResponseWriter, r *http.Request) {
	body := bufio.NewReaderSize(http.MaxBytesReader(w, r.Body, maxImportBodyBytes), maxImportHeaderBytes)
	var req db.ImportRequest
	line, err := body.ReadSlice('\n')
	if err != nil || json.Unmarshal(line, &req) != nil {
		writeError(w, http.StatusBadRequest, ErrorDetail{
			Code:    "BAD_REQUEST",
			Message: "the first line of the body must be the JSON of the import, the rows follow it",
		})
		return
	}
	sess, err := s.db.InDatabase(r.Context(), req.Database)
	if err != nil {
		s.writeDBError(w, err)
		return
	}
	resp, err := sess.ImportRows(r.Context(), req, body)
	if err != nil {
		// A browser that is still sending would see a broken connection instead of the reason.
		_, _ = io.Copy(io.Discard, body)
		s.writeDBError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleExport(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxRequestBodyBytes)
	var req db.ExportRequest
	dec := json.NewDecoder(r.Body)
	if err := dec.Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, ErrorDetail{
			Code:    "BAD_REQUEST",
			Message: "invalid request body",
		})
		return
	}
	if strings.TrimSpace(req.SQL) == "" {
		writeError(w, http.StatusBadRequest, ErrorDetail{
			Code:    "BAD_REQUEST",
			Message: "sql must not be empty",
		})
		return
	}
	format := strings.ToLower(strings.TrimSpace(req.Format))
	if _, ok := db.ExportFormats[format]; !ok {
		writeError(w, http.StatusBadRequest, ErrorDetail{
			Code:    "BAD_REQUEST",
			Message: "format must be csv, json or xlsx",
		})
		return
	}
	req.Format = format

	sess, err := s.db.InDatabase(r.Context(), req.Database)
	if err != nil {
		s.writeDBError(w, err)
		return
	}
	headersSent := false
	out := newExportWriter(w)
	err = sess.ExportQuery(r.Context(), out, req, func(filename, contentType string) {
		headersSent = true
		w.Header().Set("Content-Type", contentType)
		w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", filename))
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusOK)
	})
	if err != nil && !headersSent {
		s.writeDBError(w, err)
		return
	}
	if err != nil {
		// The status is out. Breaking the connection is what tells the client that the file is not whole.
		log.Printf("api: export ended early: %v", err)
		panic(http.ErrAbortHandler)
	}
}

// maxXLSXBodyBytes bounds the rows of a grid's page that are made an Excel file.
const maxXLSXBodyBytes = 128 << 20

// handleXLSX makes an Excel file of the rows in the body: those the grid shows, with their edits.
func (s *Server) handleXLSX(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Columns []xlsx.Column `json:"columns"`
		Rows    [][]any       `json:"rows"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxXLSXBodyBytes))
	dec.UseNumber()
	if err := dec.Decode(&req); err != nil || len(req.Columns) == 0 {
		writeError(w, http.StatusBadRequest, ErrorDetail{Code: "BAD_REQUEST", Message: "columns and rows are required"})
		return
	}
	var file bytes.Buffer
	sheet, err := xlsx.NewWriter(&file, req.Columns)
	for i := 0; err == nil && i < len(req.Rows); i++ {
		err = sheet.Row(req.Rows[i])
	}
	if err == nil {
		err = sheet.Close()
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, ErrorDetail{Code: "BAD_REQUEST", Message: err.Error()})
		return
	}
	w.Header().Set("Content-Type", xlsx.ContentType)
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Cut-Cells", strconv.Itoa(sheet.Cut))
	_, _ = w.Write(file.Bytes())
}

func (s *Server) toSessionResponse(info db.SessionInfo) sessionResponse {
	return sessionResponse{
		Connected:     info.Connected,
		AutoConnected: info.AutoConnected,
		DefaultTheme:  s.theme(),
		DefaultEngine: s.defaultEngine,
		HTTPClient:    !s.noHTTPClient,
		Keeps:         s.keep != nil,
		CanQuit:       s.quit != nil,
		Host:          info.Host,
		Port:          info.Port,
		Database:      info.Database,
		User:          info.User,
		SSLMode:       info.SSLMode,
		ServerVersion: info.ServerVersion,
		Limits:        info.Limits,
		Info:          info.Info,
	}
}

// hintOf explains the errors that come from datacc's own time limits.
func hintOf(e *pgconn.PgError) string {
	if e.Hint != "" {
		return e.Hint
	}
	switch e.Code {
	case "57014":
		return "The time limit is a setting of the data source (Options). For one console: SET statement_timeout = '5min'."
	case "25006":
		return "This data source is read-only. That is a setting of the data source (Options)."
	case "55P03":
		return "Someone else's open transaction holds a lock on this. Server (top right) shows which, and can end it; the time limit is a setting of the data source (Options)."
	}
	return ""
}

func (s *Server) writeDBError(w http.ResponseWriter, err error) {
	status, detail := dbErrorDetail(err)
	var consoleErr *db.ConsoleError
	if errors.As(err, &consoleErr) {
		detail.TxStatus = consoleErr.TxStatus
	}
	writeError(w, status, detail)
}

func dbErrorDetail(err error) (int, ErrorDetail) {
	if errors.Is(err, db.ErrTransactionLost) {
		return http.StatusConflict, ErrorDetail{
			Code:    "TRANSACTION_LOST",
			Message: err.Error(),
		}
	}
	if errors.Is(err, db.ErrNotConnected) {
		return http.StatusServiceUnavailable, ErrorDetail{
			Code:    "NOT_CONNECTED",
			Message: "not connected to PostgreSQL",
		}
	}
	var busy *db.BusyError
	if errors.As(err, &busy) {
		return http.StatusServiceUnavailable, ErrorDetail{
			Code:    "SERVER_BUSY",
			Message: busy.Error(),
			Hint:    "Make the query lighter, or run it when the server has less to do. Giving way is a setting of the data source (Options).",
		}
	}
	if errors.Is(err, db.ErrConnectionLimit) {
		return http.StatusServiceUnavailable, ErrorDetail{
			Code:    "CONNECTION_LIMIT",
			Message: db.ErrConnectionLimit.Error(),
			Hint:    "Commit or roll back open transactions, or close consoles. The number is a setting of the data source (Options).",
		}
	}
	if errors.Is(err, db.ErrQueryCancelled) {
		return statusClientClosedRequest, ErrorDetail{
			Code:    "QUERY_CANCELLED",
			Message: "query was cancelled",
		}
	}
	if errors.Is(err, db.ErrRowConflict) {
		return http.StatusConflict, ErrorDetail{
			Code:    "ROW_CONFLICT",
			Message: err.Error(),
		}
	}
	var badReq *db.BadRequestError
	if errors.As(err, &badReq) {
		return http.StatusBadRequest, ErrorDetail{
			Code:    "BAD_REQUEST",
			Message: badReq.Message,
		}
	}
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) {
		return http.StatusBadRequest, ErrorDetail{
			Code:     "SQL_ERROR",
			Message:  pgErr.Message,
			SQLState: pgErr.Code,
			Detail:   pgErr.Detail,
			Hint:     hintOf(pgErr),
			Position: pgErr.Position,
		}
	}
	return http.StatusInternalServerError, ErrorDetail{
		Code:    "INTERNAL_ERROR",
		Message: err.Error(),
	}
}
