package kafka

import (
	"encoding/binary"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/twmb/franz-go/pkg/kadm"
	"github.com/twmb/franz-go/pkg/kerr"
	"github.com/twmb/franz-go/pkg/kgo"
)

// A stopped broker leaves partitions without a leader. The rest of the
// cluster must stay readable, with the broken parts named.
func TestUnavailablePartitionKeepsTheTopicList(t *testing.T) {
	got := listTopics(kadm.TopicDetails{
		"broken": {Topic: "broken", Partitions: kadm.PartitionDetails{
			0: {Topic: "broken", Partition: 0, Leader: 1},
			1: {Topic: "broken", Partition: 1, Leader: -1, Err: kerr.LeaderNotAvailable},
		}},
		"denied": {Topic: "denied", Err: kerr.TopicAuthorizationFailed},
		"ok":     {Topic: "ok", Partitions: kadm.PartitionDetails{0: {Topic: "ok", Leader: 1}}},
	}, kadm.BrokerDetails{{NodeID: 1}})
	if len(got) != 3 || got[0].Partitions[0].Problem != "" || got[0].Partitions[1].Problem == "" || got[1].Problem == "" || got[2].Problem != "" {
		t.Fatalf("%+v", got)
	}
	b, err := json.Marshal(got)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{`"Leader":-1`, `"Partition":1`, `"Problem":"LEADER_NOT_AVAILABLE`} {
		if !strings.Contains(string(b), want) {
			t.Errorf("missing %s in %s", want, b)
		}
	}
}

// Redpanda names a stopped broker as the leader, and in sync, without an error.
func TestAStoppedBrokerLeadsNothing(t *testing.T) {
	details := kadm.TopicDetails{"t": {Topic: "t", Partitions: kadm.PartitionDetails{
		0: {Topic: "t", Partition: 0, Leader: 1, Replicas: []int32{1}, ISR: []int32{1}},
		1: {Topic: "t", Partition: 1, Leader: 2, Replicas: []int32{1, 2}, ISR: []int32{1, 2}},
	}}}
	brokers := kadm.BrokerDetails{{NodeID: 2}, {NodeID: 3}}
	got := listTopics(details, brokers)[0].Partitions
	if !strings.HasPrefix(got[0].Problem, "LEADER_NOT_AVAILABLE: broker 1") || got[1].Problem != "" {
		t.Fatalf("%+v", got)
	}
	c := counts{Totals: map[string]string{}, Partitions: map[int32]partitionAt{}}
	one := func(n int64) kadm.ListedOffsets {
		return kadm.ListedOffsets{"t": {1: {Topic: "t", Partition: 1, Offset: n}}}
	}
	c.add(details, alive(brokers), one(0), one(5), "t")
	if at := c.Partitions[1]; len(at.ISR) != 1 || at.ISR[0] != 2 || len(at.Replicas) != 2 {
		t.Fatalf("in sync: %+v", at)
	}
}

func TestRegistryLoginAndKeys(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if u, p, _ := r.BasicAuth(); u != "reader" || p != "secret" {
			http.Error(w, "denied", 401)
			return
		}
		w.Write([]byte(`{"schema":"\"string\""}`))
	}))
	defer srv.Close()
	reg := registry{url: srv.URL}
	framed := append(binary.BigEndian.AppendUint32([]byte{0}, 3), 4, 'o', 'k')
	read := func() page {
		p := page{Records: []record{{Key: framed, Value: framed}, {Key: []byte("plain key"), Value: framed}}}
		reg.decodePage(t.Context(), &p)
		return p
	}
	if p := read(); !strings.Contains(p.Records[0].DecodeError, "401") || !strings.Contains(p.Records[0].KeyError, "401") {
		t.Fatalf("a refused login must show: %+v", p)
	}
	reg.user, reg.password = "reader", "secret"
	p := read()
	if !strings.Contains(p.Records[0].KeyDecoded, `"ok"`) || !strings.Contains(p.Records[0].Decoded, `"ok"`) || string(p.Records[0].Key) != string(framed) {
		t.Fatalf("%+v", p)
	}
	// A key without framing is an ordinary key, not an error.
	if p.Records[1].KeyDecoded != "" || p.Records[1].KeyError != "" {
		t.Fatalf("%+v", p.Records[1])
	}
}

// One leaderless partition fails its part of the offsets request only.
func TestOffsetsOfAHealthyPartitionSurviveAnotherOnesFailure(t *testing.T) {
	list := kadm.ListedOffsets{"t": {
		0: {Topic: "t", Partition: 0, Offset: 7},
		1: {Topic: "t", Partition: 1, Offset: -1},
		2: {Topic: "t", Partition: 2, Err: kerr.NotLeaderForPartition},
	}}
	failed := &kadm.ShardErrors{Name: "ListOffsets", Errs: []kadm.ShardError{{Err: kerr.LeaderNotAvailable}}}
	if n, err := offset(list, failed, "t", 0); err != nil || n != 7 {
		t.Fatal(n, err)
	}
	for p := int32(1); p < 4; p++ {
		if n, err := offset(list, failed, "t", p); err == nil {
			t.Errorf("partition %d must not look readable at %d", p, n)
		}
	}
	if _, err := offset(nil, failed, "t", 0); err == nil {
		t.Error("a failed request must not look readable")
	}
	if got, err := listed(list, failed, "t"); err != nil || len(got) != 1 || got[0] != "7" {
		t.Error("only known offsets are listed", got, err)
	}
	if _, err := listed(nil, failed, "t"); err == nil {
		t.Error("a failed request must not look like an empty topic")
	}
	row := lagOf("t", 3, 5, list, failed, list, failed)
	if row.Lag != "" || row.Problem == "" {
		t.Errorf("unknown lag must be named: %+v", row)
	}
	if row = lagOf("t", 0, 7, list, failed, list, failed); row.Lag != "0" || row.Problem != "" {
		t.Errorf("%+v", row)
	}
}

// A read opens its own connection. It must reach the cluster through any
// known broker, not only through the one the session was opened on.
func TestReadsKnowEveryBroker(t *testing.T) {
	s, err := newSession(Params{Brokers: "first:9092"})
	if err != nil {
		t.Fatal(err)
	}
	defer s.client.Close()
	cl, err := kgo.NewClient(s.withSeeds(kadm.BrokerDetails{{NodeID: 1, Host: "first", Port: 9092}, {NodeID: 2, Host: "second", Port: 9093}})...)
	if err != nil {
		t.Fatal(err)
	}
	defer cl.Close()
	if got := fmt.Sprint(cl.OptValue(kgo.SeedBrokers)); got != "[first:9092 second:9093]" {
		t.Fatal(got)
	}
}
