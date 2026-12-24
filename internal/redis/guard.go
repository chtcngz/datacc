package redis

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"unicode/utf8"
)

// guardAttempts is how often a change is tried while others keep writing to the same key.
const guardAttempts = 5

// guardedLocked runs the commands of a request in one transaction, and only if the key is still as
// req.Expected says. WATCH makes Redis drop the transaction if the key changes after the check.
func (m *Manager) guardedLocked(ctx context.Context, req MutateKeyRequest, cmds [][]string) (results []RESPValue, err error) {
	err = m.tryLocked(ctx, false, func(c *conn) error {
		for range guardAttempts {
			if _, err := c.do(ctx, "WATCH", req.Key); err != nil {
				return err
			}
			var keep [][]string
			err := checkExpected(ctx, c, req)
			if err == nil {
				keep, err = keepFieldTTLs(ctx, c, req)
			}
			if err != nil {
				if !isTransportError(err) {
					if _, unwatchErr := c.do(ctx, "UNWATCH"); isTransportError(unwatchErr) {
						return unwatchErr
					}
				}
				return err
			}
			done, err := c.transaction(ctx, slices.Concat(cmds, keep))
			if err != nil {
				return err
			}
			if done != nil {
				results = done
				return nil
			}
			// Somebody wrote to the key, though maybe to another part of it.
		}
		return &ConflictError{Reason: ConflictBusy, Message: fmt.Sprintf("%q is being changed all the time, so nothing was saved. Try again.", req.Key)}
	})
	return results, err
}

// transaction runs the commands in MULTI/EXEC. The result is nil if a watched key has changed.
func (c *conn) transaction(ctx context.Context, cmds [][]string) ([]RESPValue, error) {
	all := append([][]string{{"MULTI"}}, cmds...)
	replies, err := c.pipeline(ctx, append(all, []string{"EXEC"}))
	if err != nil {
		return nil, err
	}
	exec := replies[len(replies)-1]
	for _, r := range replies[:len(replies)-1] {
		if r.Kind == RESPError { // says more than the EXECABORT that follows it
			return nil, &RedisCommandError{Message: r.Str}
		}
	}
	switch exec.Kind {
	case RESPNull:
		return nil, nil
	case RESPError:
		return nil, &RedisCommandError{Message: exec.Str}
	}
	for _, r := range exec.Array {
		if r.Kind == RESPError {
			return nil, &RedisCommandError{Message: r.Str}
		}
	}
	return exec.Array, nil
}

func checkExpected(ctx context.Context, c *conn, req MutateKeyRequest) error {
	want := req.Expected
	v, err := c.do(ctx, "TYPE", req.Key)
	if err != nil {
		return err
	}
	switch keyType := v.Str; {
	case want.Type == "none" && keyType != "none":
		return &ConflictError{Reason: ConflictKeyExists, Message: fmt.Sprintf("%q exists already (%s). Nothing was saved.", req.Key, keyType)}
	case want.Type == "none":
		return nil
	case keyType == "none":
		return &ConflictError{Reason: ConflictKeyGone, Message: fmt.Sprintf("%q no longer exists: it was deleted or has expired. Nothing was saved.", req.Key)}
	case want.Type != "" && keyType != want.Type:
		return &ConflictError{Reason: ConflictType, Message: fmt.Sprintf("%q is a %s now, no longer a %s. Nothing was saved.", req.Key, keyType, want.Type)}
	}

	read, what := currentCommand(req)
	if read == nil {
		return nil
	}
	if req.Op == "set" && want.Value != nil {
		// Somebody may have put a very large value there: read it only if it can be the same.
		size, err := c.do(ctx, "STRLEN", req.Key)
		if err != nil {
			return err
		}
		if size.Int > maxStringBytes {
			return changedError(req, what, nil)
		}
	}
	cur, err := c.do(ctx, read...)
	if err != nil {
		var cmdErr *RedisCommandError
		if req.Op == "xdel" && errors.As(err, &cmdErr) {
			return &BadRequestError{Message: cmdErr.Message}
		}
		return err
	}
	exists := cur.Kind != RESPNull
	switch req.Op {
	case "srem":
		exists = cur.Int == 1
	case "xdel":
		exists = len(cur.Array) > 0
	}

	if want.Absent {
		if exists {
			return &ConflictError{Reason: ConflictElementExists, Current: showable(cur.Str), Message: fmt.Sprintf("%s exists already. Nothing was saved.", what)}
		}
		return nil
	}
	if !exists {
		return &ConflictError{Reason: ConflictElementGone, Message: fmt.Sprintf("%s no longer exists. Nothing was changed.", what)}
	}
	if want.Value != nil && asJSON(cur.Str) != *want.Value {
		return changedError(req, what, showable(cur.Str))
	}
	return nil
}

func changedError(req MutateKeyRequest, what string, current *string) error {
	return &ConflictError{
		Reason:  ConflictChanged,
		Current: current,
		Message: fmt.Sprintf("%s was changed by someone else after you opened %q. Nothing was saved.", what, req.Key),
	}
}

// currentCommand returns the command that reads what a request replaces or deletes, and what to call it.
// It is nil for a change that replaces nothing.
func currentCommand(req MutateKeyRequest) (cmd []string, what string) {
	switch req.Op {
	case "set":
		if req.Expected.Value == nil {
			return nil, ""
		}
		return []string{"GET", req.Key}, "The value"
	case "hset", "hdel":
		return []string{"HGET", req.Key, req.Field}, fmt.Sprintf("Field %q", req.Field)
	case "lset", "lrem_index":
		index := strconv.FormatInt(req.Index, 10)
		return []string{"LINDEX", req.Key, index}, "Element " + index
	case "zadd", "zrem":
		return []string{"ZSCORE", req.Key, req.Value}, fmt.Sprintf("Member %q", req.Value)
	case "srem":
		return []string{"SISMEMBER", req.Key, req.Value}, fmt.Sprintf("Member %q", req.Value)
	case "xdel":
		return []string{"XRANGE", req.Key, req.Field, req.Field}, "Entry " + req.Field
	}
	return nil, ""
}

// asJSON is the string as the caller got it: JSON has a replacement character for each invalid byte.
func asJSON(s string) string {
	if utf8.ValidString(s) {
		return s
	}
	return string([]rune(s))
}

func showable(s string) *string {
	if len(s) > maxStringBytes || !utf8.ValidString(s) {
		return nil
	}
	return &s
}
