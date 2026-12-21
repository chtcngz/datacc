package db

import (
	"encoding/json"
	"testing"
)

func mustMarshal(t *testing.T, v any) string {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatalf("json.Marshal(%#v) failed: %v", v, err)
	}
	return string(b)
}

func typeInfo(oid uint32) TypeInfo {
	ti, ok := BuiltinTypeLookup(oid)
	if !ok {
		return TypeInfo{OID: oid, Name: "unknown", Delim: ','}
	}
	return ti
}

func TestConvertValuePrimitives(t *testing.T) {
	tests := []struct {
		name string
		raw  []byte
		oid  uint32
		want string
	}{
		{"sql_null_text", nil, 25, `null`},
		{"sql_null_int4", nil, 23, `null`},
		{"sql_null_bool", nil, 16, `null`},
		{"empty_string_text", []byte(""), 25, `""`},
		{"empty_string_varchar", []byte(""), 1043, `""`},
		{"empty_string_bpchar", []byte(""), 1042, `""`},
		{"bool_t", []byte("t"), 16, `true`},
		{"bool_f", []byte("f"), 16, `false`},
		{"bool_true", []byte("true"), 16, `true`},
		{"bool_false", []byte("false"), 16, `false`},
		{"int2", []byte("42"), 21, `42`},
		{"int4_neg", []byte("-12345"), 23, `-12345`},
		{"oid", []byte("3802"), 26, `3802`},
		{"int8_small", []byte("105"), 20, `105`},
		{"int8_max_safe", []byte("9007199254740991"), 20, `9007199254740991`},
		{"int8_min_safe", []byte("-9007199254740991"), 20, `-9007199254740991`},
		{"int8_over_max_safe", []byte("9007199254740992"), 20, `"9007199254740992"`},
		{"int8_under_min_safe", []byte("-9007199254740992"), 20, `"-9007199254740992"`},
		{"int8_max_i64", []byte("9223372036854775807"), 20, `"9223372036854775807"`},
		{"float4_finite", []byte("3.14"), 700, `3.14`},
		{"float8_finite", []byte("2.718281828"), 701, `2.718281828`},
		{"float8_nan", []byte("NaN"), 701, `"NaN"`},
		{"float8_pos_inf", []byte("Infinity"), 701, `"Infinity"`},
		{"float8_pos_inf_short", []byte("+Inf"), 701, `"Infinity"`},
		{"float8_neg_inf", []byte("-Infinity"), 701, `"-Infinity"`},
		{"numeric_exact", []byte("12345678901234567890.123456789"), 1700, `"12345678901234567890.123456789"`},
		{"money_exact", []byte("$1,234.56"), 790, `"$1,234.56"`},
		{"uuid_lowercase", []byte("550E8400-E29B-41D4-A716-446655440000"), 2950, `"550e8400-e29b-41d4-a716-446655440000"`},
		{"timestamptz_short_tz", []byte("2026-12-19 01:55:12.345678+03"), 1184, `"2026-12-19T01:55:12.345678+03:00"`},
		{"timestamptz_utc", []byte("2026-12-19 01:55:12+00"), 1184, `"2026-12-19T01:55:12+00:00"`},
		{"timestamptz_full_tz", []byte("2026-12-19 01:55:12.12-05:30"), 1184, `"2026-12-19T01:55:12.12-05:30"`},
		{"timestamptz_infinity", []byte("infinity"), 1184, `"infinity"`},
		{"timestamptz_bc", []byte("0001-01-01 00:00:00+00 BC"), 1184, `"0001-01-01 00:00:00+00 BC"`},
		{"timestamp", []byte("2026-12-19 01:55:12.345678"), 1114, `"2026-12-19 01:55:12.345678"`},
		{"date", []byte("2026-12-19"), 1082, `"2026-12-19"`},
		{"time", []byte("01:55:12.345678"), 1083, `"01:55:12.345678"`},
		{"timetz", []byte("01:55:12+03"), 1266, `"01:55:12+03"`},
		{"interval", []byte("1 year 2 mons 3 days 04:05:06"), 1186, `"1 year 2 mons 3 days 04:05:06"`},
		{"json_object", []byte(`{"a":1,"big":9223372036854775807}`), 114, `{"a":1,"big":9223372036854775807}`},
		{"jsonb_object", []byte(`{"a": 1}`), 3802, `{"a":1}`},
		{"jsonb_sql_null", nil, 3802, `null`},
		{"jsonb_literal_null", []byte("null"), 3802, `"null"`},
		{"json_literal_null", []byte(" null "), 114, `"null"`},
		{"bytea_hex", []byte(`\xDEADBEEF`), 17, `"\\xdeadbeef"`},
		{"bytea_empty", []byte(`\x`), 17, `"\\x"`},
		{"bytea_escape_fallback", []byte(`\336\255\276\357`), 17, `"\\xdeadbeef"`},
		{"inet_string", []byte("192.168.1.1/24"), 869, `"192.168.1.1/24"`},
		{"custom_enum_fallback", []byte("active"), 99999, `"active"`},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := ConvertValue(tc.raw, typeInfo(tc.oid), BuiltinTypeLookup)
			encoded := mustMarshal(t, got)
			if encoded != tc.want {
				t.Errorf("got JSON %s, want %s", encoded, tc.want)
			}
		})
	}
}

func TestConvertValueArrays(t *testing.T) {
	tests := []struct {
		name string
		raw  []byte
		oid  uint32
		want string
	}{
		{"text_null_empty_label_quoted_null", []byte(`{NULL,"",etiket,"NULL"}`), 1009, `[null,"","etiket","NULL"]`},
		{"text_escapes", []byte(`{"a,b","c\"d","e\\f"}`), 1009, `["a,b","c\"d","e\\f"]`},
		{"text_empty_array", []byte(`{}`), 1009, `[]`},
		{"text_nested_empty", []byte(`{{}}`), 1009, `[[]]`},
		{"int4_array", []byte(`{1,2,3,NULL}`), 1007, `[1,2,3,null]`},
		{"int4_multidim", []byte(`{{1,2},{3,NULL}}`), 1007, `[[1,2],[3,null]]`},
		{"int4_explicit_dims", []byte(`[1:3]={10,20,30}`), 1007, `[10,20,30]`},
		{"int8_safe_and_unsafe", []byte(`{42,9223372036854775807,NULL}`), 1016, `[42,"9223372036854775807",null]`},
		{"numeric_array", []byte(`{1.23,99999999999999999999.0001,NULL}`), 1231, `["1.23","99999999999999999999.0001",null]`},
		{"jsonb_array_with_sql_and_literal_null", []byte(`{"{\"a\":1}",NULL,"null"}`), 3807, `[{"a":1},null,"null"]`},
		{"bytea_array", []byte(`{"\\xdead",NULL,"\\x"}`), 1001, `["\\xdead",null,"\\x"]`},
		{"bool_array", []byte(`{t,f,NULL}`), 1000, `[true,false,null]`},
		{"box_semicolon_delim", []byte(`{(1,1),(0,0);(2,2),(0,0)}`), 1020, `["(1,1),(0,0)","(2,2),(0,0)"]`},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := ConvertValue(tc.raw, typeInfo(tc.oid), BuiltinTypeLookup)
			encoded := mustMarshal(t, got)
			if encoded != tc.want {
				t.Errorf("got JSON %s, want %s", encoded, tc.want)
			}
		})
	}
}

func TestConvertValueJSONRawMessageCopiesBuffer(t *testing.T) {
	buf := []byte(`{"k":1}`)
	got := ConvertValue(buf, typeInfo(3802), BuiltinTypeLookup)
	// Mutate source buffer simulating pgx RawValues reuse on next row.
	copy(buf, `{"k":9}`)
	if encoded := mustMarshal(t, got); encoded != `{"k":1}` {
		t.Fatalf("expected immutable copy {\"k\":1}, got %s", encoded)
	}
}

func TestTypeCacheCustomType(t *testing.T) {
	cache := NewTypeCache()
	cache.Replace(map[uint32]TypeInfo{
		50001: {OID: 50001, Name: "mood", Category: 'E', Delim: ','},
		50002: {OID: 50002, Name: "_mood", Category: 'A', ElemOID: 50001, Delim: ','},
	})
	ti, ok := cache.Lookup(50002)
	if !ok {
		t.Fatal("expected custom array type 50002 in cache")
	}
	got := ConvertValue([]byte(`{happy,NULL,sad}`), ti, cache.Lookup)
	if encoded := mustMarshal(t, got); encoded != `["happy",null,"sad"]` {
		t.Fatalf("got %s, want [\"happy\",null,\"sad\"]", encoded)
	}
}
