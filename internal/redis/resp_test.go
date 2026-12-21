package redis

import (
	"bufio"
	"bytes"
	"reflect"
	"strings"
	"testing"
)

func TestWriteCommandAndReadValue(t *testing.T) {
	var buf bytes.Buffer
	if err := writeCommand(&buf, "SET", "user:1", "hello\r\nworld"); err != nil {
		t.Fatalf("writeCommand failed: %v", err)
	}
	want := "*3\r\n$3\r\nSET\r\n$6\r\nuser:1\r\n$12\r\nhello\r\nworld\r\n"
	if buf.String() != want {
		t.Fatalf("encoded = %q, want %q", buf.String(), want)
	}

	cases := []struct {
		name  string
		raw   string
		check func(t *testing.T, v RESPValue)
	}{
		{
			name: "simple string",
			raw:  "+PONG\r\n",
			check: func(t *testing.T, v RESPValue) {
				if v.Kind != RESPSimpleString || v.Str != "PONG" {
					t.Fatalf("got %+v", v)
				}
			},
		},
		{
			name: "error",
			raw:  "-ERR unknown command\r\n",
			check: func(t *testing.T, v RESPValue) {
				if v.Kind != RESPError || v.Str != "ERR unknown command" {
					t.Fatalf("got %+v", v)
				}
			},
		},
		{
			name: "integer",
			raw:  ":42\r\n",
			check: func(t *testing.T, v RESPValue) {
				if v.Kind != RESPInteger || v.Int != 42 {
					t.Fatalf("got %+v", v)
				}
			},
		},
		{
			name: "empty bulk string",
			raw:  "$0\r\n\r\n",
			check: func(t *testing.T, v RESPValue) {
				if v.Kind != RESPBulkString || v.Str != "" || v.IsNull {
					t.Fatalf("got %+v", v)
				}
			},
		},
		{
			name: "null bulk string",
			raw:  "$-1\r\n",
			check: func(t *testing.T, v RESPValue) {
				if v.Kind != RESPNull || !v.IsNull {
					t.Fatalf("got %+v", v)
				}
			},
		},
		{
			name: "binary bulk string",
			raw:  "$4\r\n\x00\xff\x01\xfe\r\n",
			check: func(t *testing.T, v RESPValue) {
				if v.Kind != RESPBulkString || v.Str != "\x00\xff\x01\xfe" {
					t.Fatalf("got %+v", v)
				}
			},
		},
		{
			name: "nested array",
			raw:  "*2\r\n$1\r\n0\r\n*2\r\n$3\r\nfoo\r\n$-1\r\n",
			check: func(t *testing.T, v RESPValue) {
				if v.Kind != RESPArray || len(v.Array) != 2 || v.Array[1].Array[0].Str != "foo" || !v.Array[1].Array[1].IsNull {
					t.Fatalf("got %+v", v)
				}
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			v, err := readValue(bufio.NewReader(strings.NewReader(tc.raw)))
			if err != nil {
				t.Fatalf("readValue error: %v", err)
			}
			tc.check(t, v)
		})
	}
}

func TestParseCommandLine(t *testing.T) {
	cases := []struct {
		in      string
		want    []string
		wantErr bool
	}{
		{`PING`, []string{"PING"}, false},
		{`SET "user:1" "hello \"world\"\nline2"`, []string{"SET", "user:1", "hello \"world\"\nline2"}, false},
		{`SET 'k:2' 'single quoted'`, []string{"SET", "k:2", "single quoted"}, false},
		{`SET empty ""`, []string{"SET", "empty", ""}, false},
		{`   `, nil, false},
		{`SET "unclosed`, nil, true},
	}

	for _, tc := range cases {
		got, err := ParseCommandLine(tc.in)
		if tc.wantErr {
			if err == nil {
				t.Fatalf("expected error for %q, got %v", tc.in, got)
			}
			continue
		}
		if err != nil {
			t.Fatalf("unexpected error for %q: %v", tc.in, err)
		}
		if !reflect.DeepEqual(got, tc.want) {
			t.Fatalf("ParseCommandLine(%q) = %#v, want %#v", tc.in, got, tc.want)
		}
	}
}

func TestFormatRESP(t *testing.T) {
	if got := FormatRESP(RESPValue{Kind: RESPNull, IsNull: true}); got != "(nil)" {
		t.Fatalf("got %q", got)
	}
	if got := FormatRESP(RESPValue{Kind: RESPInteger, Int: 7}); got != "(integer) 7" {
		t.Fatalf("got %q", got)
	}
	if got := FormatRESP(RESPValue{Kind: RESPBulkString, Str: "hi"}); got != `"hi"` {
		t.Fatalf("got %q", got)
	}
	arr := RESPValue{
		Kind: RESPArray,
		Array: []RESPValue{
			{Kind: RESPBulkString, Str: "a"},
			{Kind: RESPInteger, Int: 2},
		},
	}
	want := "1) \"a\"\n2) (integer) 2"
	if got := FormatRESP(arr); got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
}
