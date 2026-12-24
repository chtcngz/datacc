package redis

import (
	"context"
	"errors"
	"slices"
	"strconv"
	"strings"
)

// writtenHashFields returns the hash fields that a request sets.
func writtenHashFields(req MutateKeyRequest) []string {
	switch {
	case req.Op == "hset":
		return []string{req.Field}
	case req.Op == "set" && strings.EqualFold(strings.TrimSpace(req.Type), "hash"):
		fields := make([]string, len(req.HashEntries))
		for i, e := range req.HashEntries {
			fields[i] = e.Field
		}
		return fields
	}
	return nil
}

// keepFieldTTLs returns the commands that give hash fields their present TTL again after an HSET, which
// removes it. The times are absolute, so a field that expires in the meantime does not come back.
func keepFieldTTLs(ctx context.Context, c *conn, req MutateKeyRequest) ([][]string, error) {
	fields := writtenHashFields(req)
	if len(fields) == 0 {
		return nil, nil
	}
	times, err := c.do(ctx, append([]string{"HPEXPIRETIME", req.Key, "FIELDS", strconv.Itoa(len(fields))}, fields...)...)
	var cmdErr *RedisCommandError
	if errors.As(err, &cmdErr) && !strings.HasPrefix(cmdErr.Message, "NOPERM") {
		return nil, nil // before Redis 7.4 fields have no TTL; if the key is no hash, HSET says so
	}
	if err != nil {
		return nil, err
	}
	var cmds [][]string
	for i, at := range times.Array {
		if i < len(fields) && at.Int > 0 { // -1: no TTL, -2: no such field
			cmds = append(cmds, []string{"HPEXPIREAT", req.Key, strconv.FormatInt(at.Int, 10), "FIELDS", "1", fields[i]})
		}
	}
	return cmds, nil
}

// hashWriteLocked runs the commands of a request that sets hash fields, without checking what was there.
func (m *Manager) hashWriteLocked(ctx context.Context, req MutateKeyRequest, cmds [][]string) (results []RESPValue, err error) {
	err = m.tryLocked(ctx, false, func(c *conn) error {
		keep, err := keepFieldTTLs(ctx, c, req)
		if err != nil {
			return err
		}
		if len(keep) > 0 {
			results, err = c.transaction(ctx, slices.Concat(cmds, keep))
			return err
		}
		for _, cmd := range cmds {
			res, err := c.do(ctx, cmd...)
			if err != nil {
				return err
			}
			results = append(results, res)
		}
		return nil
	})
	return results, err
}
