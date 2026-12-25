package protoschema

import (
	"bytes"
	"cmp"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

// JSON decodes one message, and writes it with the zeros that are values too. Data the schema does not
// know is an error: it would be missing without a word.
func (s *Schema) JSON(m *Message, data []byte) (string, error) {
	v := newValue(m)
	if _, err := v.merge(data, 0, 0); err != nil {
		return "", err
	}
	if err := v.complete(); err != nil {
		return "", err
	}
	w := writer{schema: s}
	if err := w.message(v, 0); err != nil {
		return "", err
	}
	return w.String(), nil
}

type writer struct {
	bytes.Buffer
	schema *Schema
}

func (w *writer) text(s string) {
	enc := json.NewEncoder(&w.Buffer)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(s) // text is known to be UTF-8, and a buffer takes everything
	w.Truncate(w.Len() - 1)
}

// number is a float as JSON writers put it: 3e-7, not 3e-07.
func number(v float64, format byte, bits int) string {
	s := strconv.FormatFloat(v, format, -1, bits)
	if n := len(s); n > 4 && s[n-4] == 'e' && s[n-3] == '-' && s[n-2] == '0' {
		s = s[:n-2] + s[n-1:]
	}
	return s
}

func (w *writer) message(v *value, depth int) error {
	if depth > maxDepth {
		return errDeep
	}
	if special := wellKnown[v.of.name]; special != nil {
		return special(w, v, depth)
	}
	w.WriteByte('{')
	if err := w.fields(v, false, depth); err != nil {
		return err
	}
	w.WriteByte('}')
	return nil
}

func (w *writer) fields(v *value, more bool, depth int) error {
	for _, x := range v.of.fields {
		item, ok := v.set[x.number]
		if !ok && x.presence {
			continue
		}
		if more {
			w.WriteByte(',')
		}
		more = true
		w.text(x.json)
		w.WriteByte(':')
		var err error
		switch {
		case x.message != nil && x.message.mapEntry:
			items, _ := item.([]any)
			err = w.entries(x.message, items, depth)
		case x.repeated:
			items, _ := item.([]any)
			err = w.list(x, items, depth)
		case !ok:
			err = w.item(x, x.zero(), depth)
		default:
			err = w.item(x, item, depth)
		}
		if err != nil {
			return err
		}
	}
	return nil
}

func (w *writer) list(x *field, items []any, depth int) error {
	w.WriteByte('[')
	for i, item := range items {
		if i > 0 {
			w.WriteByte(',')
		}
		if err := w.item(x, item, depth); err != nil {
			return err
		}
	}
	w.WriteByte(']')
	return nil
}

func compareKeys(a, b any) int {
	switch a := a.(type) {
	case string:
		return strings.Compare(a, b.(string))
	case int32:
		return cmp.Compare(a, b.(int32))
	case int64:
		return cmp.Compare(a, b.(int64))
	case uint32:
		return cmp.Compare(a, b.(uint32))
	case uint64:
		return cmp.Compare(a, b.(uint64))
	case bool:
		switch {
		case a == b.(bool):
			return 0
		case a:
			return 1
		}
		return -1
	}
	return 0
}

// entries writes a map by its keys in order. Of two entries with one key the last one counts.
func (w *writer) entries(entry *Message, items []any, depth int) error {
	last := map[any]any{}
	keyOf, valueOf := entry.fields[0], entry.fields[1]
	var keys []any
	for _, item := range items {
		e := item.(*value)
		key, ok := e.set[1]
		if !ok {
			key = keyOf.zero()
		}
		val, ok := e.set[2]
		if !ok {
			val = valueOf.zero()
		}
		if _, seen := last[key]; !seen {
			keys = append(keys, key)
		}
		last[key] = val
	}
	slices.SortFunc(keys, compareKeys)
	w.WriteByte('{')
	for i, key := range keys {
		if i > 0 {
			w.WriteByte(',')
		}
		w.text(fmt.Sprint(key))
		w.WriteByte(':')
		if err := w.item(valueOf, last[key], depth); err != nil {
			return err
		}
	}
	w.WriteByte('}')
	return nil
}

func (w *writer) float(v float64, bits int) {
	switch {
	case math.IsNaN(v):
		w.WriteString(`"NaN"`)
	case math.IsInf(v, 1):
		w.WriteString(`"Infinity"`)
	case math.IsInf(v, -1):
		w.WriteString(`"-Infinity"`)
	default:
		format := byte('f')
		if a := math.Abs(v); a != 0 && (bits == 64 && (a < 1e-6 || a >= 1e21) || bits == 32 && (float32(a) < 1e-6 || float32(a) >= 1e21)) {
			format = 'e'
		}
		w.WriteString(number(v, format, bits))
	}
}

func (w *writer) item(x *field, item any, depth int) error {
	switch v := item.(type) {
	case *value:
		return w.message(v, depth+1)
	case int32:
		if x.kind == kindEnum {
			if x.enum.name == "google.protobuf.NullValue" {
				w.WriteString("null")
				return nil
			}
			if name, ok := x.enum.names[v]; ok {
				w.text(name)
				return nil
			}
		}
		fmt.Fprint(w, v)
	case uint32, bool:
		fmt.Fprint(w, v)
	case int64, uint64: // more than a JSON number holds everywhere
		fmt.Fprintf(w, `"%d"`, v)
	case float32:
		w.float(float64(v), 32)
	case float64:
		w.float(v, 64)
	case string:
		w.text(v)
	case []byte:
		w.WriteString(`"` + base64.StdEncoding.EncodeToString(v) + `"`)
	}
	return nil
}

// wellKnown are Google's types with a JSON form of their own.
var wellKnown map[string]func(w *writer, v *value, depth int) error

func init() {
	wrapped := func(w *writer, v *value, depth int) error {
		x := v.of.fields[0]
		item, ok := v.set[x.number]
		if !ok {
			item = x.zero()
		}
		return w.item(x, item, depth)
	}
	wellKnown = map[string]func(w *writer, v *value, depth int) error{
		"google.protobuf.Timestamp": writeTimestamp,
		"google.protobuf.Duration":  writeDuration,
		"google.protobuf.FieldMask": writeFieldMask,
		"google.protobuf.Any":       writeAny,
		"google.protobuf.Value":     writeAnyValue,
		"google.protobuf.Struct": func(w *writer, v *value, depth int) error {
			items, _ := v.set[1].([]any)
			return w.entries(v.of.fields[0].message, items, depth)
		},
		"google.protobuf.ListValue": func(w *writer, v *value, depth int) error {
			items, _ := v.set[1].([]any)
			return w.list(v.of.fields[0], items, depth)
		},
	}
	for _, name := range []string{"Double", "Float", "Int64", "UInt64", "Int32", "UInt32", "Bool", "String", "Bytes"} {
		wellKnown["google.protobuf."+name+"Value"] = wrapped
	}
}

func secondsAndNanos(v *value) (int64, int32) {
	seconds, _ := v.set[1].(int64)
	nanos, _ := v.set[2].(int32)
	return seconds, nanos
}

// fraction writes nanoseconds in three, six or nine digits.
func fraction(nanos int32) string {
	s := fmt.Sprintf(".%09d", nanos)
	s = strings.TrimSuffix(s, "000")
	s = strings.TrimSuffix(s, "000")
	return strings.TrimSuffix(s, ".000")
}

func writeTimestamp(w *writer, v *value, _ int) error {
	seconds, nanos := secondsAndNanos(v)
	if seconds < -62135596800 || seconds > 253402300799 || nanos < 0 || nanos > 999999999 {
		return errors.New("google.protobuf.Timestamp is out of range")
	}
	w.text(time.Unix(seconds, 0).UTC().Format("2006-01-02T15:04:05") + fraction(nanos) + "Z")
	return nil
}

func writeDuration(w *writer, v *value, _ int) error {
	seconds, nanos := secondsAndNanos(v)
	if seconds < -315576000000 || seconds > 315576000000 || nanos < -999999999 || nanos > 999999999 || seconds > 0 && nanos < 0 || seconds < 0 && nanos > 0 {
		return errors.New("google.protobuf.Duration is out of range")
	}
	sign := ""
	if seconds < 0 || nanos < 0 {
		sign, seconds, nanos = "-", -seconds, -nanos
	}
	w.text(fmt.Sprintf("%s%d%ss", sign, seconds, fraction(nanos)))
	return nil
}

var fieldPath = regexp.MustCompile(`^[a-zA-Z_]\w*(\.[a-zA-Z_]\w*)*$`)

func writeFieldMask(w *writer, v *value, _ int) error {
	items, _ := v.set[1].([]any)
	var paths []string
	for _, item := range items {
		path := item.(string)
		short := camel(path)
		// Only a name that can be turned back is written another way.
		var back strings.Builder
		for i := 0; i < len(short); i++ {
			if c := short[i]; c >= 'A' && c <= 'Z' {
				back.WriteByte('_')
				back.WriteByte(c + 'a' - 'A')
			} else {
				back.WriteByte(c)
			}
		}
		if back.String() != path || !fieldPath.MatchString(path) {
			return fmt.Errorf("google.protobuf.FieldMask holds the invalid path %q", path)
		}
		paths = append(paths, short)
	}
	w.text(strings.Join(paths, ","))
	return nil
}

func writeAnyValue(w *writer, v *value, depth int) error {
	for _, x := range v.of.fields {
		item, ok := v.set[x.number]
		if !ok {
			continue
		}
		if n, ok := item.(float64); ok && (math.IsNaN(n) || math.IsInf(n, 0)) {
			return errors.New("google.protobuf.Value cannot hold NaN or an infinity")
		}
		return w.item(x, item, depth)
	}
	return errors.New("google.protobuf.Value holds nothing")
}

func writeAny(w *writer, v *value, depth int) error {
	url, _ := v.set[1].(string)
	data, _ := v.set[2].([]byte)
	if url == "" {
		if len(data) == 0 {
			w.WriteString("{}")
			return nil
		}
		return errors.New("google.protobuf.Any does not name its type")
	}
	m, _ := w.schema.types[url[strings.LastIndexByte(url, '/')+1:]].(*Message)
	if m == nil {
		return fmt.Errorf("the schema does not hold %s, which a google.protobuf.Any has; inspect raw bytes", url)
	}
	inner := newValue(m)
	if _, err := inner.merge(data, 0, depth+1); err != nil {
		return err
	}
	if err := inner.complete(); err != nil {
		return err
	}
	w.WriteString(`{"@type":`)
	w.text(url)
	if wellKnown[m.name] != nil {
		w.WriteString(`,"value":`)
		if err := w.message(inner, depth+1); err != nil {
			return err
		}
	} else if err := w.fields(inner, true, depth+1); err != nil {
		return err
	}
	w.WriteByte('}')
	return nil
}
