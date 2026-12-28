package kafka

import (
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/twmb/franz-go/pkg/kadm"
	"github.com/twmb/franz-go/pkg/kgo"
	"github.com/twmb/franz-go/pkg/kmsg"
)

func at(p int32, offset int64, second int) *kgo.Record {
	return &kgo.Record{Partition: p, Offset: offset, Timestamp: time.Unix(int64(second), 0), Value: []byte("v")}
}

func told(records []*kgo.Record) string {
	out := []string{}
	for _, r := range records {
		out = append(out, fmt.Sprintf("%d:%d", r.Partition, r.Offset))
	}
	return strings.Join(out, " ")
}

func TestMergeTakesTheNearestInTimeAndSkipsNothing(t *testing.T) {
	lanes := map[int32]*lane{
		// Within a partition the offsets decide, even where a producer's clock went back.
		0: {start: 0, end: 10, at: 10, edge: 7, records: []*kgo.Record{at(0, 9, 50), at(0, 8, 90), at(0, 7, 40)}},
		1: {start: 5, end: 7, at: 7, edge: 5, records: []*kgo.Record{at(1, 6, 60), at(1, 5, 45)}},
		2: {start: 3, end: 3, at: 3, edge: 3},
	}
	got, err := merge(lanes, true)
	if err != nil || told(got) != "1:6 0:9 0:8 1:5 0:7" {
		t.Fatal(told(got), err)
	}
	// Partition 0 has older records that were not read, and 1 has none.
	if lanes[0].passed(true) != 7 || lanes[1].passed(true) != 5 || lanes[2].passed(true) != 3 {
		t.Error(lanes[0].passed(true), lanes[1].passed(true), lanes[2].passed(true))
	}
}

func TestMergeStopsWhereThePartitionIsNotKnownFurther(t *testing.T) {
	lanes := map[int32]*lane{
		0: {start: 0, end: 10, at: 10, edge: 9, records: []*kgo.Record{at(0, 9, 50)}},
		1: {start: 0, end: 9, at: 9, edge: 7, records: []*kgo.Record{at(1, 8, 20), at(1, 7, 10)}},
	}
	got, _ := merge(lanes, true)
	// Record 0:8 may be newer than 1:8, so 1:8 waits for the next page.
	if told(got) != "0:9" || lanes[1].passed(true) != 9 {
		t.Error(told(got), lanes[1].passed(true))
	}
}

func TestMergeForward(t *testing.T) {
	lanes := map[int32]*lane{
		0: {end: 4, at: 2, edge: 4, records: []*kgo.Record{at(0, 2, 30), at(0, 3, 50)}},
		1: {end: 90, at: 0, edge: 60},
	}
	for i := range 60 {
		lanes[1].records = append(lanes[1].records, at(1, int64(i), 31+i))
	}
	got, _ := merge(lanes, false)
	if len(got) != pageRecords || got[0].Partition != 0 || lanes[0].passed(false) != 4 || lanes[1].passed(false) != 48 {
		t.Error(len(got), lanes[0].passed(false), lanes[1].passed(false))
	}
}

func TestMergeKeepsToTheSizeOfAPage(t *testing.T) {
	big := at(0, 1, 1)
	big.Value = make([]byte, pageBytes+1)
	if _, err := merge(map[int32]*lane{0: {end: 2, edge: 2, at: 1, records: []*kgo.Record{big}}}, false); err == nil || !strings.Contains(err.Error(), "record 1 of partition 0 exceeds") {
		t.Error(err)
	}
	got, err := merge(map[int32]*lane{0: {end: 2, edge: 2, records: []*kgo.Record{at(0, 0, 0), big}}}, false)
	if err != nil || told(got) != "0:0" {
		t.Error(told(got), err)
	}
}

func TestPlaceAt(t *testing.T) {
	for _, c := range []struct {
		raw   string
		back  bool
		want  int64
		asked bool
		fails bool
	}{
		{"last", true, 100, true, false}, {"last", false, 50, true, false}, {"first", false, 10, true, false},
		{"20", true, 21, true, false}, {"100", true, 100, true, false}, {"20", false, 20, true, false},
		{"1:7,3:20", true, 20, true, false}, {"3:20", false, 20, true, false}, {"1:7", true, 0, false, false},
		// What retention removed cannot be read on from, but reading back simply ends there.
		{"3:5", false, 0, true, true}, {"3:5", true, 10, true, false}, {"3:101", true, 100, true, false}, {"3:x", true, 0, true, true}, {"", true, 0, true, true}, {"9", true, 0, true, true},
	} {
		got, asked, err := placeAt(c.raw, 3, 10, 100, c.back)
		if asked != c.asked || (err != nil) != c.fails || err == nil && got != c.want {
			t.Errorf("%+v: %d %v %v", c, got, asked, err)
		}
	}
}

func TestCountsLeaveOutWhatIsNotWhole(t *testing.T) {
	list := func(offsets ...int64) map[int32]kadm.ListedOffset {
		out := map[int32]kadm.ListedOffset{}
		for p, o := range offsets {
			out[int32(p)] = kadm.ListedOffset{Partition: int32(p), Offset: o}
		}
		return out
	}
	details := func(n int) kadm.TopicDetail {
		d := kadm.TopicDetail{Partitions: kadm.PartitionDetails{}}
		for p := range n {
			d.Partitions[int32(p)] = kadm.PartitionDetail{Leader: int32(p + 1)}
		}
		return d
	}
	c := counts{Totals: map[string]string{}, Partitions: map[int32]partitionAt{}}
	c.add(kadm.TopicDetails{"a": details(2), "b": details(2)}, map[int32]bool{1: true, 2: true},
		kadm.ListedOffsets{"a": list(5, 0), "b": list(0)}, kadm.ListedOffsets{"a": list(9007199254740998, 7), "b": list(3)}, "a")
	if c.Totals["a"] != "9007199254741000" {
		t.Error(c.Totals)
	}
	if _, ok := c.Totals["b"]; ok {
		t.Error("a partition without a leader was left out of the sum in silence")
	}
	if p := c.Partitions[1]; p.Start != "0" || p.End != "7" || p.Leader != 2 {
		t.Errorf("%+v", p)
	}
}

func TestSettingsTellWhereAValueComesFrom(t *testing.T) {
	v := func(s string) *string { return &s }
	got := settingsOf([]kadm.Config{
		{Key: "segment.bytes", Value: v("1"), Source: kmsg.ConfigSourceStaticBrokerConfig},
		{Key: "retention.ms", Value: v("5"), Source: kmsg.ConfigSourceDynamicTopicConfig, Synonyms: []kadm.ConfigSynonym{
			{Value: v("5"), Source: kmsg.ConfigSourceDynamicTopicConfig}, {Value: v("7"), Source: kmsg.ConfigSourceDynamicDefaultBrokerConfig}, {Value: v("9"), Source: kmsg.ConfigSourceDefaultConfig}}},
		{Key: "secret", Value: v("x"), Sensitive: true, Source: kmsg.ConfigSourceDefaultConfig},
		{Key: "unknown", Value: v("x")},
	})
	keys := []string{}
	for _, s := range got {
		keys = append(keys, s.Key+"="+s.Source)
	}
	if !slices.Equal(keys, []string{"retention.ms=topic", "secret=default", "segment.bytes=broker", "unknown="}) {
		t.Error(keys)
	}
	if r := got[0]; r.Instead == nil || *r.Instead != "7" || r.InsteadSource != "broker" {
		t.Errorf("%+v", r)
	}
	if got[1].Value != nil {
		t.Error("a secret value was told")
	}
}
