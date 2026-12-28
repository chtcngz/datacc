package kafka

import (
	"context"
	"fmt"
	"time"

	"github.com/twmb/franz-go/pkg/kadm"
)

// partitionAt is where a partition stands and who holds it.
type partitionAt struct {
	Start, End    string
	Leader        int32
	Replicas, ISR []int32
}
type counts struct {
	// Totals holds a topic only if every partition answered: a part of the
	// sum must not pass for all of it.
	Totals map[string]string
	// Partitions holds the asked topic's, those that answered.
	Partitions map[int32]partitionAt
}

// countRecords counts by offsets alone, which reads no record. A compacted or
// transactional topic holds fewer records than that.
func countRecords(ctx context.Context, a *kadm.Client, t string) (counts, error) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	out := counts{Totals: map[string]string{}, Partitions: map[int32]partitionAt{}}
	add := func(topics ...string) error {
		meta, err := a.Metadata(ctx, topics...)
		if err != nil {
			return err
		}
		starts, err := a.ListStartOffsets(ctx, topics...)
		if len(starts) == 0 && err != nil {
			return err
		}
		ends, err := a.ListEndOffsets(ctx, topics...)
		if len(ends) == 0 && err != nil {
			return err
		}
		out.add(meta.Topics, alive(meta.Brokers), starts, ends, t)
		return nil
	}
	if err := add(); err != nil {
		return out, err
	}
	// Kafka's own topics are listed by name only.
	if t != "" && len(out.Partitions) == 0 {
		if err := add(t); err != nil {
			return out, err
		}
	}
	return out, nil
}

func (c *counts) add(known kadm.TopicDetails, up map[int32]bool, starts, ends kadm.ListedOffsets, selected string) {
	for name, partitions := range starts {
		// One without a leader is missing from the answer without an error.
		sum, whole := int64(0), len(partitions) > 0 && len(partitions) == len(known[name].Partitions)
		for p, first := range partitions {
			end, ok := ends.Lookup(name, p)
			if !ok || first.Err != nil || end.Err != nil || first.Offset < 0 || end.Offset < first.Offset {
				whole = false
				continue
			}
			sum += end.Offset - first.Offset
			if name == selected {
				held, inSync := known[name].Partitions[p], []int32{}
				for _, id := range held.ISR {
					if up[id] {
						inSync = append(inSync, id)
					}
				}
				c.Partitions[p] = partitionAt{fmt.Sprint(first.Offset), fmt.Sprint(end.Offset), held.Leader, held.Replicas, inSync}
			}
		}
		if whole {
			c.Totals[name] = fmt.Sprint(sum)
		}
	}
}
