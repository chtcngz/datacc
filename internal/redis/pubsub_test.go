package redis

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"
)

type listener struct {
	batches chan PubSubBatch
	err     chan error
	stop    context.CancelFunc
}

// listen subscribes and returns when Redis has accepted it.
func listen(t *testing.T, m *Manager, req SubscribeRequest) *listener {
	t.Helper()
	ctx, stop := context.WithCancel(context.Background())
	l := &listener{make(chan PubSubBatch, 1000), make(chan error, 1), stop}
	t.Cleanup(stop)
	go func() { l.err <- m.Subscribe(ctx, req, func(b PubSubBatch) error { l.batches <- b; return nil }) }()
	select {
	case b := <-l.batches:
		if len(b.Messages) != 0 {
			t.Fatalf("first batch: %+v", b)
		}
	case err := <-l.err:
		t.Fatal(err)
	}
	return l
}

func (l *listener) messages(t *testing.T, n int) []PubSubMessage {
	t.Helper()
	var all []PubSubMessage
	for timeout := time.After(5 * time.Second); len(all) < n; {
		select {
		case b := <-l.batches:
			all = append(all, b.Messages...)
		case err := <-l.err:
			t.Fatalf("ended after %d messages: %v", len(all), err)
		case <-timeout:
			t.Fatalf("%d of %d messages", len(all), n)
		}
	}
	return all
}

func (l *listener) ended(t *testing.T) error {
	t.Helper()
	select {
	case err := <-l.err:
		return err
	case <-time.After(5 * time.Second):
		t.Fatal("the subscription did not end")
		return nil
	}
}

func TestPubSub(t *testing.T) {
	m, ctx, other := guardRedis(t)
	l := listen(t, m, SubscribeRequest{Channels: []string{"t:news", "t:news", ""}, Patterns: []string{"t:job:*"}})

	list, err := m.PubSubChannels(ctx)
	if err != nil || fmt.Sprint(list.Channels) != "[{t:news 1}]" || list.Total != 1 || list.Patterns != 1 {
		t.Errorf("channels: %+v %v", list, err)
	}
	if n, err := m.Publish(ctx, "t:news", "héllo\n"); err != nil || n != 1 {
		t.Errorf("publish: %d %v", n, err)
	}
	other("PUBLISH", "t:other", "not for us")
	other("PUBLISH", "t:job:7", "\xff\x00")
	other("PUBLISH", "t:news", strings.Repeat("é", maxMessageBytes))
	got := l.messages(t, 3)
	if g := got[0]; g.Channel != "t:news" || g.Message != "héllo\n" || g.Size != 7 || time.Since(time.UnixMilli(g.Time)) > time.Minute {
		t.Errorf("%+v", g)
	}
	if g := got[1]; g.Channel != "t:job:7" || g.Pattern != "t:job:*" || g.Message != "ff00" || !g.Binary {
		t.Errorf("%+v", g)
	}
	if g := got[2]; !g.Truncated || g.Binary || len(g.Message) != maxMessageBytes || g.Size != 2*maxMessageBytes {
		t.Errorf("long message: %d of %d bytes, truncated %t", len(g.Message), g.Size, g.Truncated)
	}

	l.stop()
	if err := l.ended(t); !errors.Is(err, context.Canceled) {
		t.Errorf("ended with %v", err)
	}
	for i := 0; other("PUBSUB", "NUMPAT").Int != 0; i++ {
		if i == 50 {
			t.Fatal("the connection stayed open")
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func TestSubscriptionIsRefused(t *testing.T) {
	m, ctx, other := guardRedis(t)
	none := func(PubSubBatch) error { t.Error("something was passed on"); return nil }
	var bad *BadRequestError
	if err := m.Subscribe(ctx, SubscribeRequest{}, none); !errors.As(err, &bad) {
		t.Errorf("got %v", err)
	}
	other("ACL", "SETUSER", "deaf", "on", ">pw", "~*", "+@all", "resetchannels")
	t.Cleanup(func() { other("ACL", "DELUSER", "deaf") })
	p := m.SessionInfo()
	deaf := NewManager(ctx, ConnectParams{Host: p.Host, Port: p.Port, Username: "deaf", Password: "pw"})
	defer deaf.Close()
	var cmdErr *RedisCommandError
	if err := deaf.Subscribe(ctx, SubscribeRequest{Channels: []string{"a"}}, none); !errors.As(err, &cmdErr) {
		t.Errorf("got %v", err)
	}
}

func TestSubscriptionsAreLimitedAndEndTogether(t *testing.T) {
	m, ctx, _ := guardRedis(t)
	var all []*listener
	for range maxSubscriptions {
		all = append(all, listen(t, m, SubscribeRequest{Channels: []string{"a"}}))
	}
	var bad *BadRequestError
	if err := m.Subscribe(ctx, SubscribeRequest{Channels: []string{"a"}}, nil); !errors.As(err, &bad) {
		t.Errorf("one too many: %v", err)
	}
	p := m.SessionInfo()
	if _, err := m.Connect(ctx, ConnectParams{Host: p.Host, Port: p.Port, DB: p.DB}); err != nil {
		t.Fatal(err)
	}
	for _, l := range all {
		if err := l.ended(t); !errors.Is(err, errSubscriptionClosed) {
			t.Errorf("ended with %v", err)
		}
	}
	listen(t, m, SubscribeRequest{Channels: []string{"a"}}).stop()
}

// A browser that does not read must not make Redis hold the messages.
func TestSlowReaderDropsMessages(t *testing.T) {
	m, ctx, other := guardRedis(t)
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	ready, resume, dropped := make(chan bool), make(chan bool), make(chan int, 10)
	go func() {
		calls := 0
		_ = m.Subscribe(ctx, SubscribeRequest{Channels: []string{"fast"}}, func(b PubSubBatch) error {
			if calls++; calls == 1 {
				ready <- true
			} else if calls == 2 {
				ready <- true
				<-resume
			} else {
				dropped <- b.Dropped
			}
			return nil
		})
	}()
	<-ready
	other("PUBLISH", "fast", "1")
	<-ready // now it is stuck
	other("EVAL", "for i=1,3000 do redis.call('PUBLISH','fast',i) end", "0")
	time.Sleep(200 * time.Millisecond)
	if clients := other("CLIENT", "LIST", "TYPE", "pubsub").Str; !strings.Contains(clients, " omem=0 ") {
		t.Errorf("Redis still holds messages: %s", clients)
	}
	close(resume)
	if n := <-dropped; n != 3000-maxPendingMessages {
		t.Errorf("%d dropped", n)
	}
}

func TestTooManyMessagesEndTheSubscription(t *testing.T) {
	m, _, other := guardRedis(t)
	l := listen(t, m, SubscribeRequest{Patterns: []string{"*"}})
	stop := time.After(6 * time.Second)
	for {
		select {
		case err := <-l.err:
			var cmdErr *RedisCommandError
			if !errors.As(err, &cmdErr) || !strings.Contains(cmdErr.Message, "to protect Redis") {
				t.Fatalf("got %v", err)
			}
			return
		case <-stop:
			t.Fatal("it did not end")
		default:
			other("EVAL", "for i=1,1000 do redis.call('PUBLISH','fast',i) end", "0")
			time.Sleep(50 * time.Millisecond)
		}
	}
}
