package kafka

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/twmb/franz-go/pkg/kadm"
	"github.com/twmb/franz-go/pkg/kgo"
)

// A connection must be opened with changes allowed. The browser must also confirm the operation and the exact resource name.
type change struct {
	Action, Cluster, Topic, ID, Group, Confirm string
	Partition, Partitions                      int32
	Replicas                                   int16
	Offset, Config, Setting                    string
	Key, Value                                 []byte
	Headers                                    []kgo.RecordHeader
	Principal, Host, Permission, Operation     string
}

func (c change) validate() error {
	if c.Cluster == "" || c.Partition < 0 {
		return errors.New("invalid cluster or partition")
	}
	target := c.Topic
	switch c.Action {
	case "delete-group":
		target = c.Group
	case "reset":
		target = c.Group + "/" + c.Topic + "/" + fmt.Sprint(c.Partition)
	case "create", "delete", "configure", "expand", "produce", "acl-add", "acl-remove":
	default:
		return errors.New("unsupported operation")
	}
	if c.Action != "delete-group" && (c.Topic == "" || strings.HasPrefix(c.Topic, "__") || c.Topic == "*" || c.Action != "create" && c.ID == "") {
		return errors.New("select a non-internal topic")
	}
	if target == "" || c.Confirm != c.Action+" "+target {
		return errors.New("confirmation does not match operation and target")
	}
	return nil
}

func (s *session) manage(w http.ResponseWriter, r *http.Request) {
	if !s.params.Manage || r.Header.Get("X-Datacc-Change") != "confirm" || r.Header.Get("Content-Type") != "application/json" {
		http.Error(w, "Read only", 403)
		return
	}
	if !s.writing.TryLock() {
		http.Error(w, "Another change is pending", 409)
		return
	}
	defer s.writing.Unlock()
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 6<<20))
	dec.DisallowUnknownFields()
	var c change
	if dec.Decode(&c) != nil || dec.Decode(new(any)) != io.EOF || c.validate() != nil {
		http.Error(w, "Invalid operation or confirmation", 400)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	result, err := s.apply(ctx, c)
	if err != nil {
		http.Error(w, err.Error(), 502)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]string{"result": result})
}

func (s *session) apply(ctx context.Context, c change) (string, error) {
	a := s.admin
	if err := c.validate(); err != nil {
		return "", err
	}
	meta, err := a.Metadata(kadm.WithAuthorizedOps(ctx))
	if err != nil {
		return "", err
	}
	if meta.Cluster != c.Cluster {
		return "", errors.New("cluster changed")
	}
	t, ok := meta.Topics[c.Topic]
	if c.Action == "create" {
		if int(c.Replicas) > len(meta.Brokers) {
			return "", fmt.Errorf("a replication factor of %d needs as many brokers, and the cluster has %d now", c.Replicas, len(meta.Brokers))
		}
		if ok || c.Partitions < 1 || c.Replicas < 1 {
			return "", errors.New("check name, partitions and replication factor")
		}
		if _, err := a.CreateTopic(ctx, c.Partitions, c.Replicas, nil, c.Topic); err != nil {
			return "", err
		}
		return visible(ctx, a, c, len(meta.Brokers)), nil
	}
	if c.Action != "delete-group" && (!ok || t.Err != nil || t.IsInternal || t.ID.String() != c.ID) {
		return "", errors.New("topic missing, internal or changed")
	}
	if c.Action == "reset" || c.Action == "delete-group" {
		if c.Group == "" {
			return "", errors.New("group required")
		}
		gs, err := a.DescribeGroups(ctx, c.Group)
		if err != nil {
			return "", err
		}
		g, ok := gs[c.Group]
		if !ok || g.Err != nil || len(g.Members) != 0 || g.State != "Empty" {
			return "", errors.New("stop consumers first; only empty groups can be changed")
		}
		if c.Action == "delete-group" {
			_, err := a.DeleteGroup(ctx, c.Group)
			return c.Action, err
		}
	}
	switch c.Action {
	case "delete":
		_, err = a.DeleteTopic(ctx, c.Topic)
	case "expand":
		if int(c.Partitions) <= len(t.Partitions) {
			return "", errors.New("new total must exceed current partition count")
		}
		res, e := a.UpdatePartitions(ctx, int(c.Partitions), c.Topic)
		if e != nil {
			return "", e
		}
		err = res.Error()
	case "configure":
		if strings.TrimSpace(c.Config) == "" {
			return "", errors.New("missing configuration key")
		}
		before, e := topicValue(ctx, a, c)
		if e != nil {
			return "", e
		}
		res, e := a.AlterTopicConfigs(ctx, []kadm.AlterConfig{{Op: kadm.SetConfig, Name: c.Config, Value: &c.Setting}}, c.Topic)
		if e != nil {
			return "", e
		}
		if len(res) != 1 {
			return "", errors.New("missing config response")
		}
		if err = res[0].Err; err == nil {
			return settled(ctx, c, len(meta.Brokers), func() bool {
				now, err := topicValue(ctx, a, c)
				// Kafka may write the value its own way, so any new one will do.
				return err == nil && now != nil && (*now == c.Setting || before == nil || *now != *before)
			}), nil
		}
	case "reset":
		n, e := strconv.ParseInt(c.Offset, 10, 64)
		if e != nil || n < 0 {
			return "", errors.New("invalid offset")
		}
		starts, startsErr := a.ListStartOffsets(ctx, c.Topic)
		ends, endsErr := a.ListEndOffsets(ctx, c.Topic)
		start, e := offset(starts, startsErr, c.Topic, c.Partition)
		if e != nil {
			return "", e
		}
		end, e := offset(ends, endsErr, c.Topic, c.Partition)
		if e != nil {
			return "", e
		}
		if n < start || n > end {
			return "", errors.New("offset outside current range")
		}
		var offsets kadm.Offsets
		offsets.AddOffset(c.Topic, c.Partition, n, -1)
		res, e := a.CommitOffsets(ctx, c.Group, offsets)
		if e != nil {
			return "", e
		}
		if _, ok := res.Lookup(c.Topic, c.Partition); !ok {
			return "", errors.New("missing commit response")
		}
		err = res.Error()
	case "produce":
		if _, ok := t.Partitions[c.Partition]; !ok {
			return "", errors.New("unknown partition")
		}
		cl, e := kgo.NewClient(append(s.withSeeds(meta.Brokers), kgo.RecordPartitioner(kgo.ManualPartitioner()), kgo.RecordDeliveryTimeout(10*time.Second))...)
		if e != nil {
			return "", e
		}
		defer cl.Close()
		record, e := cl.ProduceSync(ctx, &kgo.Record{Topic: c.Topic, Partition: c.Partition, Key: c.Key, Value: c.Value, Headers: c.Headers}).First()
		if e != nil {
			return "", e
		}
		return fmt.Sprintf("%s / %d / %d", record.Topic, record.Partition, record.Offset), nil
	case "acl-add", "acl-remove":
		err = changeACL(ctx, a, c)
	}
	if err == nil && (c.Action == "delete" || c.Action == "expand") {
		return visible(ctx, a, c, len(meta.Brokers)), nil
	}
	return c.Action, err
}

// shows tells whether a broker's answer already has the change.
func (c change) shows(t kadm.TopicDetail, listed bool) bool {
	if c.Action == "delete" {
		return !listed || t.ID.String() != c.ID
	}
	if !listed || t.Err != nil || len(t.Partitions) < int(c.Partitions) {
		return false
	}
	for _, p := range t.Partitions {
		if p.Err != nil || p.Leader < 0 {
			return false
		}
	}
	return true
}

// topicValue is the value the topic itself has for the setting, nil without one.
func topicValue(ctx context.Context, a *kadm.Client, c change) (*string, error) {
	rs, err := a.DescribeTopicConfigs(ctx, c.Topic)
	if err != nil {
		return nil, err
	}
	for _, r := range rs {
		if r.Err != nil {
			return nil, r.Err
		}
		for _, x := range r.Configs {
			if x.Key == c.Config && settingSource(x.Source) == "topic" {
				return x.Value, nil
			}
		}
	}
	return nil, nil
}

// visible waits until the brokers list the change.
func visible(ctx context.Context, a *kadm.Client, c change, brokers int) string {
	return settled(ctx, c, brokers, func() bool {
		m, err := a.Metadata(kadm.WithAuthorizedOps(ctx))
		t, ok := m.Topics[c.Topic]
		return err == nil && c.shows(t, ok)
	})
}

// settled waits until the brokers show the change. The controller answers
// before they know: a list read at once would lack the new topic and still
// have the deleted one. Any broker may answer the next question, so it takes
// several answers in a row.
func settled(ctx context.Context, c change, brokers int, shows func() bool) string {
	ctx, cancel := context.WithTimeout(ctx, 6*time.Second)
	defer cancel()
	for seen := 0; ctx.Err() == nil; {
		if !shows() {
			seen = 0
			select {
			case <-ctx.Done():
			case <-time.After(50 * time.Millisecond):
			}
			continue
		}
		if seen++; seen >= 3*max(brokers, 1) {
			return c.Action
		}
	}
	// Done, and said to be: only the brokers' lists lag behind.
	return c.Action + " · accepted, but not every broker shows it yet. Refresh before trying again."
}

func changeACL(ctx context.Context, a *kadm.Client, c change) error {
	ops := map[string]kadm.ACLOperation{"READ": kadm.OpRead, "WRITE": kadm.OpWrite, "DESCRIBE": kadm.OpDescribe}
	op, ok := ops[c.Operation]
	if !ok || !strings.HasPrefix(c.Principal, "User:") || len(c.Principal) <= 5 || strings.Contains(c.Principal, "*") || c.Host == "" {
		return errors.New("specify an exact user, operation and host")
	}
	b := kadm.NewACLs().Topics(c.Topic).ResourcePatternType(kadm.ACLPatternLiteral).Operations(op)
	switch c.Permission {
	case "ALLOW":
		b.Allow(c.Principal).AllowHosts(c.Host)
	case "DENY":
		b.Deny(c.Principal).DenyHosts(c.Host)
	default:
		return errors.New("invalid permission")
	}
	if c.Action == "acl-add" {
		rs, e := a.CreateACLs(ctx, b)
		if e != nil {
			return e
		}
		if len(rs) != 1 {
			return errors.New("missing ACL response")
		}
		return rs[0].Err
	}
	rs, e := a.DeleteACLs(ctx, b)
	if e != nil {
		return e
	}
	if len(rs) != 1 {
		return errors.New("missing ACL response")
	}
	if rs[0].Err != nil {
		return rs[0].Err
	}
	if len(rs[0].Deleted) != 1 {
		return errors.New("expected one matching ACL")
	}
	return rs[0].Deleted[0].Err
}
