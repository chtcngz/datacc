package api

import (
	"context"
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
	s.withKept("redis", r)
	r.Body = http.MaxBytesReader(w, r.Body, maxRequestBodyBytes)
	var req redis.ConnectParams
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, ErrorDetail{
			Code:    "BAD_REQUEST",
			Message: "invalid request body",
		})
		return
	}
	if !openTunnel(w, r, &req.Config) {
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
	s.withKept("redis", r)
	r.Body = http.MaxBytesReader(w, r.Body, maxRequestBodyBytes)
	var req redis.ConnectParams
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, ErrorDetail{
			Code:    "BAD_REQUEST",
			Message: "invalid request body",
		})
		return
	}
	if !openTunnel(w, r, &req.Config) {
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
	res, err := s.redis.DeleteByRegex(redisContext(r), req)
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
	resp, err := s.redis.ScanKeys(redisContext(r), pattern, cursor, count)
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
	resp, err := s.redis.GetKey(redisContext(r), key)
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
	resp, err := s.redis.MutateKey(redisContext(r), req)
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
	deleted, err := s.redis.DeleteKeys(redisContext(r), keys)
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
	resp, err := s.redis.ExecuteCommand(redisContext(r), req.Command, req.Args)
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
	resp, err := s.redis.GetInfo(redisContext(r))
	if err != nil {
		s.writeRedisError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

// handleRedisSlowLog changes the slow log, if the method says so, and answers with how it is then.
func (s *Server) handleRedisSlowLog(w http.ResponseWriter, r *http.Request) {
	if !s.requireRedis(w) {
		return
	}
	ctx := redisContext(r)
	var err error
	switch r.Method {
	case http.MethodPut:
		r.Body = http.MaxBytesReader(w, r.Body, maxRequestBodyBytes)
		var req struct {
			SlowerThanUs *int64 `json:"slowerThanUs"`
		}
		if json.NewDecoder(r.Body).Decode(&req) != nil || req.SlowerThanUs == nil {
			writeError(w, http.StatusBadRequest, ErrorDetail{
				Code:    "BAD_REQUEST",
				Message: "slowerThanUs is required",
			})
			return
		}
		err = s.redis.SetSlowLogThreshold(ctx, *req.SlowerThanUs)
	case http.MethodDelete:
		err = s.redis.ResetSlowLog(ctx)
	}
	if err != nil {
		s.writeRedisError(w, err)
		return
	}
	count, _ := strconv.Atoi(r.URL.Query().Get("count"))
	resp, err := s.redis.SlowLog(ctx, count)
	if err != nil {
		s.writeRedisError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleRedisMemory(w http.ResponseWriter, r *http.Request) {
	if !s.requireRedis(w) {
		return
	}
	resp, err := s.redis.MemoryUsage(redisContext(r), r.URL.Query().Get("pattern"), r.URL.Query().Get("cursor"))
	if err != nil {
		s.writeRedisError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleRedisFind(w http.ResponseWriter, r *http.Request) {
	if !s.requireRedis(w) {
		return
	}
	resp, err := s.redis.FindKeys(redisContext(r), r.URL.Query().Get("text"), r.URL.Query().Get("cursor"))
	if err != nil {
		s.writeRedisError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

// redisContext adds the window and the logical database that a request is for.
func redisContext(r *http.Request) context.Context {
	scope := redis.Scope{Window: r.Header.Get("X-Window-Id")}
	if n, err := strconv.Atoi(r.Header.Get("X-Redis-DB")); err == nil && n >= 0 && n <= 255 {
		scope.DB = &n
	}
	return redis.WithScope(r.Context(), scope)
}

func (s *Server) writeRedisError(w http.ResponseWriter, err error) {
	var tooLarge *redis.ReplyTooLargeError
	if errors.As(err, &tooLarge) {
		writeError(w, http.StatusBadRequest, ErrorDetail{
			Code:    "REDIS_ERROR",
			Message: err.Error(),
		})
		return
	}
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
	var conflict *redis.ConflictError
	if errors.As(err, &conflict) {
		writeError(w, http.StatusConflict, ErrorDetail{
			Code:     "CONFLICT",
			Message:  conflict.Message,
			Conflict: &RedisConflict{Reason: conflict.Reason, Current: conflict.Current},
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
