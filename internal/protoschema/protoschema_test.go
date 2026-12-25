package protoschema

import (
	"encoding/hex"
	"strings"
	"testing"
)

func read(t *testing.T, schema, data string, path ...int) (string, error) {
	t.Helper()
	s, err := Compile("r.proto", map[string]string{"r.proto": schema})
	if err != nil {
		t.Fatalf("%s: %v", schema, err)
	}
	if path == nil {
		path = []int{0}
	}
	m, err := s.Message(path)
	if err != nil {
		t.Fatal(err)
	}
	b, err := hex.DecodeString(strings.ReplaceAll(data, " ", ""))
	if err != nil {
		t.Fatal(err)
	}
	return s.JSON(m, b)
}

// The expected texts are what google.golang.org/protobuf's protojson writes (EmitDefaultValues), spaces aside.
func TestJSON(t *testing.T) {
	const wkt = `syntax="proto3"; import "google/protobuf/timestamp.proto"; import "google/protobuf/duration.proto"; import "google/protobuf/struct.proto";
		import "google/protobuf/wrappers.proto"; import "google/protobuf/field_mask.proto"; import "google/protobuf/any.proto"; package shop;
		message M { google.protobuf.Timestamp at=1; google.protobuf.Duration took=2; google.protobuf.Struct s=3; google.protobuf.Int64Value w=4; google.protobuf.FieldMask mask=5; google.protobuf.Any any=6; google.protobuf.Value v=7; }
		message Item { int32 item_id=1; }`
	for _, tc := range []struct{ name, schema, data, want string }{
		{"zeros are values, what was never set is not", `syntax="proto3"; message A{int32 n=1; optional int32 o=2; B b=3; repeated string l=4; map<string,int32> m=5; oneof x{string s=6;} E e=7;} message B{} enum E{NONE=0;}`, "", `{"n":0,"l":[],"m":{},"e":"NONE"}`},
		{"64 bits are text, 32 are numbers", `syntax="proto3"; message A{int64 a=1; uint64 b=2; int32 c=3; sint64 d=4; fixed32 e=5;}`, "08ffffffffffffffffff01 10818080808080808010 18ffffffffffffffffff01 2003 2d01000000", `{"a":"-1","b":"1152921504606846977","c":-1,"d":"-2","e":1}`},
		{"packed and not", `syntax="proto3"; message A{repeated int32 l=1;}`, "0a020102 0803", `{"l":[1,2,3]}`},
		{"names", `syntax="proto3"; message A{int32 first_name=1; int32 b=2 [json_name="own", deprecated=true]; int32 _x9_y=3;}`, "0801", `{"firstName":1,"own":0,"X9Y":0}`},
		{"floats", `syntax="proto3"; message A{repeated double d=1; float f=2;}`, "0a18 000000000000f87f 48afbc9af2d77a3e 000000000000f03f 15cdcccc3d", `{"d":["NaN",1e-7,1],"f":0.1}`},
		{"an enum's unknown number", `syntax="proto3"; message A{E e=1; E f=2;} enum E{option allow_alias=true; A0=0; B1=1; C1=1;}`, "0805 1001", `{"e":5,"f":"B1"}`},
		{"maps in order, the last of one key counts", `syntax="proto3"; message A{map<int32,string> m=1;}`, "0a05080a120161 0a0508021201 62 0a05080a120163", `{"m":{"2":"b","10":"c"}}`},
		{"a message in two parts is one", `syntax="proto3"; message A{B b=1;} message B{int32 x=1; int32 y=2;}`, "0a020801 0a021002", `{"b":{"x":1,"y":2}}`},
		{"the last of a oneof", `syntax="proto3"; message A{oneof o{int32 x=1; string y=2;}}`, "0801 120161", `{"y":"a"}`},
		{"proto2, a group, a word used as a name", `syntax="proto2"; message A{optional int32 optional=1; repeated group Part=2 {optional string message=1;} extensions 100 to max; reserved 9, 12 to 14; optional int32 d=3 [default = -4];}`, "0801 13 0a0161 14 13 14", `{"optional":1,"part":[{"message":"a"},{}]}`},
		{"editions", `edition="2023"; option features.field_presence=IMPLICIT; message A{int32 a=1; int32 b=2 [features.field_presence=EXPLICIT]; B c=3 [features.message_encoding=DELIMITED];} message B{int32 x=1;}`, "1b 0801 1c", `{"a":0,"c":{"x":1}}`},
		{"names are looked up from the inside out", `syntax="proto3"; package a.b; message A{message C{int32 inner=1;} C x=1; .a.b.C y=2; b.C z=3;} message C{int32 outer=1;}`, "0a00 1200 1a00", `{"x":{"inner":0},"y":{"outer":0},"z":{"outer":0}}`},
		{"times", wkt, "0a0a0880def1c60610c0843d 121608ffffffffffffffffff011080b6ca91feffffffff01", `{"at":"2025-10-01T00:00:00.001Z","took":"-1.500s"}`},
		{"struct, wrapper and mask", wkt, "1a0a0a080a016b12031a0176 2200 2a0c0a05612e625f63 0a03785f79", `{"s":{"k":"v"},"w":"0","mask":"a.bC,xY"}`},
		{"any", wkt, "32110a0b782f73686f702e4974656d12020807", `{"any":{"@type":"x/shop.Item","itemId":7}}`},
	} {
		got, err := read(t, tc.schema, tc.data)
		if err != nil || got != tc.want {
			t.Errorf("%s:\n got %s %v\nwant %s", tc.name, got, err, tc.want)
		}
	}
}

// What cannot be shown whole is an error, never shorter data.
func TestRefused(t *testing.T) {
	const schema = `syntax="proto3"; message A{int32 n=1; A a=2; string s=3; map<string,A> m=4;}`
	for name, data := range map[string]string{
		"unknown field": "2801", "in a message": "12022801", "in a map": "220408012801", "another type": "0a0161",
		"cut varint": "08ff", "cut text": "1a0561", "not UTF-8": "1a01ff", "an end without a start": "0c", "field 0": "0001",
	} {
		if got, err := read(t, schema, data); err == nil {
			t.Errorf("%s: %s", name, got)
		}
	}
	if _, err := read(t, `syntax="proto2"; message A{required int32 n=1;}`, ""); err == nil {
		t.Error("a missing required field")
	}
	deep := ""
	for range 300 {
		n := len(deep) / 2
		size := []byte{byte(n)}
		if n > 127 {
			size = []byte{byte(n) | 128, byte(n >> 7)}
		}
		deep = "12" + hex.EncodeToString(size) + deep
	}
	if _, err := read(t, schema, deep); err != errDeep {
		t.Errorf("300 levels: %v", err)
	}
}

func TestSchemasThatAreWrong(t *testing.T) {
	for name, src := range map[string]string{
		"unknown type":     `syntax="proto3"; message A{Nope n=1;}`,
		"import not given": `syntax="proto3"; import "other.proto"; message A{}`,
		"itself":           `syntax="proto3"; import "r.proto"; message A{}`,
		"number twice":     `syntax="proto3"; message A{int32 a=1; int32 b=1;}`,
		"type twice":       `syntax="proto3"; message A{} enum A{Z=0;}`,
		"number 0":         `syntax="proto3"; message A{int32 a=0;}`,
		"no end":           `syntax="proto3"; message A{`,
		"no end of text":   `syntax="proto3`,
		"syntax":           `syntax="proto4";`,
		"too deep":         `syntax="proto3";` + strings.Repeat("message A{", 100) + strings.Repeat("}", 100),
		"other package":    `syntax="proto3"; message A{Timestamp t=1;}`,
	} {
		if _, err := Compile("r.proto", map[string]string{"r.proto": src}); err == nil {
			t.Errorf("%s was accepted", name)
		}
	}
}

func TestImports(t *testing.T) {
	files := map[string]string{
		"r.proto":      `syntax="proto3"; package a; import "middle.proto"; import "google/protobuf/descriptor.proto"; import "confluent/meta.proto"; extend google.protobuf.FieldOptions{string note=50000;} message A{b.B x=1 [(note)="hi", (confluent.field_meta).doc="d"];} service S{rpc Get(A) returns (A){option (x)={a:"}"};}}`,
		"middle.proto": `syntax="proto3"; import public "far.proto"; import "hidden.proto";`,
		"far.proto":    `syntax="proto3"; package b; message B{int32 id=1;}`,
		"hidden.proto": `syntax="proto3"; package h; message H{}`,
	}
	s, err := Compile("r.proto", files)
	if err != nil {
		t.Fatal(err)
	}
	m, _ := s.Message([]int{0})
	if got, err := s.JSON(m, []byte{10, 2, 8, 42}); err != nil || got != `{"x":{"id":42}}` {
		t.Errorf("%s %v", got, err)
	}
	files["r.proto"] = `syntax="proto3"; import "middle.proto"; message A{h.H x=1;}`
	if _, err := Compile("r.proto", files); err == nil {
		t.Error("used a type of a file that is not imported")
	}
}

// Confluent's message indexes count the entry types of maps too, as protoc does.
func TestMessagePath(t *testing.T) {
	const schema = `syntax="proto3"; message A{map<string,string> m=1; message B{int32 id=1;}} message C{}`
	if got, err := read(t, schema, "0803", 0, 1); err != nil || got != `{"id":3}` {
		t.Errorf("%s %v", got, err)
	}
	s, _ := Compile("r.proto", map[string]string{"r.proto": schema})
	for _, path := range [][]int{nil, {2}, {-1}, {1, 0}} {
		if _, err := s.Message(path); err == nil {
			t.Errorf("%v names no message", path)
		}
	}
}
