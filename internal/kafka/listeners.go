package kafka

import (
	"context"
	"fmt"
	"slices"
	"strings"

	"github.com/twmb/franz-go/pkg/kadm"
)

// listener is a group as one topic sees it: who reads its partitions, and how
// far each has come.
type listener struct {
	Group, State string
	Members      []member
	Rows         []lagRow
}
type listeners struct {
	Groups []listener
	// Unread names the groups that could not be asked. Any of them may read the topic too.
	Unread []string
}

// topicListeners finds the groups that read a topic: those with a member
// assigned to it, and those that committed an offset there.
func topicListeners(ctx context.Context, a *kadm.Client, t string) (listeners, error) {
	out := listeners{Groups: []listener{}, Unread: []string{}}
	if t == "" {
		return out, fmt.Errorf("select a topic")
	}
	listed, err := a.ListGroups(ctx)
	if err != nil && len(listed) == 0 {
		return out, err
	}
	if err != nil {
		out.Unread = append(out.Unread, err.Error())
	}
	names := listed.Groups()
	if len(names) == 0 {
		return out, nil
	}
	views := describeGroups(ctx, a, names)
	commits := a.FetchManyOffsets(ctx, names...)
	starts, startsErr := a.ListStartOffsets(ctx, t)
	ends, endsErr := a.ListEndOffsets(ctx, t)
	for _, name := range names {
		view, described := views[name]
		offsets, answered := commits[name]
		if !described || !answered || offsets.Err != nil {
			out.Unread = append(out.Unread, name)
			if !described {
				continue
			}
		}
		own := kadm.TopicsSet{}
		for p := range view.assigned[t] {
			own.Add(t, p)
		}
		fetched := kadm.OffsetResponses{}
		if at := offsets.Fetched[t]; len(at) > 0 {
			fetched[t] = at
		}
		fetched = withAssigned(fetched, own)
		if len(fetched[t]) == 0 {
			continue
		}
		row := listener{Group: name, State: view.State, Members: []member{}, Rows: []lagRow{}}
		for _, m := range view.Members {
			if slices.ContainsFunc(m.Assignment, func(x kadm.TopicPartitions) bool { return x.Topic == t }) {
				row.Members = append(row.Members, m)
			}
		}
		for _, c := range fetched.Sorted() {
			if c.Err != nil {
				row.Rows = append(row.Rows, lagRow{Topic: t, Partition: c.Partition, Problem: "unavailable: " + c.Err.Error()})
				continue
			}
			row.Rows = append(row.Rows, lagOf(t, c.Partition, c.At, starts, startsErr, ends, endsErr))
		}
		out.Groups = append(out.Groups, row)
	}
	// Those that listen now come before those that once did.
	slices.SortStableFunc(out.Groups, func(x, y listener) int {
		if (len(x.Members) > 0) != (len(y.Members) > 0) {
			if len(x.Members) > 0 {
				return -1
			}
			return 1
		}
		return strings.Compare(x.Group, y.Group)
	})
	return out, nil
}
