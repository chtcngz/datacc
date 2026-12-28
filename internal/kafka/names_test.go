package kafka

import (
	"encoding/json"
	"testing"

	"github.com/twmb/franz-go/pkg/kadm"
)

func TestTopicNamesAreSmallAndInOrder(t *testing.T) {
	got, err := json.Marshal(topicNames(kadm.TopicDetails{
		"orders":             {Topic: "orders", Partitions: kadm.PartitionDetails{0: {}, 1: {}}},
		"__consumer_offsets": {Topic: "__consumer_offsets", Partitions: kadm.PartitionDetails{0: {}}},
	}))
	if want := `[{"name":"__consumer_offsets","partitions":1},{"name":"orders","partitions":2}]`; err != nil || string(got) != want {
		t.Errorf("%s, %v", got, err)
	}
	if got, _ := json.Marshal(topicNames(nil)); string(got) != "[]" {
		t.Errorf("no topics: %s", got)
	}
}
