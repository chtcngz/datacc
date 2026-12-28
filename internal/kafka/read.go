package kafka

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"maps"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/twmb/franz-go/pkg/kadm"
	"github.com/twmb/franz-go/pkg/kgo"
)

type partition struct {
	kadm.PartitionDetail
	Problem string
}
type topic struct {
	ID         string
	Name       string
	Problem    string
	Partitions []partition
}

// A partition without a leader or a denied topic is reported in place. It
// must not hide the rest of the cluster when a broker is down.
func listTopics(details kadm.TopicDetails, brokers kadm.BrokerDetails) []topic {
	up := alive(brokers)
	problem := func(err error) string {
		if err == nil {
			return ""
		}
		return err.Error()
	}
	topics := []topic{}
	for _, t := range details.Sorted() {
		row := topic{t.ID.String(), t.Topic, problem(t.Err), []partition{}}
		for _, p := range t.Partitions.Sorted() {
			why := problem(p.Err)
			// Redpanda goes on naming a stopped broker as the leader.
			if why == "" && p.Leader >= 0 && !up[p.Leader] {
				why = fmt.Sprintf("LEADER_NOT_AVAILABLE: broker %d, which leads this partition, is not in the cluster now", p.Leader)
			}
			row.Partitions = append(row.Partitions, partition{p, why})
		}
		topics = append(topics, row)
	}
	return topics
}

type topicName struct {
	Name       string `json:"name"`
	Partitions int    `json:"partitions"`
}

// topicNames is what a search needs of the topics: with thousands of them the whole of /cluster is megabytes.
func topicNames(details kadm.TopicDetails) []topicName {
	names := make([]topicName, 0, len(details))
	for _, t := range details.Sorted() {
		names = append(names, topicName{t.Topic, len(t.Partitions)})
	}
	return names
}

// alive holds the brokers the cluster lists: one that is down is left out.
func alive(brokers kadm.BrokerDetails) map[int32]bool {
	up := map[int32]bool{}
	for _, b := range brokers {
		up[b.NodeID] = true
	}
	return up
}

func (s *session) query(ctx context.Context, path string, q url.Values) (any, error) {
	a := s.admin
	switch path {
	case "/cluster":
		m, err := a.Metadata(kadm.WithAuthorizedOps(ctx))
		if err != nil {
			return nil, err
		}
		return map[string]any{"topics": listTopics(m.Topics, m.Brokers), "brokers": m.Brokers, "cluster": m.Cluster, "manage": s.params.Manage, "registry": s.params.Registry != ""}, nil
	case "/topics":
		list, err := a.ListTopicsWithInternal(ctx)
		if err != nil {
			return nil, err
		}
		return topicNames(list), nil
	case "/health":
		return s.brokers(ctx)
	case "/members":
		return describeGroup(ctx, a, q.Get("group"))
	case "/lag":
		return groupLag(ctx, a, q.Get("group"))
	case "/counts":
		return countRecords(ctx, a, q.Get("topic"))
	case "/listeners":
		return topicListeners(ctx, a, q.Get("topic"))
	case "/groups":
		groups, err := a.ListGroups(ctx)
		if err != nil {
			return nil, err
		}
		return groups.Sorted(), nil
	}
	t := q.Get("topic")
	if path == "/stats" {
		q.Set("partition", "0")
	}
	// "all" reads every partition as one list, in the order of time.
	all := path == "/records" && q.Get("partition") == "all"
	var p int64
	var err error
	if !all {
		p, err = strconv.ParseInt(q.Get("partition"), 10, 32)
	}
	if t == "" || err != nil || p < 0 {
		return nil, errors.New("select a topic and partition")
	}
	id := q.Get("id")
	var known kadm.BrokerDetails
	var current kadm.TopicDetail
	verify := func() error {
		// kadm otherwise uses cached topic metadata, including a deleted ID. Brokers
		// that give topics no id (Redpanda, Kafka before 2.8) all have the zero one:
		// there only the name and the offsets tell a topic made again.
		m, err := a.Metadata(kadm.WithAuthorizedOps(ctx), t)
		if err != nil {
			return err
		}
		var ok bool
		current, ok = m.Topics[t]
		if !ok || current.Err != nil || m.Cluster == "" || id == "" || current.ID.String() != id || q.Get("cluster") != m.Cluster {
			return errors.New("topic or cluster changed, refresh before reading")
		}
		known = m.Brokers
		return nil
	}
	if err := verify(); err != nil {
		return nil, err
	}
	if path == "/stats" {
		return topicStats(ctx, a, t, q)
	}
	partitions := []int32{int32(p)}
	if all {
		partitions = current.Partitions.Numbers()
	}
	result, err := readRecords(ctx, a, s.withSeeds(known), t, partitions, q.Get("offset"), q.Get("back") == "1")
	if err != nil {
		return nil, err
	}
	if err := verify(); err != nil {
		return nil, err
	}
	if q.Get("schema") == "1" {
		s.registry().decodePage(ctx, &result)
	}
	return result, nil
}

type record struct {
	Partition            int32
	Offset               string
	Time                 string
	Key, Value           []byte
	Headers              []kgo.RecordHeader
	Decoded, DecodeError string
	KeyDecoded, KeyError string
}

// span is one partition's part of a page: its records lie in [Prev, Next), and
// the partition itself in [Start, End).
type span struct {
	Start, End, Prev, Next string
}
type page struct {
	span // of the one partition, if only one was read
	// Pending counts the offsets past End that an open transaction holds back.
	Pending string
	Spans   map[int32]span
	// Unread says why a partition is missing from a page of all of them.
	Unread map[int32]string
	// Records are oldest first, whichever way they were read.
	Records []record
}

// offset is one partition's position. listErr may only concern the leader of
// another partition, so it counts only when this one has no answer.
func offset(list kadm.ListedOffsets, listErr error, t string, p int32) (int64, error) {
	v, ok := list.Lookup(t, p)
	if (!ok || v.Offset < 0 && v.Err == nil) && listErr != nil {
		return 0, listErr
	}
	if !ok {
		return 0, errors.New("partition unavailable")
	}
	if v.Err != nil {
		return 0, v.Err
	}
	if v.Offset < 0 {
		return 0, errors.New("unknown offset")
	}
	return v.Offset, nil
}

func position(raw string, start, end int64) (int64, error) {
	switch raw {
	case "first":
		return start, nil
	case "last":
		return max(start, end-50), nil
	}
	n, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || n < start || n > end {
		return 0, fmt.Errorf("offset outside [%d, %d], refresh the partition", start, end)
	}
	return n, nil
}

const (
	pageRecords = 50
	pageBytes   = 4 << 20
	// Something to show is better than a long wait for a full page.
	patience = 3 * time.Second
)

// lane is one partition while a page is read: at is where the page begins,
// edge how far the partition was read, always away from at.
type lane struct {
	start, end, at, edge, width int64
	records                     []*kgo.Record // the nearest to at first
	size                        int
	taken                       int
}

func (l *lane) more(back bool) bool {
	if back {
		return l.edge > l.start
	}
	return l.edge < l.end
}

// passed is where the next page begins: what was read but not taken is left to it.
func (l *lane) passed(back bool) int64 {
	switch {
	case l.taken == len(l.records):
		return l.edge
	case l.taken == 0:
		return l.at
	case back:
		return l.records[l.taken-1].Offset
	default:
		return l.records[l.taken-1].Offset + 1
	}
}

// placeAt reads where a page begins: "first", "last", an offset, or
// "partition:offset" for each. The last kind names the border between two
// pages; a single offset names a record, which the page must hold.
func placeAt(raw string, p int32, start, end int64, back bool) (int64, bool, error) {
	if raw == "last" && back {
		return end, true, nil
	}
	if !strings.Contains(raw, ":") {
		n, err := position(raw, start, end)
		if back {
			n = min(n+1, end)
		}
		return n, true, err
	}
	for part := range strings.SplitSeq(raw, ",") {
		name, at, _ := strings.Cut(part, ":")
		if name != fmt.Sprint(p) {
			continue
		}
		n, err := strconv.ParseInt(at, 10, 64)
		if err == nil && back {
			// Retention may have removed all that is older: then nothing is left to read.
			return min(max(n, start), end), true, nil
		}
		if err == nil {
			n, err = position(at, start, end)
		}
		return n, true, err
	}
	return 0, false, nil
}

// readRecords reads one page of a topic: from a place on, or back from it. Of
// several partitions it takes the records nearest in time, and never skips one
// within a partition, so the pages join up without a gap.
func readRecords(ctx context.Context, a *kadm.Client, opts []kgo.Opt, t string, partitions []int32, raw string, back bool) (page, error) {
	out := page{Spans: map[int32]span{}, Unread: map[int32]string{}, Records: []record{}}
	starts, startsErr := a.ListStartOffsets(ctx, t)
	ends, endsErr := a.ListCommittedOffsets(ctx, t)
	highs, highsErr := a.ListEndOffsets(ctx, t)
	lanes, pending := map[int32]*lane{}, int64(0)
	var lastErr error
	for _, p := range partitions {
		start, err := offset(starts, startsErr, t, p)
		var end, high int64
		if err == nil {
			end, err = offset(ends, endsErr, t, p)
		}
		if err == nil {
			high, err = offset(highs, highsErr, t, p)
		}
		if err == nil && (start > end || end > high) {
			err = errors.New("partition changed, refresh")
		}
		if err != nil {
			// One partition without a leader must not hide the others.
			out.Unread[p], lastErr = err.Error(), err
			continue
		}
		at, asked, err := placeAt(raw, p, start, end, back)
		if err != nil {
			return out, err
		}
		if !asked {
			continue
		}
		pending += high - end
		lanes[p] = &lane{start: start, end: end, at: at, edge: at, width: pageRecords}
	}
	if len(lanes) == 0 {
		return out, cmp.Or(lastErr, errors.New("select a topic and partition"))
	}
	if err := fill(ctx, opts, t, lanes, back); err != nil {
		return out, err
	}
	picked, err := merge(lanes, back)
	if err != nil {
		return out, err
	}
	for _, r := range picked {
		out.Records = append(out.Records, shown(r))
	}
	if back {
		slices.Reverse(out.Records)
	}
	out.Pending = fmt.Sprint(pending)
	for p, l := range lanes {
		from, to := l.at, l.passed(back)
		if back {
			from, to = to, from
		}
		out.Spans[p] = span{fmt.Sprint(l.start), fmt.Sprint(l.end), fmt.Sprint(from), fmt.Sprint(to)}
		if len(partitions) == 1 {
			out.span = out.Spans[p]
		}
	}
	return out, nil
}

// fill reads enough of every partition to choose a page from. Kafka only reads
// forward, so reading back means the offsets just before, and further back
// while compaction or transactions left too few records there.
func fill(ctx context.Context, opts []kgo.Opt, t string, lanes map[int32]*lane, back bool) error {
	share, began := max(pageBytes/len(lanes), 256<<10), time.Now()
	for {
		want, any := map[int32]*window{}, false
		for p, l := range lanes {
			any = any || len(l.records) > 0
			if len(l.records) >= pageRecords || l.size >= share || !l.more(back) {
				continue
			}
			if !back {
				want[p] = &window{from: l.edge, to: l.end}
			} else if from := l.edge - l.width; from > l.start {
				want[p] = &window{from: from, to: l.edge}
			} else {
				want[p] = &window{from: l.start, to: l.edge}
			}
		}
		if len(want) == 0 || any && time.Since(began) > patience {
			return nil
		}
		if err := readWindows(ctx, opts, t, want, share, back); err != nil {
			if any {
				return nil
			}
			return fmt.Errorf("read incomplete (offsets may be compacted or transactional): %w", err)
		}
		for p, w := range want {
			l := lanes[p]
			if back {
				if w.reached < w.to {
					// Too much to read to its end, and only its last part is wanted.
					l.width = max(1, min((w.to-w.from)/2, w.reached-w.from))
					continue
				}
				slices.Reverse(w.records)
				l.edge = w.from
				l.width = min(l.width, 1<<60) * 4
			} else {
				l.edge = w.reached
			}
			for i, r := range w.records {
				l.records = append(l.records, r)
				l.size += recordCost(r)
				if i < len(w.records)-1 && (len(l.records) >= pageRecords || l.size >= share) {
					l.edge = r.Offset
					if !back {
						l.edge++
					}
					break
				}
			}
		}
	}
}

// merge takes the records nearest in time from the partitions, each in its own order.
func merge(lanes map[int32]*lane, back bool) ([]*kgo.Record, error) {
	order := slices.Sorted(maps.Keys(lanes))
	out, size := []*kgo.Record{}, 0
	for len(out) < pageRecords {
		var from *lane
		for _, p := range order {
			l := lanes[p]
			if l.taken == len(l.records) {
				if l.taken > 0 && l.more(back) {
					// Its next record is not known, so neither is the next one of all.
					return out, nil
				}
				continue
			}
			if from == nil {
				from = l
				continue
			}
			a, b := l.records[l.taken].Timestamp, from.records[from.taken].Timestamp
			if back && a.After(b) || !back && a.Before(b) {
				from = l
			}
		}
		if from == nil {
			break
		}
		r := from.records[from.taken]
		cost := recordCost(r)
		if size+cost > pageBytes {
			if len(out) == 0 {
				return nil, fmt.Errorf("record %d of partition %d exceeds 4 MiB display limit", r.Offset, r.Partition)
			}
			break
		}
		size += cost
		from.taken++
		out = append(out, r)
	}
	return out, nil
}

// window is the offsets [from, to) of a partition; those before reached were read.
type window struct {
	from, to, reached int64
	records           []*kgo.Record
	size              int
}

// full tells when to stop before the end of the window. Reading back, that is
// only when it holds far more than a page: its last records are the wanted ones.
func (w *window) full(share int, back bool) bool {
	if back {
		return w.to-w.from > 1 && (w.size > 2*share || len(w.records) > 10*pageRecords)
	}
	return w.size >= share || len(w.records) >= pageRecords
}

func readWindows(ctx context.Context, opts []kgo.Opt, t string, windows map[int32]*window, share int, back bool) error {
	places := map[int32]kgo.Offset{}
	for p, w := range windows {
		places[p] = kgo.NoResetOffset().At(w.from)
		w.reached = w.from
	}
	// Direct assignment. No group, commits, auto-creation or reset after retention.
	c, err := kgo.NewClient(append(opts[:len(opts):len(opts)], kgo.ConsumePartitions(map[string]map[int32]kgo.Offset{t: places}),
		kgo.KeepControlRecords(), kgo.ConsumeResetOffset(kgo.NoResetOffset()), kgo.FetchIsolationLevel(kgo.ReadCommitted()), kgo.FetchMaxBytes(2<<20), kgo.FetchMaxPartitionBytes(2<<20), kgo.MaxConcurrentFetches(1), kgo.BrokerMaxReadBytes(16<<20))...)
	if err != nil {
		return err
	}
	defer c.Close()
	open, found, began := len(windows), false, time.Now()
	for open > 0 {
		wait, cancel := ctx, func() {}
		if found {
			wait, cancel = context.WithDeadline(ctx, began.Add(patience))
		}
		fetch := c.PollRecords(wait, 10*pageRecords)
		late := wait.Err() != nil && ctx.Err() == nil
		cancel()
		if err := fetch.Err(); err != nil && !late {
			return err
		}
		fetch.EachPartition(func(part kgo.FetchTopicPartition) {
			w := windows[part.Partition]
			if w == nil || w.reached >= w.to || w.full(share, back) {
				return
			}
			for _, r := range part.Records {
				if r.Offset < w.to && !r.Attrs.IsControl() {
					w.records = append(w.records, r)
					w.size += recordCost(r)
					found = true
				}
				w.reached = min(r.Offset+1, w.to)
				if w.reached >= w.to || w.full(share, back) {
					open--
					c.PauseFetchPartitions(map[string][]int32{t: {part.Partition}})
					return
				}
			}
		})
		if late {
			return nil
		}
	}
	return nil
}

func recordCost(r *kgo.Record) int {
	cost := len(r.Key) + len(r.Value)
	for _, h := range r.Headers {
		cost += len(h.Key) + len(h.Value) + 32
	}
	return cost
}

func shown(r *kgo.Record) record {
	// -1 is Kafka's "no timestamp", not a moment in 1969.
	at := ""
	if r.Timestamp.UnixMilli() != -1 {
		at = r.Timestamp.UTC().Format(time.RFC3339Nano)
	}
	return record{Partition: r.Partition, Offset: fmt.Sprint(r.Offset), Time: at, Key: r.Key, Value: r.Value, Headers: r.Headers}
}
