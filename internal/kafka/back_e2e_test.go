//go:build e2e

package kafka

import (
	"context"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/twmb/franz-go/pkg/kadm"
	"github.com/twmb/franz-go/pkg/kgo"
)

// Read back from the end, page by page, a topic gives the very records that
// reading forward gives, through aborted transactions and removed offsets, and
// the groups that listen to it are found.
func TestReadingBackEqualsReadingForward(t *testing.T) {
	_, address := startBroker(t)
	ctx, cancel := context.WithTimeout(t.Context(), 100*time.Second)
	defer cancel()
	opts := []kgo.Opt{kgo.SeedBrokers(address)}
	tx, err := kgo.NewClient(append(opts, kgo.TransactionalID("w"), kgo.RecordPartitioner(kgo.ManualPartitioner()))...)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Close()
	admin := kadm.NewClient(tx)
	for i := 0; i < 40 && tx.Ping(ctx) != nil; i++ {
		time.Sleep(time.Second)
	}
	if _, err := admin.CreateTopic(ctx, 3, 1, nil, "many"); err != nil {
		t.Fatal(err)
	}
	began := time.Now().Add(-time.Hour)
	want := 0
	for round := range 40 {
		if err := tx.BeginTransaction(); err != nil {
			t.Fatal(err)
		}
		for i := range 20 {
			n := round*20 + i
			// Partition 2 gets few, and a long aborted stretch lies in partition 1.
			p := int32(n % 2)
			if n%50 == 0 {
				p = 2
			}
			tx.Produce(ctx, &kgo.Record{Topic: "many", Partition: p, Timestamp: began.Add(time.Duration(n) * time.Second), Value: fmt.Append(nil, n)}, nil)
		}
		if err := tx.Flush(ctx); err != nil {
			t.Fatal(err)
		}
		commit := round < 10 || round > 30 || round%7 == 0
		if commit {
			want += 20
		}
		if err := tx.EndTransaction(ctx, kgo.TransactionEndTry(commit)); err != nil {
			t.Fatal(err)
		}
	}
	walk := func(back bool) (all []string) {
		place := "first"
		if back {
			place = "last"
		}
		for range 200 {
			p, err := readRecords(ctx, admin, opts, "many", []int32{0, 1, 2}, place, back)
			if err != nil {
				t.Fatal(err)
			}
			batch := []string{}
			for _, r := range p.Records {
				batch = append(batch, fmt.Sprintf("%d:%s=%s", r.Partition, r.Offset, r.Value))
			}
			place = ""
			more := false
			for q, s := range p.Spans {
				if back {
					place += fmt.Sprintf("%d:%s,", q, s.Prev)
					more = more || s.Prev != s.Start
				} else {
					place += fmt.Sprintf("%d:%s,", q, s.Next)
					more = more || s.Next != s.End
				}
			}
			if back {
				all = append(batch, all...)
			} else {
				all = append(all, batch...)
			}
			if !more {
				return all
			}
		}
		t.Fatal("no end")
		return nil
	}
	for range 50 {
		if p, err := readRecords(ctx, admin, opts, "many", []int32{0, 1, 2}, "last", true); err == nil && p.Pending == "0" {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	forward, back := walk(false), walk(true)
	if len(forward) != want || !slices.Equal(forward, back) {
		t.Fatalf("%d records written, %d read forward, %d back", want, len(forward), len(back))
	}
	first, err := readRecords(ctx, admin, opts, "many", []int32{0, 1, 2}, "last", true)
	if err != nil || len(first.Records) != pageRecords || string(first.Records[pageRecords-1].Value) != "799" {
		t.Fatalf("the newest page: %d %v", len(first.Records), err)
	}

	group, err := kgo.NewClient(append(opts, kgo.ClientID("app-1"), kgo.ConsumerGroup("listeners"), kgo.ConsumeTopics("many"), kgo.ConsumeResetOffset(kgo.NewOffset().AtStart()))...)
	if err != nil {
		t.Fatal(err)
	}
	defer group.Close()
	group.PollRecords(ctx, 10)
	if err := group.CommitUncommittedOffsets(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := admin.CreateTopic(ctx, 1, 1, nil, "unread"); err != nil {
		t.Fatal(err)
	}
	got, err := topicListeners(ctx, admin, "many")
	if err != nil || len(got.Unread) != 0 || len(got.Groups) != 1 {
		t.Fatalf("%+v %v", got, err)
	}
	g := got.Groups[0]
	if g.Group != "listeners" || len(g.Members) != 1 || g.Members[0].Client != "app-1" || len(g.Rows) != 3 {
		t.Errorf("%+v", g)
	}
	if none, err := topicListeners(ctx, admin, "unread"); err != nil || len(none.Groups) != 0 {
		t.Errorf("%+v %v", none, err)
	}
	c, err := countRecords(ctx, admin, "many")
	if err != nil || len(c.Partitions) != 3 || c.Totals["unread"] != "0" || c.Totals["many"] == "" {
		t.Errorf("%+v %v", c, err)
	}
}
