package redis

import (
	"errors"
	"fmt"
	"testing"
)

func TestSlowLog(t *testing.T) {
	m, ctx, other := guardRedis(t)
	before, err := m.SlowLog(ctx, 0)
	if err != nil || before.SlowerThanUs == nil || before.MaxLen == nil {
		t.Fatalf("%+v %v", before, err)
	}
	t.Cleanup(func() { _ = m.SetSlowLogThreshold(ctx, *before.SlowerThanUs) })

	if err := m.SetSlowLogThreshold(ctx, 0); err != nil { // log everything
		t.Fatal(err)
	}
	if err := m.ResetSlowLog(ctx); err != nil {
		t.Fatal(err)
	}
	other("CLIENT", "SETNAME", "worker")
	other("SET", "a key", "v")
	if err := m.SetSlowLogThreshold(ctx, -1); err != nil {
		t.Fatal(err)
	}
	log, err := m.SlowLog(ctx, 0)
	if err != nil || *log.SlowerThanUs != -1 {
		t.Fatalf("%+v %v", log, err)
	}
	found := false
	for i, e := range log.Entries {
		if i > 0 && e.ID >= log.Entries[i-1].ID {
			t.Error("the newest entry is not first")
		}
		if fmt.Sprint(e.Args) == "[SET a key v]" {
			found = e.ClientName == "worker" && e.Client != "" && e.Time > 0 && e.DurationUs >= 0
		}
	}
	if !found || log.Total != int64(len(log.Entries)) {
		t.Errorf("total %d, entries %+v", log.Total, log.Entries)
	}
	if one, err := m.SlowLog(ctx, 1); err != nil || len(one.Entries) != 1 || one.Total != log.Total {
		t.Errorf("one: %+v %v", one, err)
	}

	if err := m.ResetSlowLog(ctx); err != nil {
		t.Fatal(err)
	}
	if log, err := m.SlowLog(ctx, 0); err != nil || log.Total != 0 || log.Entries == nil {
		t.Errorf("after reset: %+v %v", log, err)
	}
	var bad *BadRequestError
	if err := m.SetSlowLogThreshold(ctx, -2); !errors.As(err, &bad) {
		t.Errorf("got %v", err)
	}
}

// Hosted servers often refuse CONFIG, and that must not hide the log.
func TestSlowLogWithoutSettings(t *testing.T) {
	m, ctx, other := guardRedis(t)
	other("ACL", "SETUSER", "limited", "on", ">pw", "~*", "+@all", "-config")
	t.Cleanup(func() { other("ACL", "DELUSER", "limited") })
	p := m.SessionInfo()
	limited := NewManager(ctx, ConnectParams{Host: p.Host, Port: p.Port, Username: "limited", Password: "pw"})
	defer limited.Close()
	log, err := limited.SlowLog(ctx, 0)
	if err != nil || log.SlowerThanUs != nil || log.MaxLen != nil {
		t.Fatalf("%+v %v", log, err)
	}
}
