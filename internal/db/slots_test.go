package db

import (
	"context"
	"testing"
	"time"
)

func TestSlots(t *testing.T) {
	ctx := context.Background()
	s := newSlots(1, true)
	if fast, _ := s.acquire(ctx, true, nil); fast {
		t.Error("a free slot goes before the fast lane")
	}
	if fast, _ := s.acquire(ctx, true, nil); !fast {
		t.Error("a read takes the fast lane when the slots are taken")
	}

	// Two more wait in order.
	queued := make(chan *waiter, 2)
	got := make(chan int, 2)
	for i := 1; i <= 2; i++ {
		go func() {
			_, _ = s.acquire(ctx, false, func(w *waiter) { queued <- w })
			got <- i
		}()
		w := <-queued
		if p := s.position(w); p != i {
			t.Errorf("position = %d, want %d", p, i)
		}
	}
	s.release(true)
	select {
	case i := <-got:
		t.Fatalf("%d ran in the fast lane", i)
	case <-time.After(20 * time.Millisecond):
	}
	s.release(false)
	if i := <-got; i != 1 {
		t.Errorf("%d came first", i)
	}
	s.release(false)
	<-got

	// One that gives up leaves the queue, and its slot is not lost.
	cctx, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := s.acquire(cctx, false, nil); err == nil {
		t.Error("cancelled, but acquired")
	}
	s.release(false)
	if fast, err := s.acquire(ctx, false, nil); fast || err != nil {
		t.Errorf("after all: %v %v", fast, err)
	}
}

func TestFastLaneTakesTheNewestFirst(t *testing.T) {
	s := newSlots(0, true)
	ctx := context.Background()
	if fast, err := s.acquire(ctx, true, nil); !fast || err != nil {
		t.Fatal(fast, err)
	}
	served := make(chan int, 3)
	for i := range 3 {
		queued := make(chan struct{})
		go func() {
			if fast, err := s.acquire(ctx, true, func(*waiter) { close(queued) }); fast && err == nil {
				served <- i
			}
		}()
		<-queued
	}
	for want := 2; want >= 0; want-- {
		s.release(true)
		if got := <-served; got != want {
			t.Errorf("number %d came first, want %d", got, want)
		}
	}
}
