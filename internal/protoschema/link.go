package protoschema

import (
	"errors"
	"fmt"
	"strings"
)

// Schema is a compiled .proto file: its messages, with the types they use.
type Schema struct {
	messages []*Message
	types    map[string]any // by complete name: *Message or *enum
}

// The files of Google's that a schema can import without the registry holding them. Those with nothing
// but options for the compiler are empty: options are passed over.
var standard = map[string]string{
	"google/protobuf/any.proto":        `syntax="proto3";package google.protobuf;message Any{string type_url=1;bytes value=2;}`,
	"google/protobuf/timestamp.proto":  `syntax="proto3";package google.protobuf;message Timestamp{int64 seconds=1;int32 nanos=2;}`,
	"google/protobuf/duration.proto":   `syntax="proto3";package google.protobuf;message Duration{int64 seconds=1;int32 nanos=2;}`,
	"google/protobuf/empty.proto":      `syntax="proto3";package google.protobuf;message Empty{}`,
	"google/protobuf/field_mask.proto": `syntax="proto3";package google.protobuf;message FieldMask{repeated string paths=1;}`,
	"google/protobuf/struct.proto": `syntax="proto3";package google.protobuf;
message Struct{map<string,Value> fields=1;}
message Value{oneof kind{NullValue null_value=1;double number_value=2;string string_value=3;bool bool_value=4;Struct struct_value=5;ListValue list_value=6;}}
enum NullValue{NULL_VALUE=0;}
message ListValue{repeated Value values=1;}`,
	"google/protobuf/wrappers.proto": `syntax="proto3";package google.protobuf;
message DoubleValue{double value=1;} message FloatValue{float value=1;}
message Int64Value{int64 value=1;} message UInt64Value{uint64 value=1;}
message Int32Value{int32 value=1;} message UInt32Value{uint32 value=1;}
message BoolValue{bool value=1;} message StringValue{string value=1;} message BytesValue{bytes value=1;}`,
	"google/protobuf/source_context.proto": `syntax="proto3";package google.protobuf;message SourceContext{string file_name=1;}`,
	"google/protobuf/type.proto": `syntax="proto3";package google.protobuf;
import "google/protobuf/any.proto";import "google/protobuf/source_context.proto";
message Type{string name=1;repeated Field fields=2;repeated string oneofs=3;repeated Option options=4;SourceContext source_context=5;Syntax syntax=6;string edition=7;}
message Field{enum Kind{TYPE_UNKNOWN=0;TYPE_DOUBLE=1;TYPE_FLOAT=2;TYPE_INT64=3;TYPE_UINT64=4;TYPE_INT32=5;TYPE_FIXED64=6;TYPE_FIXED32=7;TYPE_BOOL=8;TYPE_STRING=9;TYPE_GROUP=10;TYPE_MESSAGE=11;TYPE_BYTES=12;TYPE_UINT32=13;TYPE_ENUM=14;TYPE_SFIXED32=15;TYPE_SFIXED64=16;TYPE_SINT32=17;TYPE_SINT64=18;}
enum Cardinality{CARDINALITY_UNKNOWN=0;CARDINALITY_OPTIONAL=1;CARDINALITY_REQUIRED=2;CARDINALITY_REPEATED=3;}
Kind kind=1;Cardinality cardinality=2;int32 number=3;string name=4;string type_url=6;int32 oneof_index=7;bool packed=8;repeated Option options=9;string json_name=10;string default_value=11;}
message Enum{string name=1;repeated EnumValue enumvalue=2;repeated Option options=3;SourceContext source_context=4;Syntax syntax=5;string edition=6;}
message EnumValue{string name=1;int32 number=2;repeated Option options=3;}
message Option{string name=1;Any value=2;}
enum Syntax{SYNTAX_PROTO2=0;SYNTAX_PROTO3=1;SYNTAX_EDITIONS=2;}`,
	"google/protobuf/api.proto": `syntax="proto3";package google.protobuf;
import "google/protobuf/source_context.proto";import "google/protobuf/type.proto";
message Api{string name=1;repeated Method methods=2;repeated Option options=3;string version=4;SourceContext source_context=5;repeated Mixin mixins=6;Syntax syntax=7;}
message Method{string name=1;string request_type_url=2;bool request_streaming=3;string response_type_url=4;bool response_streaming=5;repeated Option options=6;Syntax syntax=7;}
message Mixin{string name=1;string root=2;}`,
	"google/protobuf/descriptor.proto":    `syntax="proto2";package google.protobuf;`,
	"google/protobuf/go_features.proto":   `syntax="proto2";package pb;`,
	"google/protobuf/cpp_features.proto":  `syntax="proto2";package pb;`,
	"google/protobuf/java_features.proto": `syntax="proto2";package pb;`,
	// Confluent's registry adds this import to schemas by itself.
	"confluent/meta.proto":         `syntax="proto3";package confluent;`,
	"confluent/type/decimal.proto": `syntax="proto3";package confluent.type;message Decimal{bytes value=1;uint32 precision=2;int32 scale=3;}`,
}

// Compile reads the file named path, and those it imports, from sources and Google's own.
func Compile(path string, sources map[string]string) (*Schema, error) {
	files := map[string]*file{}
	var load func(string, []string) error
	load = func(name string, above []string) error {
		for _, a := range above {
			if a == name {
				return fmt.Errorf("%s imports itself", name)
			}
		}
		if files[name] != nil {
			return nil
		}
		src, ok := sources[name]
		if !ok {
			if src, ok = standard[name]; !ok {
				return fmt.Errorf("the import %q is not in the registry's answer", name)
			}
		}
		f, err := parseFile(name, src)
		if err != nil {
			return err
		}
		files[name] = f
		for _, dep := range f.imports {
			if err := load(dep, append(above[:len(above):len(above)], name)); err != nil {
				return err
			}
		}
		return nil
	}
	if err := load(path, nil); err != nil {
		return nil, err
	}
	s := &Schema{messages: files[path].messages, types: map[string]any{}}
	owner := map[string]string{} // a type's file
	for _, f := range files {
		var define func(m *Message) error
		add := func(name string, t any) error {
			if s.types[name] != nil {
				return fmt.Errorf("%s: %s is defined twice", f.path, name)
			}
			s.types[name], owner[name] = t, f.path
			return nil
		}
		define = func(m *Message) error {
			if err := add(m.name, m); err != nil {
				return err
			}
			for _, child := range m.nested {
				if err := define(child); err != nil {
					return err
				}
			}
			return nil
		}
		for _, m := range f.messages {
			if err := define(m); err != nil {
				return nil, err
			}
		}
		for _, e := range f.enums {
			if err := add(e.name, e); err != nil {
				return nil, err
			}
		}
	}
	for _, f := range files {
		seen := visible(f, files)
		find := func(scope, name string) any {
			known := func(full string) any {
				if t := s.types[full]; t != nil && seen[owner[full]] {
					return t
				}
				return nil
			}
			if full, ok := strings.CutPrefix(name, "."); ok {
				return known(full)
			}
			for {
				if t := known(join(scope, name)); t != nil {
					return t
				}
				if scope == "" {
					return nil
				}
				i := strings.LastIndexByte(scope, '.')
				scope = scope[:max(i, 0)]
			}
		}
		var link func(m *Message, scope string) error
		link = func(m *Message, scope string) error {
			for _, x := range m.fields {
				if x.kind != kindNamed {
					continue
				}
				switch t := find(scope, x.typeName).(type) {
				case *Message:
					if t.mapEntry {
						return fmt.Errorf("%s: %s is no type of its own", f.path, x.typeName)
					}
					x.kind, x.message = kindMessage, t
					if x.features.delimited {
						x.kind = kindGroup
					}
					// Unset and empty always differ for a message.
					x.presence = !x.repeated
				case *enum:
					x.kind, x.enum = kindEnum, t
				default:
					return fmt.Errorf("%s: %s uses the type %s, which is not defined", f.path, m.name, x.typeName)
				}
			}
			for _, child := range m.nested {
				if err := link(child, child.name); err != nil {
					return err
				}
			}
			return nil
		}
		for _, m := range f.messages {
			if err := link(m, m.name); err != nil {
				return nil, err
			}
		}
	}
	return s, nil
}

// visible are the files whose types f can use: its imports, and what those pass on.
func visible(f *file, files map[string]*file) map[string]bool {
	seen := map[string]bool{f.path: true}
	var follow func(name string)
	follow = func(name string) {
		if seen[name] {
			return
		}
		seen[name] = true
		for _, dep := range files[name].imports {
			if files[name].public[dep] {
				follow(dep)
			}
		}
	}
	for _, dep := range f.imports {
		follow(dep)
	}
	return seen
}

// Message is the message at a path of indexes: the first one's place in the file, then in the message before.
func (s *Schema) Message(path []int) (*Message, error) {
	list := s.messages
	var m *Message
	for _, i := range path {
		if i < 0 || i >= len(list) {
			return nil, errors.New("invalid Protobuf message index")
		}
		m = list[i]
		list = m.nested
	}
	if m == nil {
		return nil, errors.New("missing Protobuf message")
	}
	return m, nil
}
