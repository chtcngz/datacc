package api

import (
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"datacc/internal/redis"
)

// subscribeWriteTimeout is how long a browser may take to read a batch.
const subscribeWriteTimeout = 30 * time.Second

// handleRedisSubscribe answers with a stream of server-sent events: a batch of messages each, or
// {"error": …} as the last one. An error before Redis accepted the subscription is a normal answer.
func (s *Server) handleRedisSubscribe(w http.ResponseWriter, r *http.Request) {
	if !s.requireRedis(w) {
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxRequestBodyBytes)
	var req redis.SubscribeRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, ErrorDetail{Code: "BAD_REQUEST", Message: "invalid request body"})
		return
	}

	control := http.NewResponseController(w)
	started := false
	event := func(v any) error {
		data, err := json.Marshal(v)
		if err != nil {
			return err
		}
		_ = control.SetWriteDeadline(time.Now().Add(subscribeWriteTimeout))
		if _, err := w.Write(append(append([]byte("data: "), data...), "\n\n"...)); err != nil {
			return err
		}
		return control.Flush()
	}
	err := s.redis.Subscribe(redisContext(r), req, func(b redis.PubSubBatch) error {
		if !started {
			started = true
			h := w.Header()
			h.Set("Content-Type", "text/event-stream")
			h.Set("Cache-Control", "no-store")
			h.Set("X-Accel-Buffering", "no")
			w.WriteHeader(http.StatusOK)
		}
		return event(b)
	})
	switch {
	case err == nil || r.Context().Err() != nil:
	case !started:
		s.writeRedisError(w, err)
	default:
		msg := err.Error()
		var cmdErr *redis.RedisCommandError
		if errors.As(err, &cmdErr) {
			msg = cmdErr.Message
		}
		_ = event(ErrorResponse{Error: ErrorDetail{Code: "REDIS_ERROR", Message: msg}})
	}
}

func (s *Server) handleRedisPublish(w http.ResponseWriter, r *http.Request) {
	if !s.requireRedis(w) {
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxRequestBodyBytes)
	var req struct {
		Channel string `json:"channel"`
		Message string `json:"message"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, ErrorDetail{Code: "BAD_REQUEST", Message: "invalid request body"})
		return
	}
	n, err := s.redis.Publish(redisContext(r), req.Channel, req.Message)
	if err != nil {
		s.writeRedisError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, struct {
		Receivers int64 `json:"receivers"`
	}{n})
}

func (s *Server) handleRedisPubSubChannels(w http.ResponseWriter, r *http.Request) {
	if !s.requireRedis(w) {
		return
	}
	resp, err := s.redis.PubSubChannels(redisContext(r))
	if err != nil {
		s.writeRedisError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}
