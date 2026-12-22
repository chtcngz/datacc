package redis

import (
	"context"
	"sync"
	"time"
	"unicode/utf8"
)

// Scope says for whom a request is: windows share the server, but not their logical database or the
// connection of their console.
type Scope struct {
	DB     *int // nil: the database of the connect request
	Window string
}

type scopeKey struct{}

// WithScope adds the scope to the context of a request.
func WithScope(ctx context.Context, s Scope) context.Context {
	return context.WithValue(ctx, scopeKey{}, s)
}

const (
	maxConsoles     = 8
	consoleIdleTime = 5 * time.Minute
)

// consoles holds a connection for the console of each window, so that a command that waits (BLPOP), or
// a transaction (MULTI), is nobody else's concern.
type consoles struct {
	mu       sync.Mutex
	byWindow map[string]*console
}

type console struct {
	*Manager     // only its connection is used
	users    int // requests that have it or wait for it
	used     time.Time
	idle     *time.Timer
}

// consoleOf returns the console of the request's window, locked, and the function that lets go of it.
func (m *Manager) consoleOf(ctx context.Context) (*Manager, func()) {
	scope, _ := ctx.Value(scopeKey{}).(Scope)
	m.mu.Lock()
	params := m.params
	m.unlock()

	cs := &m.consoles
	cs.mu.Lock()
	c := cs.byWindow[scope.Window]
	if c == nil {
		cs.makeRoom()
		c = &console{Manager: &Manager{params: params}}
		c.publish()
		if cs.byWindow == nil {
			cs.byWindow = make(map[string]*console)
		}
		cs.byWindow[scope.Window] = c
	} else {
		c.idle.Stop()
	}
	c.used = time.Now()
	c.users++
	c.idle = time.AfterFunc(consoleIdleTime, func() { cs.close(scope.Window, c) })
	cs.mu.Unlock()

	c.Manager.mu.Lock()
	return c.Manager, func() {
		c.unlock()
		cs.mu.Lock()
		defer cs.mu.Unlock()
		c.users--
		if len(cs.byWindow) > maxConsoles {
			cs.makeRoom()
		}
	}
}

// makeRoom closes the console that was not used for longest if there are too many. One that runs a
// command stays, so for a moment there can be more of them. The caller holds mu.
func (cs *consoles) makeRoom() {
	if len(cs.byWindow) < maxConsoles {
		return
	}
	var window string
	var oldest *console
	for w, c := range cs.byWindow {
		if c.users == 0 && (oldest == nil || c.used.Before(oldest.used)) {
			window, oldest = w, c
		}
	}
	if oldest == nil {
		return
	}
	delete(cs.byWindow, window)
	oldest.idle.Stop()
	go oldest.Close()
}

func (cs *consoles) close(window string, c *console) {
	cs.mu.Lock()
	if cs.byWindow[window] == c {
		delete(cs.byWindow, window)
	}
	cs.mu.Unlock()
	c.Close()
}

func (cs *consoles) closeAll() {
	cs.mu.Lock()
	all := cs.byWindow
	cs.byWindow = nil
	cs.mu.Unlock()
	for _, c := range all {
		c.idle.Stop()
		go c.Close()
	}
}

// wholeRunes drops a character that is cut at the end.
func wholeRunes(s string) string {
	for i := 1; i < utf8.UTFMax && i <= len(s); i++ {
		if start := len(s) - i; utf8.RuneStart(s[start]) {
			if !utf8.FullRuneInString(s[start:]) {
				return s[:start]
			}
			break
		}
	}
	return s
}
