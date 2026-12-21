package db

import (
	"encoding/json"
	"reflect"
	"testing"
)

func TestClampExportLimit(t *testing.T) {
	cases := []struct {
		in   int
		want int
	}{
		{-1, DefaultExportLimit},
		{0, DefaultExportLimit},
		{250, 250},
		{100000, MaxExportLimit},
		{500000, MaxExportLimit},
	}
	for _, tc := range cases {
		if got := ClampExportLimit(tc.in); got != tc.want {
			t.Errorf("ClampExportLimit(%d) = %d, want %d", tc.in, got, tc.want)
		}
	}
}

func TestSanitizeExportFilename(t *testing.T) {
	tests := []struct {
		raw      string
		fallback string
		ext      string
		want     string
	}{
		{"big_items", "export", ".csv", "big_items.csv"},
		{"users.csv", "export", ".csv", "users.csv"},
		{`../../etc/passwd"name`, "export", ".json", "passwd_name.json"},
		{`C:\temp\my report (1).CSV`, "export", ".csv", "my_report__1.csv"},
		{"   ", "query_export", ".json", "query_export.json"},
		{"../..", "fallback", ".csv", "fallback.csv"},
	}
	for _, tc := range tests {
		if got := SanitizeExportFilename(tc.raw, tc.fallback, tc.ext); got != tc.want {
			t.Errorf("SanitizeExportFilename(%q) = %q, want %q", tc.raw, got, tc.want)
		}
	}
}

func TestDeduplicateColumnNames(t *testing.T) {
	tests := []struct {
		in   []string
		want []string
	}{
		{[]string{"id", "name"}, []string{"id", "name"}},
		{[]string{"a", "a", "a"}, []string{"a", "a_2", "a_3"}},
		{[]string{"a", "a_2", "a"}, []string{"a", "a_2", "a_3"}},
		{[]string{"a", "a", "a_2"}, []string{"a", "a_2", "a_2_2"}},
		{[]string{"", ""}, []string{"column", "column_2"}},
	}
	for _, tc := range tests {
		got := DeduplicateColumnNames(tc.in)
		if !reflect.DeepEqual(got, tc.want) {
			t.Errorf("DeduplicateColumnNames(%v) = %v, want %v", tc.in, got, tc.want)
		}
	}
}

func TestFormatCSVCell(t *testing.T) {
	tests := []struct {
		name string
		in   any
		want string
	}{
		{"null", nil, ""},
		{"empty_string", "", ""},
		{"text", "hello, world", "hello, world"},
		{"bool_true", true, "true"},
		{"int64", int64(42), "42"},
		{"float64", float64(3.14), "3.14"},
		{"json_raw_compact", json.RawMessage(`{ "a": 1, "b": [2, 3] }`), `{"a":1,"b":[2,3]}`},
		{"array", []any{nil, "", "x"}, `[null,"","x"]`},
		{"map", map[string]any{"k": "v"}, `{"k":"v"}`},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := formatCSVCell(tc.in); got != tc.want {
				t.Errorf("got %q, want %q", got, tc.want)
			}
		})
	}
}
