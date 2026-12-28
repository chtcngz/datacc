package natsstudio

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/nats-io/nats.go"
)

const (
	namesTimeout = 3 * time.Second
	maxNames     = 10000
)

// StreamNames lists the streams for the search of the page around the screen; those of KV buckets and
// object stores are among them. It stands beside the screen's operations: it does not end a preview that
// waits for its confirmation, nor a connection that is being made again.
func (s *Service) StreamNames(ctx context.Context) ([]string, error) {
	s.manager.mu.Lock()
	current := s.manager.current
	s.manager.mu.Unlock()
	if current == nil {
		// The screen was not opened yet. It will use the same connection.
		if _, err := s.Open(nil); err != nil {
			return nil, err
		}
		s.manager.mu.Lock()
		current = s.manager.current
		s.manager.mu.Unlock()
	}
	if current == nil || !current.nc.IsConnected() {
		return nil, errors.New("connection")
	}
	ctx, cancel := context.WithTimeout(ctx, namesTimeout)
	defer cancel()
	return current.names(ctx)
}

func (s *session) names(ctx context.Context) ([]string, error) {
	s.naming.Lock()
	defer s.naming.Unlock()
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	s.namesDenied.Store(&cancel)
	defer s.namesDenied.Store(nil)

	all := []string{}
	for len(all) < maxNames {
		data, err := s.request(ctx, s.prefix+namesSubject, map[string]int{"offset": len(all)})
		if err != nil {
			return nil, namesProblem(ctx, err)
		}
		var page struct {
			Error *struct {
				Code    int `json:"code"`
				ErrCode int `json:"err_code"`
			} `json:"error"`
			Total   int      `json:"total"`
			Streams []string `json:"streams"`
		}
		if json.Unmarshal(data, &page) != nil {
			return nil, invalid
		}
		if e := page.Error; e != nil {
			if e.ErrCode == 10039 || e.ErrCode == 10076 {
				return nil, disabled
			}
			return nil, apiFailure
		}
		all = append(all, page.Streams...)
		if len(page.Streams) == 0 || len(all) >= page.Total {
			break
		}
	}
	return all, nil
}

const namesSubject = "STREAM.NAMES"

func namesProblem(ctx context.Context, err error) error {
	switch {
	case context.Cause(ctx) == refused:
		return refused
	case errors.Is(err, nats.ErrNoResponders):
		return disabled // no JetStream here
	case errors.Is(err, context.DeadlineExceeded), errors.Is(err, nats.ErrTimeout):
		return errors.New("timeout")
	case err == limit || err == invalid:
		return err
	}
	return errors.New("connection")
}

// refusedNames takes a refusal of StreamNames' own request. Left to the screen, it would end the
// operation the screen has in hand.
func (s *session) refusedNames(e error) bool {
	stop := s.namesDenied.Load()
	if stop == nil || !strings.Contains(e.Error(), namesSubject) {
		return false
	}
	(*stop)(refused)
	return true
}
