package protoschema

import (
	"encoding/binary"
	"errors"
	"fmt"
	"math"
	"unicode/utf8"
)

const maxDepth = 200

var (
	errCut     = errors.New("invalid or cut Protobuf data")
	errUnknown = errors.New("unknown Protobuf fields; inspect raw bytes")
	errDeep    = errors.New("Protobuf messages are nested too deeply")
	errText    = errors.New("Protobuf text is not valid UTF-8; inspect raw bytes")
)

// value holds a message's fields by number: a scalar, a *value, or a []any of them.
type value struct {
	of  *Message
	set map[int32]any
}

func newValue(m *Message) *value { return &value{of: m, set: map[int32]any{}} }

func varint(b []byte) (uint64, []byte, error) {
	n, k := binary.Uvarint(b)
	if k <= 0 {
		return 0, nil, errCut
	}
	return n, b[k:], nil
}

func block(b []byte) ([]byte, []byte, error) {
	n, b, err := varint(b)
	if err != nil || n > uint64(len(b)) {
		return nil, nil, errCut
	}
	return b[:n], b[n:], nil
}

func tag(b []byte) (int32, int, []byte, error) {
	n, b, err := varint(b)
	if err != nil || n>>3 < 1 || n>>3 > 1<<29-1 {
		return 0, 0, nil, errCut
	}
	return int32(n >> 3), int(n & 7), b, nil
}

func (k kind) wire() int {
	switch k {
	case kindDouble, kindFixed64, kindSfixed64:
		return 1
	case kindString, kindBytes, kindMessage:
		return 2
	case kindGroup:
		return 3
	case kindFloat, kindFixed32, kindSfixed32:
		return 5
	}
	return 0
}

// merge reads fields into v until the data ends, or the group with that number does.
func (v *value) merge(b []byte, group int32, depth int) ([]byte, error) {
	if depth > maxDepth {
		return nil, errDeep
	}
	for len(b) > 0 {
		number, wire, rest, err := tag(b)
		if err != nil {
			return nil, err
		}
		if wire == 4 {
			if number != group {
				return nil, errCut
			}
			return rest, nil
		}
		x := v.of.byNumber[number]
		if x == nil {
			// Broken data is told apart from data the schema does not know.
			if err := skippable(rest, number, wire, depth); err != nil {
				return nil, err
			}
			return nil, errUnknown
		}
		if packed := wire == 2 && x.repeated && x.kind.wire() != 2 && x.kind != kindGroup; packed {
			data, after, err := block(rest)
			if err != nil {
				return nil, err
			}
			for len(data) > 0 {
				var item any
				if item, data, err = x.scalar(data); err != nil {
					return nil, err
				}
				v.append(x, item)
			}
			b = after
			continue
		}
		if wire != x.kind.wire() {
			if err := skippable(rest, number, wire, depth); err != nil {
				return nil, err
			}
			return nil, errUnknown
		}
		switch x.kind {
		case kindMessage, kindGroup:
			child, _ := v.set[number].(*value)
			if child == nil || x.repeated {
				child = newValue(x.message)
			}
			if x.kind == kindGroup {
				if b, err = child.merge(rest, number, depth+1); err != nil {
					return nil, err
				}
			} else {
				var data []byte
				if data, b, err = block(rest); err != nil {
					return nil, err
				}
				if _, err = child.merge(data, 0, depth+1); err != nil {
					return nil, err
				}
			}
			v.put(x, child)
		default:
			var item any
			if item, b, err = x.scalar(rest); err != nil {
				return nil, err
			}
			v.put(x, item)
		}
	}
	if group != 0 {
		return nil, errCut
	}
	return nil, nil
}

func (v *value) append(x *field, item any) {
	list, _ := v.set[x.number].([]any)
	v.set[x.number] = append(list, item)
}

func (v *value) put(x *field, item any) {
	if x.repeated {
		v.append(x, item)
		return
	}
	if x.oneof != "" {
		for _, other := range v.of.fields {
			if other.oneof == x.oneof && other != x {
				delete(v.set, other.number)
			}
		}
	}
	v.set[x.number] = item
}

// skippable checks that a field this schema does not have is at least well formed.
func skippable(b []byte, number int32, wire, depth int) error {
	_, err := skip(b, number, wire, depth)
	return err
}

func skip(b []byte, number int32, wire, depth int) ([]byte, error) {
	if depth > maxDepth {
		return nil, errDeep
	}
	var err error
	switch wire {
	case 0:
		_, b, err = varint(b)
		return b, err
	case 1, 5:
		n := 8
		if wire == 5 {
			n = 4
		}
		if len(b) < n {
			return nil, errCut
		}
		return b[n:], nil
	case 2:
		_, b, err = block(b)
		return b, err
	case 3:
		for {
			var inner int32
			var kind int
			if inner, kind, b, err = tag(b); err != nil {
				return nil, err
			}
			if kind == 4 {
				if inner != number {
					return nil, errCut
				}
				return b, nil
			}
			if b, err = skip(b, inner, kind, depth+1); err != nil {
				return nil, err
			}
		}
	}
	return nil, errCut
}

// scalar reads one value: int32, int64, uint32, uint64, float32, float64, bool, string, []byte, and an
// enum's as int32.
func (x *field) scalar(b []byte) (any, []byte, error) {
	switch x.kind.wire() {
	case 1:
		if len(b) < 8 {
			return nil, nil, errCut
		}
		n := binary.LittleEndian.Uint64(b)
		b = b[8:]
		switch x.kind {
		case kindDouble:
			return math.Float64frombits(n), b, nil
		case kindSfixed64:
			return int64(n), b, nil
		}
		return n, b, nil
	case 5:
		if len(b) < 4 {
			return nil, nil, errCut
		}
		n := binary.LittleEndian.Uint32(b)
		b = b[4:]
		switch x.kind {
		case kindFloat:
			return math.Float32frombits(n), b, nil
		case kindSfixed32:
			return int32(n), b, nil
		}
		return n, b, nil
	case 2:
		data, b, err := block(b)
		if err != nil {
			return nil, nil, err
		}
		if x.kind == kindBytes {
			return data, b, nil
		}
		if !utf8.Valid(data) {
			return nil, nil, errText
		}
		return string(data), b, nil
	}
	n, b, err := varint(b)
	if err != nil {
		return nil, nil, err
	}
	switch x.kind {
	case kindInt32, kindEnum:
		return int32(n), b, nil
	case kindInt64:
		return int64(n), b, nil
	case kindUint32:
		return uint32(n), b, nil
	case kindSint32:
		return int32(uint32(n)>>1) ^ -int32(n&1), b, nil
	case kindSint64:
		return int64(n>>1) ^ -int64(n&1), b, nil
	case kindBool:
		return n != 0, b, nil
	}
	return n, b, nil
}

func (x *field) zero() any {
	switch x.kind {
	case kindDouble:
		return float64(0)
	case kindFloat:
		return float32(0)
	case kindInt64, kindSint64, kindSfixed64:
		return int64(0)
	case kindUint32, kindFixed32:
		return uint32(0)
	case kindUint64, kindFixed64:
		return uint64(0)
	case kindBool:
		return false
	case kindString:
		return ""
	case kindBytes:
		return []byte{}
	case kindMessage, kindGroup:
		return newValue(x.message)
	case kindEnum:
		return x.enum.first
	}
	return int32(0)
}

// complete checks the required fields of proto2, in the messages inside too.
func (v *value) complete() error {
	for _, x := range v.of.fields {
		item, ok := v.set[x.number]
		if !ok {
			if x.required {
				return fmt.Errorf("the required field %s.%s is missing", v.of.name, x.name)
			}
			continue
		}
		items, many := item.([]any)
		if !many {
			items = []any{item}
		}
		for _, one := range items {
			if child, ok := one.(*value); ok {
				if err := child.complete(); err != nil {
					return err
				}
			}
		}
	}
	return nil
}
