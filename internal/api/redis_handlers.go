package api

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"datacc/internal/redis"
)

func (s *Server) requireRedis(w http.ResponseWriter) bool {
	if s.redis == nil {
		writeError(w, http.StatusServiceUnavailable, ErrorDetail{
			Code:    "NOT_CONNECTED",
			Message: "Redis support is not configured",
		})
		return false
	}
	return true
}

func (s *Server) handleRedisSession(w http.ResponseWriter, _ *http.Request) {
	if s.redis == nil {
		writeJSON(w, http.StatusOK, redis.SessionInfo{Databases: 16})
		return
	}
	writeJSON(w, http.StatusOK, s.redis.SessionInfo())
}

func (s *Server) handleRedisConnect(w http.ResponseWriter, r *http.Request) {
	if !s.requireRedis(w) {
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxRequestBodyBytes)
	var req redis.ConnectParams
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, ErrorDetail{
			Code:    "BAD_REQUEST",
			Message: "invalid request body",
		})
		return
	}
	info, err := s.redis.Connect(r.Context(), req)
	if err != nil {
		writeError(w, http.StatusBadRequest, ErrorDetail{
			Code:    "BAD_REQUEST",
			Message: err.Error(),
		})
		return
	}
	writeJSON(w, http.StatusOK, info)
}

func (s *Server) handleRedisSelectDB(w http.ResponseWriter, r *http.Request) {
	if !s.requireRedis(w) {
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxRequestBodyBytes)
	var req struct {
		DB int `json:"db"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, ErrorDetail{
			Code:    "BAD_REQUEST",
			Message: "invalid request body",
		})
		return
	}
	info, err := s.redis.SelectDB(r.Context(), req.DB)
	if err != nil {
		s.writeRedisError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, info)
}

func (s *Server) handleRedisTestConnection(w http.ResponseWriter, r *http.Request) {
	if !s.requireRedis(w) {
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxRequestBodyBytes)
	var req redis.ConnectParams
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, ErrorDetail{
			Code:    "BAD_REQUEST",
			Message: "invalid request body",
		})
		return
	}
	res, err := s.redis.TestConnection(r.Context(), req)
	if err != nil {
		s.writeRedisError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleRedisDeleteByRegex(w http.ResponseWriter, r *http.Request) {
	if !s.requireRedis(w) {
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxRequestBodyBytes)
	var req redis.DeleteByRegexRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, ErrorDetail{
			Code:    "BAD_REQUEST",
			Message: "invalid request body",
		})
		return
	}
	res, err := s.redis.DeleteByRegex(r.Context(), req)
	if err != nil {
		s.writeRedisError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleRedisKeys(w http.ResponseWriter, r *http.Request) {
	if !s.requireRedis(w) {
		return
	}
	q := r.URL.Query()
	pattern := q.Get("pattern")
	cursor := q.Get("cursor")
	count := 200
	if rawCount := strings.TrimSpace(q.Get("count")); rawCount != "" {
		if n, err := strconv.Atoi(rawCount); err == nil {
			count = n
		}
	}
	resp, err := s.redis.ScanKeys(r.Context(), pattern, cursor, count)
	if err != nil {
		s.writeRedisError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleRedisGetKey(w http.ResponseWriter, r *http.Request) {
	if !s.requireRedis(w) {
		return
	}
	key := r.URL.Query().Get("key")
	if key == "" {
		writeError(w, http.StatusBadRequest, ErrorDetail{
			Code:    "BAD_REQUEST",
			Message: "key query parameter is required",
		})
		return
	}
	resp, err := s.redis.GetKey(r.Context(), key)
	if err != nil {
		s.writeRedisError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleRedisMutateKey(w http.ResponseWriter, r *http.Request) {
	if !s.requireRedis(w) {
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxRequestBodyBytes)
	var req redis.MutateKeyRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, ErrorDetail{
			Code:    "BAD_REQUEST",
			Message: "invalid request body",
		})
		return
	}
	resp, err := s.redis.MutateKey(r.Context(), req)
	if err != nil {
		s.writeRedisError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleRedisDeleteKeys(w http.ResponseWriter, r *http.Request) {
	if !s.requireRedis(w) {
		return
	}
	var keys []string
	if qKey := r.URL.Query().Get("key"); qKey != "" {
		keys = []string{qKey}
	} else {
		r.Body = http.MaxBytesReader(w, r.Body, maxRequestBodyBytes)
		var req struct {
			Keys []string `json:"keys"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, ErrorDetail{
				Code:    "BAD_REQUEST",
				Message: "key query param or JSON keys array is required",
			})
			return
		}
		keys = req.Keys
	}
	deleted, err := s.redis.DeleteKeys(r.Context(), keys)
	if err != nil {
		s.writeRedisError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, struct {
		Deleted int64 `json:"deleted"`
	}{Deleted: deleted})
}

func (s *Server) handleRedisCommand(w http.ResponseWriter, r *http.Request) {
	if !s.requireRedis(w) {
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxRequestBodyBytes)
	var req struct {
		Command string   `json:"command"`
		Args    []string `json:"args"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, ErrorDetail{
			Code:    "BAD_REQUEST",
			Message: "invalid request body",
		})
		return
	}
	resp, err := s.redis.ExecuteCommand(r.Context(), req.Command, req.Args)
	if err != nil {
		s.writeRedisError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleRedisInfo(w http.ResponseWriter, r *http.Request) {
	if !s.requireRedis(w) {
		return
	}
	resp, err := s.redis.GetInfo(r.Context())
	if err != nil {
		s.writeRedisError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) writeRedisError(w http.ResponseWriter, err error) {
	if errors.Is(err, redis.ErrNotConnected) {
		writeError(w, http.StatusServiceUnavailable, ErrorDetail{
			Code:    "NOT_CONNECTED",
			Message: err.Error(),
		})
		return
	}
	if errors.Is(err, redis.ErrKeyNotFound) {
		writeError(w, http.StatusNotFound, ErrorDetail{
			Code:    "KEY_NOT_FOUND",
			Message: "key not found",
		})
		return
	}
	var badReq *redis.BadRequestError
	if errors.As(err, &badReq) {
		writeError(w, http.StatusBadRequest, ErrorDetail{
			Code:    "BAD_REQUEST",
			Message: badReq.Message,
		})
		return
	}
	var cmdErr *redis.RedisCommandError
	if errors.As(err, &cmdErr) {
		writeError(w, http.StatusBadRequest, ErrorDetail{
			Code:    "REDIS_ERROR",
			Message: cmdErr.Message,
		})
		return
	}
	writeError(w, http.StatusInternalServerError, ErrorDetail{
		Code:    "INTERNAL_ERROR",
		Message: err.Error(),
	})
}
