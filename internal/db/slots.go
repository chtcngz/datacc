package db

import (
	"context"
	"slices"
	"sync"
	"time"
)

// fastLaneTimeout is how long a query may run in the fast lane before it has to queue.
const fastLaneTimeout = time.Second

// slots let a fixed number of queries run at once, first come, first served. Next to them there is
// one fast lane, so that opening a table does not wait for the long queries of others: a read runs
// there with a short time limit, and queues for a slot if that was not enough. The newest goes first:
// those that came before it are often long, and each would hold the lane for the whole limit.
type slots struct {
	mu       sync.Mutex
	free     int
	fastFree bool
	waiting  []*waiter
}

type waiter struct {
	fastOK  bool
	granted chan bool // tells whether it is the fast lane
}

func newSlots(n int, fastLane bool) *slots { return &slots{free: n, fastFree: fastLane} }

// acquire waits for a slot, or the fast lane if fastOK. queued is called with the waiter if it has to.
func (s *slots) acquire(ctx context.Context, fastOK bool, queued func(*waiter)) (fast bool, err error) {
	w := &waiter{fastOK: fastOK, granted: make(chan bool, 1)}
	s.mu.Lock()
	s.waiting = append(s.waiting, w)
	s.grant()
	waits := slices.Contains(s.waiting, w)
	s.mu.Unlock()
	if waits && queued != nil {
		queued(w)
	}
	select {
	case fast = <-w.granted:
		return fast, nil
	case <-ctx.Done():
	}
	s.mu.Lock()
	if i := slices.Index(s.waiting, w); i >= 0 {
		s.waiting = slices.Delete(s.waiting, i, i+1)
		s.mu.Unlock()
	} else { // granted at the same moment
		s.mu.Unlock()
		s.release(<-w.granted)
	}
	return false, ctx.Err()
}

func (s *slots) release(fast bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if fast {
		s.fastFree = true
	} else {
		s.free++
	}
	s.grant()
}

// grant hands what is free to those who wait. The caller holds mu.
func (s *slots) grant() {
	for s.free > 0 && len(s.waiting) > 0 {
		s.free--
		s.waiting[0].granted <- false
		s.waiting = s.waiting[1:]
	}
	if !s.fastFree {
		return
	}
	for i, w := range slices.Backward(s.waiting) {
		if w.fastOK {
			s.fastFree = false
			w.granted <- true
			s.waiting = slices.Delete(s.waiting, i, i+1)
			return
		}
	}
}

// position is the place of w in the queue, from 1; 0 if it does not wait.
func (s *slots) position(w *waiter) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Index(s.waiting, w) + 1
}
