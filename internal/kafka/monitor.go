package kafka

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/twmb/franz-go/pkg/kadm"
	"github.com/twmb/franz-go/pkg/kgo"
	"github.com/twmb/franz-go/pkg/kmsg"
)

type member struct {
	ID, Client, Host string
	Assignment       kadm.TopicsList
}
type groupView struct {
	State    string
	Members  []member
	assigned kadm.TopicsSet
}

func (g *groupView) add(id, client, host string, assigned kadm.TopicsSet) {
	g.Members = append(g.Members, member{id, client, host, assigned.Sorted()})
	g.assigned.Merge(assigned)
}

func (g *groupView) classic(d kadm.DescribedGroup) {
	g.State = d.State
	for _, m := range d.Members {
		set := kadm.TopicsSet{}
		if assign, ok := m.Assigned.AsConsumer(); ok {
			for _, t := range assign.Topics {
				set.Add(t.Topic, t.Partitions...)
			}
		}
		g.add(m.MemberID, m.ClientID, m.ClientHost, set)
	}
}

func (g *groupView) consumer(d kadm.DescribedConsumerGroup) {
	g.State = d.State
	for _, m := range d.Members {
		g.add(m.MemberID, m.ClientID, m.ClientHost, m.Assignment)
	}
}

// describeGroups describes many groups in one go, as describeGroup does one.
// A group that did not answer is left out.
func describeGroups(ctx context.Context, a *kadm.Client, names []string) map[string]*groupView {
	views, rest := map[string]*groupView{}, []string{}
	gs, _ := a.DescribeGroups(ctx, names...)
	for _, name := range names {
		if g, ok := gs[name]; ok && g.Err == nil && g.State != "Dead" {
			views[name] = &groupView{Members: []member{}, assigned: kadm.TopicsSet{}}
			views[name].classic(g)
		} else {
			rest = append(rest, name)
		}
	}
	if len(rest) == 0 {
		return views
	}
	cs, _ := a.DescribeConsumerGroups(ctx, rest...)
	for _, name := range rest {
		if c, ok := cs[name]; ok && c.Err == nil {
			views[name] = &groupView{Members: []member{}, assigned: kadm.TopicsSet{}}
			views[name].consumer(c)
		}
	}
	return views
}

func describeGroup(ctx context.Context, a *kadm.Client, group string) (groupView, error) {
	view := groupView{Members: []member{}, assigned: kadm.TopicsSet{}}
	if group == "" {
		return view, errors.New("group required")
	}
	gs, err := a.DescribeGroups(ctx, group)
	g, ok := gs[group]
	switch {
	case err == nil && !ok:
		err = errors.New("missing group")
	case err == nil:
		err = g.Err
	}
	if err == nil && g.State != "Dead" {
		view.classic(g)
		return view, nil
	}
	// A group of the new consumer protocol answers the old question as if it
	// were gone, which must not be read as a group without members.
	cs, newErr := a.DescribeConsumerGroups(ctx, group)
	if c, ok := cs[group]; newErr == nil && ok && c.Err == nil {
		view.consumer(c)
		return view, nil
	}
	if err == nil {
		err = errors.New("the group no longer exists or is of a kind that cannot be read")
	}
	return view, err
}

type health struct {
	ID              int32
	Address, Status string
}

func (s *session) brokers(ctx context.Context) ([]health, error) {
	// Asked for authorized operations, kadm does not answer from its cache,
	// which would miss a broker that joined or came back.
	m, err := s.admin.BrokerMetadata(kadm.WithAuthorizedOps(ctx))
	if err != nil {
		return nil, err
	}
	cl, err := kgo.NewClient(s.withSeeds(m.Brokers)...)
	if err != nil {
		return nil, err
	}
	defer cl.Close()
	if err = cl.Ping(ctx); err != nil {
		return nil, err
	}
	if _, err = kadm.NewClient(cl).BrokerMetadata(ctx); err != nil {
		return nil, err
	}
	results := []health{}
	for _, b := range m.Brokers {
		probe, cancel := context.WithTimeout(ctx, 2*time.Second)
		_, e := cl.Broker(int(b.NodeID)).Request(probe, kmsg.NewPtrApiVersionsRequest())
		cancel()
		state := "OK"
		if e != nil {
			state = e.Error()
		}
		results = append(results, health{b.NodeID, fmt.Sprintf("%s:%d", b.Host, b.Port), state})
	}
	return results, nil
}

// listed holds only the partitions that answered. Callers treat a missing
// one as unavailable, never as empty.
func listed(offsets kadm.ListedOffsets, listErr error, t string) (map[int32]string, error) {
	out := map[int32]string{}
	for p, v := range offsets[t] {
		if v.Err == nil && v.Offset >= 0 {
			out[p] = fmt.Sprint(v.Offset)
		} else if listErr == nil {
			listErr = v.Err
		}
	}
	if len(out) == 0 && listErr != nil {
		return nil, listErr
	}
	return out, nil
}

// setting is one of a topic's settings: its value, who set it, and what would
// hold without a value of the topic's own.
type setting struct {
	Key    string
	Value  *string // nil: Kafka does not tell a secret one
	Source string  // topic, broker, default, or "" if the broker does not say
	// Instead is the value under the topic's own; nil if there is none to tell.
	Instead       *string
	InsteadSource string
}

func settingSource(s kmsg.ConfigSource) string {
	switch s {
	case kmsg.ConfigSourceDynamicTopicConfig:
		return "topic"
	case kmsg.ConfigSourceDynamicBrokerConfig, kmsg.ConfigSourceDynamicDefaultBrokerConfig, kmsg.ConfigSourceStaticBrokerConfig:
		return "broker"
	case kmsg.ConfigSourceDefaultConfig:
		return "default"
	}
	return ""
}

func settingsOf(configs []kadm.Config) []setting {
	out := make([]setting, 0, len(configs))
	for _, c := range configs {
		row := setting{Key: c.Key, Value: c.Value, Source: settingSource(c.Source)}
		if c.Sensitive {
			row.Value = nil
		}
		if row.Source == "topic" && !c.Sensitive {
			for _, s := range c.Synonyms {
				if from := settingSource(s.Source); from != "topic" {
					row.Instead, row.InsteadSource = s.Value, from
					break
				}
			}
		}
		out = append(out, row)
	}
	slices.SortFunc(out, func(x, y setting) int { return strings.Compare(x.Key, y.Key) })
	return out
}

func topicStats(ctx context.Context, a *kadm.Client, t string, q url.Values) (any, error) {
	switch q.Get("view") {
	case "time", "end":
		var offsets kadm.ListedOffsets
		var err error
		if q.Get("view") == "time" {
			ms, e := strconv.ParseInt(q.Get("ms"), 10, 64)
			if e != nil || ms < 0 {
				return nil, errors.New("invalid timestamp")
			}
			offsets, err = a.ListOffsetsAfterMilli(ctx, ms, t)
		} else {
			offsets, err = a.ListEndOffsets(ctx, t)
		}
		return listed(offsets, err, t)
	case "disk":
		var set kadm.TopicsSet
		meta, e := a.Metadata(kadm.WithAuthorizedOps(ctx), t)
		if e != nil {
			return nil, e
		}
		for p := range meta.Topics[t].Partitions {
			set.Add(t, p)
		}
		if len(set) == 0 {
			return nil, errors.New("missing topic partitions")
		}
		// A broker that is down must not hide what the others hold. The screen names those without an answer.
		dirs, err := a.DescribeAllLogDirs(ctx, set)
		sizes := map[int32]int64{}
		for _, d := range dirs {
			if e := d.Error(); e != nil {
				err = cmp.Or(err, e)
				continue
			}
			d.EachPartition(func(p kadm.DescribedLogDirPartition) {
				if p.Topic == t {
					sizes[p.Broker] += p.Size
				}
			})
		}
		if len(sizes) == 0 {
			return nil, cmp.Or(err, errors.New("no log directory data"))
		}
		return sizes, nil
	case "config", "settings":
		rs, err := a.DescribeTopicConfigs(ctx, t)
		if err != nil {
			return nil, err
		}
		if len(rs) != 1 {
			return nil, errors.New("missing config")
		}
		if rs[0].Err != nil {
			return nil, rs[0].Err
		}
		if q.Get("view") == "settings" {
			return settingsOf(rs[0].Configs), nil
		}
		config := map[string]string{}
		for _, c := range rs[0].Configs {
			if c.Value != nil {
				config[c.Key] = *c.Value
			}
		}
		return config, nil
	case "acl":
		// Every rule that applies: its own, those of a prefix and of "*".
		rs, err := a.DescribeACLs(ctx, kadm.NewACLs().Topics(t).ResourcePatternType(kadm.ACLPatternMatch).Operations(kadm.OpAny).Allow().AllowHosts().Deny().DenyHosts())
		if err != nil {
			return nil, err
		}
		rows := []string{}
		for _, r := range rs {
			if r.Err != nil {
				return nil, r.Err
			}
			for _, acl := range r.Described {
				rows = append(rows, fmt.Sprintf("%s %s %s %s · %s %s", acl.Permission, acl.Principal, acl.Host, acl.Operation, acl.Pattern, acl.Name))
			}
		}
		return rows, nil
	}
	return nil, errors.New("unknown view")
}
