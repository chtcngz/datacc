package redis

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// Redis keeps what a subscriber has not read yet in its own memory, so messages are always read at once
// and dropped here if the browser cannot follow. A subscription that makes Redis send too much ends.
const (
	maxSubscriptions   = 8
	maxSubscribedNames = 100
	maxPendingMessages = 500
	maxPendingBytes    = 2 << 20
	maxMessageBytes    = 16 << 10 // of a message that is shown
	pubSubBatchTime    = 200 * time.Millisecond
	pubSubPingTime     = 20 * time.Second
	pubSubRateTime     = 2 * time.Second
	maxPubSubRate      = 5000     // messages a second
	maxPubSubByteRate  = 10 << 20 // bytes a second
	maxListedChannels  = 500
)

// SubscribeRequest is the body of POST /api/redis/pubsub/subscribe.
type SubscribeRequest struct {
	Channels []string `json:"channels"`
	Patterns []string `json:"patterns"`
}

// PubSubMessage is a message that somebody published.
type PubSubMessage struct {
	Time      int64  `json:"time"` // when it arrived, in Unix milliseconds
	Channel   string `json:"channel"`
	Pattern   string `json:"pattern,omitempty"` // that the channel matched
	Message   string `json:"message"`
	Size      int    `json:"size"`
	Truncated bool   `json:"truncated,omitempty"`
	Binary    bool   `json:"binary,omitempty"` // Message is in hexadecimal
}

// PubSubBatch is what arrived since the last one. An empty one says that the subscription lives.
type PubSubBatch struct {
	Messages []PubSubMessage `json:"messages"`
	Dropped  int             `json:"dropped,omitempty"` // messages that came too fast to be shown
}

// PubSubChannel is a channel that somebody listens to.
type PubSubChannel struct {
	Name        string `json:"name"`
	Subscribers int64  `json:"subscribers"`
}

// PubSubChannelsResponse is returned by GET /api/redis/pubsub/channels.
type PubSubChannelsResponse struct {
	Channels []PubSubChannel `json:"channels"`
	Total    int             `json:"total"`
	Patterns int64           `json:"patterns"` // subscriptions to patterns
}

var errSubscriptionClosed = errors.New("ended: the Redis connection was changed or closed")

// subscriptions holds the running ones of a kind, to end them when the connection changes.
type subscriptions struct {
	mu   sync.Mutex
	ends map[*context.CancelCauseFunc]struct{}
}

func (s *subscriptions) begin(ctx context.Context, most int, tooMany string) (context.Context, func(), error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.ends) >= most {
		return nil, nil, &BadRequestError{Message: tooMany}
	}
	ctx, cancel := context.WithCancelCause(ctx)
	if s.ends == nil {
		s.ends = make(map[*context.CancelCauseFunc]struct{})
	}
	s.ends[&cancel] = struct{}{}
	return ctx, func() {
		cancel(nil)
		s.mu.Lock()
		delete(s.ends, &cancel)
		s.mu.Unlock()
	}, nil
}

func (s *subscriptions) endAll() {
	s.mu.Lock()
	defer s.mu.Unlock()
	for cancel := range s.ends {
		(*cancel)(errSubscriptionClosed)
	}
}

// EndSubscriptions ends all that listen: the subscriptions and who watches the commands.
func (m *Manager) EndSubscriptions() {
	m.subscriptions.endAll()
	m.monitors.endAll()
}

// Subscribe listens on a connection of its own until ctx ends, and passes on what arrives. The first
// batch, an empty one, says that Redis has accepted the subscription.
func (m *Manager) Subscribe(ctx context.Context, req SubscribeRequest, emit func(PubSubBatch) error) error {
	channels, patterns := names(req.Channels), names(req.Patterns)
	n := len(channels) + len(patterns)
	if n == 0 || n > maxSubscribedNames {
		return &BadRequestError{Message: fmt.Sprintf("1 to %d channels or patterns are needed", maxSubscribedNames)}
	}
	m.mu.Lock()
	params := m.params
	m.unlock()
	if params.Host == "" {
		return ErrNotConnected
	}
	ctx, end, err := m.subscriptions.begin(ctx, maxSubscriptions, fmt.Sprintf("%d subscriptions are running already. End one in another window first", maxSubscriptions))
	if err != nil {
		return err
	}
	defer end()

	c, err := dialRedis(ctx, params)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrNotConnected, err)
	}
	defer context.AfterFunc(ctx, func() { _ = c.close() })()
	defer func() { _ = c.close() }()

	in := &inbox{}
	if err := c.subscribe(ctx, channels, patterns, in); err != nil {
		if ctx.Err() != nil {
			return context.Cause(ctx)
		}
		return err
	}
	if err := emit(PubSubBatch{Messages: []PubSubMessage{}}); err != nil {
		return err
	}

	readErr := make(chan error, 1)
	go func() { readErr <- c.receive(in) }()
	batches, pings := time.NewTicker(pubSubBatchTime), time.NewTicker(pubSubPingTime)
	defer batches.Stop()
	defer pings.Stop()
	for {
		select {
		case <-ctx.Done():
			return context.Cause(ctx)
		case err := <-readErr:
			if ctx.Err() != nil {
				return context.Cause(ctx)
			}
			_ = emit(in.take())
			return err
		case <-pings.C: // finds out if either side is gone
			_ = c.netConn.SetWriteDeadline(time.Now().Add(defaultCommandTimeout))
			if err := writeCommand(c.netConn, "PING"); err != nil {
				return err
			}
			if err := emit(in.take()); err != nil {
				return err
			}
		case <-batches.C:
			if b := in.take(); len(b.Messages) > 0 {
				if err := emit(b); err != nil {
					return err
				}
			}
		}
	}
}

// subscribe returns when Redis has confirmed all names.
func (c *conn) subscribe(ctx context.Context, channels, patterns []string, in *inbox) error {
	c.setDeadline(ctx)
	if len(channels) > 0 {
		if err := writeCommand(c.netConn, append([]string{"SUBSCRIBE"}, channels...)...); err != nil {
			return err
		}
	}
	if len(patterns) > 0 {
		if err := writeCommand(c.netConn, append([]string{"PSUBSCRIBE"}, patterns...)...); err != nil {
			return err
		}
	}
	for left := len(channels) + len(patterns); left > 0; {
		v, err := readReply(c.r)
		if err != nil {
			return err
		}
		if v.Kind == RESPError {
			return &RedisCommandError{Message: v.Str}
		}
		if !in.add(v) {
			left--
		}
	}
	return nil
}

// receive reads messages until the connection ends or they are too many.
func (c *conn) receive(in *inbox) error {
	begin := time.Now()
	for {
		_ = c.netConn.SetReadDeadline(time.Now().Add(2*pubSubPingTime + defaultCommandTimeout))
		v, err := readReply(c.r)
		if err != nil {
			return err
		}
		in.add(v)
		if d := time.Since(begin); d >= pubSubRateTime {
			if err := in.checkRate(d); err != nil {
				return err
			}
			begin = time.Now()
		}
	}
}

// inbox holds the messages that were not passed on yet.
type inbox struct {
	mu            sync.Mutex
	pending       PubSubBatch
	pendingBytes  int
	count, volume int // since the last checkRate
}

// add takes a message, and returns false if the reply is none.
func (in *inbox) add(v RESPValue) bool {
	var msg PubSubMessage
	switch a := v.Array; {
	case len(a) == 3 && a[0].Str == "message":
		msg = PubSubMessage{Channel: a[1].Str, Message: a[2].Str}
	case len(a) == 4 && a[0].Str == "pmessage":
		msg = PubSubMessage{Pattern: a[1].Str, Channel: a[2].Str, Message: a[3].Str}
	default:
		return false
	}
	msg.Time, msg.Size = time.Now().UnixMilli(), len(msg.Message)

	in.mu.Lock()
	defer in.mu.Unlock()
	in.count++
	in.volume += msg.Size
	if len(in.pending.Messages) >= maxPendingMessages || in.pendingBytes >= maxPendingBytes {
		in.pending.Dropped++
		return true
	}
	if msg.Size > maxMessageBytes {
		msg.Message, msg.Truncated = strings.Clone(wholeRunes(msg.Message[:maxMessageBytes])), true
	}
	if !utf8.ValidString(msg.Message) {
		msg.Message, msg.Binary = hex.EncodeToString([]byte(msg.Message)), true
	}
	in.pendingBytes += len(msg.Message)
	in.pending.Messages = append(in.pending.Messages, msg)
	return true
}

func (in *inbox) take() PubSubBatch {
	in.mu.Lock()
	defer in.mu.Unlock()
	b := in.pending
	in.pending, in.pendingBytes = PubSubBatch{}, 0
	if b.Messages == nil {
		b.Messages = []PubSubMessage{}
	}
	return b
}

func (in *inbox) checkRate(d time.Duration) error {
	in.mu.Lock()
	defer in.mu.Unlock()
	perSecond, bytes := float64(in.count)/d.Seconds(), float64(in.volume)/d.Seconds()
	in.count, in.volume = 0, 0
	if perSecond <= maxPubSubRate && bytes <= maxPubSubByteRate {
		return nil
	}
	return &RedisCommandError{Message: fmt.Sprintf("the subscription was ended to protect Redis: %.0f messages and %.1f MB a second arrived. Listen to fewer channels", perSecond, bytes/(1<<20))}
}

func names(list []string) []string {
	seen := make(map[string]bool, len(list))
	out := make([]string, 0, len(list))
	for _, n := range list {
		if n != "" && !seen[n] {
			seen[n] = true
			out = append(out, n)
		}
	}
	return out
}

// Publish sends a message and returns how many subscribers got it.
func (m *Manager) Publish(ctx context.Context, channel, message string) (int64, error) {
	if channel == "" {
		return 0, &BadRequestError{Message: "channel is required"}
	}
	m.mu.Lock()
	defer m.unlock()
	v, err := m.doLocked(ctx, false, "PUBLISH", channel, message)
	return v.Int, err
}

// PubSubChannels lists the channels that somebody listens to.
func (m *Manager) PubSubChannels(ctx context.Context) (PubSubChannelsResponse, error) {
	m.mu.Lock()
	defer m.unlock()
	v, err := m.doLocked(ctx, true, "PUBSUB", "CHANNELS")
	if err != nil {
		return PubSubChannelsResponse{}, err
	}
	all := make([]string, len(v.Array))
	for i, c := range v.Array {
		all[i] = c.Str
	}
	sort.Strings(all)
	out := PubSubChannelsResponse{Total: len(all), Channels: []PubSubChannel{}}
	res, err := m.pipelineLocked(ctx, [][]string{
		append([]string{"PUBSUB", "NUMSUB"}, all[:min(len(all), maxListedChannels)]...),
		{"PUBSUB", "NUMPAT"},
	})
	if err != nil {
		return PubSubChannelsResponse{}, err
	}
	for i := 0; i+1 < len(res[0].Array); i += 2 {
		out.Channels = append(out.Channels, PubSubChannel{Name: res[0].Array[i].Str, Subscribers: res[0].Array[i+1].Int})
	}
	out.Patterns = res[1].Int
	return out, nil
}
