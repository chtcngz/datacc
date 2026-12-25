package kafka

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"unicode/utf8"

	"github.com/linkedin/goavro/v2"

	"datacc/internal/protoschema"
)

// Define a named type only at its first use, leaving subsequent references
// to the name intact. Do not rewrite field names, docs or default values.
// A name without a dot belongs to the enclosing namespace.
func inlineAvro(v any, ns string, refs map[string]any) any {
	switch x := v.(type) {
	case string:
		full := x
		if ns != "" && !strings.Contains(x, ".") {
			if _, ok := refs[ns+"."+x]; ok {
				full = ns + "." + x
			}
		}
		if def, ok := refs[full]; ok {
			delete(refs, full)
			return inlineAvro(def, ns, refs)
		}
	case []any:
		for i := range x {
			x[i] = inlineAvro(x[i], ns, refs)
		}
	case map[string]any:
		if name, ok := x["name"].(string); ok && x["type"] != nil {
			if own, ok := x["namespace"].(string); ok {
				ns = own
			}
			if i := strings.LastIndex(name, "."); i > 0 {
				ns = name[:i]
			}
		}
		for _, k := range []string{"type", "items", "values", "fields"} {
			if child, ok := x[k]; ok {
				x[k] = inlineAvro(child, ns, refs)
			}
		}
	}
	return v
}

func compileSchema(s schema) (decoder, error) {
	switch s.SchemaType {
	case "", "AVRO":
		if len(s.Named) > 0 {
			var v any
			if err := json.Unmarshal([]byte(s.Schema), &v); err != nil {
				return nil, err
			}
			v = inlineAvro(v, "", s.Named)
			raw, err := json.Marshal(v)
			if err != nil {
				return nil, err
			}
			s.Schema = string(raw)
		}
		codec, err := goavro.NewCodec(s.Schema)
		if err != nil {
			return nil, err
		}
		var parsed any
		if err := json.Unmarshal([]byte(s.Schema), &parsed); err != nil {
			return nil, err
		}
		rank := map[string]int{}
		fieldRank(parsed, rank)
		return func(b []byte) (string, error) {
			v, rest, err := codec.NativeFromBinary(b)
			if err != nil {
				return "", err
			}
			if len(rest) > 0 {
				return "", errors.New("unexpected trailing Avro bytes")
			}
			out, err := codec.TextualFromNative(nil, v)
			if err != nil {
				return "", err
			}
			return avroJSON(out, v, rank)
		}, nil
	case "JSON":
		return func(b []byte) (string, error) {
			if !json.Valid(b) || !utf8.Valid(b) {
				return "", errors.New("invalid JSON")
			}
			return string(b), nil
		}, nil
	case "PROTOBUF":
		// Restrict imports to the registry response and built-in types.
		if s.Files == nil {
			s.Files = map[string]string{}
		}
		s.Files["record.proto"] = s.Schema
		compiled, err := protoschema.Compile("record.proto", s.Files)
		if err != nil {
			return nil, err
		}
		return func(data []byte) (string, error) {
			path, b, err := messagePath(data)
			if err != nil {
				return "", err
			}
			m, err := compiled.Message(path)
			if err != nil {
				return "", err
			}
			return compiled.JSON(m, b)
		}, nil
	default:
		return nil, fmt.Errorf("unsupported schema type %q", s.SchemaType)
	}
}

// Confluent Protobuf framing encodes nested message indexes as signed
// varints, with the single first descriptor represented by a zero byte.
func messagePath(b []byte) ([]int, []byte, error) {
	n, k := binary.Varint(b)
	if k <= 0 || n < 0 || n > 64 {
		return nil, nil, errors.New("invalid Protobuf index count")
	}
	b = b[k:]
	if n == 0 {
		return []int{0}, b, nil
	}
	path := make([]int, n)
	for i := range path {
		idx, k := binary.Varint(b)
		if k <= 0 || idx < 0 || idx > 1<<20 {
			return nil, nil, errors.New("invalid Protobuf message index")
		}
		path[i], b = int(idx), b[k:]
	}
	return path, b, nil
}
