package db

import (
	"encoding/json"
	"testing"
)

func TestQuoteIdent(t *testing.T) {
	if got := QuoteIdent(`users`); got != `"users"` {
		t.Fatalf("got %s", got)
	}
	if got := QuoteIdent(`my"table`); got != `"my""table"` {
		t.Fatalf("got %s", got)
	}
}

func TestEncodePGArrayLiteral(t *testing.T) {
	tests := []struct {
		name string
		in   []any
		del  byte
		elem string
		want string
	}{
		{"empty", []any{}, ',', "text", `{}`},
		{"null_empty_label_quoted_null", []any{nil, "", "etiket", "NULL"}, ',', "text", `{NULL,"","etiket","NULL"}`},
		{"escapes", []any{`a,b`, `c"d`, `e\f`}, ',', "text", `{"a,b","c\"d","e\\f"}`},
		{"multidim", []any{[]any{json.Number("1"), json.Number("2")}, []any{json.Number("3"), nil}}, ',', "int4", `{{"1","2"},{"3",NULL}}`},
		{"jsonb_elements", []any{map[string]any{"a": json.Number("1")}, nil, "null"}, ',', "jsonb", `{"{\"a\":1}",NULL,"null"}`},
		{"box_semicolon_delim", []any{"(1,1),(0,0)", "(2,2),(0,0)"}, ';', "box", `{"(1,1),(0,0)";"(2,2),(0,0)"}`},
		{"big_int8_number", []any{json.Number("9223372036854775807"), nil}, ',', "int8", `{"9223372036854775807",NULL}`},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := encodePGArrayLiteral(tc.in, tc.del, tc.elem); got != tc.want {
				t.Errorf("got %s, want %s", got, tc.want)
			}
		})
	}
}

func TestEncodeParamValue(t *testing.T) {
	textCol := mutateColMeta{Name: "t", TypeName: "text", TypeCategory: 'S'}
	jsonbCol := mutateColMeta{Name: "j", TypeName: "jsonb", TypeCategory: 'U'}
	arrCol := mutateColMeta{Name: "a", TypeName: "_text", TypeCategory: 'A', TypeDelim: ',', ElemTypeName: "text"}

	// NULL -> nil
	if got, err := encodeParamValue(nil, textCol); err != nil || got != nil {
		t.Fatalf("expected (nil, nil), got (%#v, %v)", got, err)
	}
	// Empty string "" stays "" (never nil!)
	if got, err := encodeParamValue("", textCol); err != nil || got != "" {
		t.Fatalf("expected (\"\", nil), got (%#v, %v)", got, err)
	}
	// json.Number preserved exactly
	if got, err := encodeParamValue(json.Number("9223372036854775807"), textCol); err != nil || got != "9223372036854775807" {
		t.Fatalf("expected exact number string, got (%#v, %v)", got, err)
	}
	// bool
	if got, err := encodeParamValue(true, textCol); err != nil || got != "true" {
		t.Fatalf("expected \"true\", got (%#v, %v)", got, err)
	}
	// JSONB object -> marshaled string
	if got, err := encodeParamValue(map[string]any{"x": json.Number("12345678901234567890")}, jsonbCol); err != nil || got != `{"x":12345678901234567890}` {
		t.Fatalf("unexpected jsonb encoding: (%#v, %v)", got, err)
	}
	// JSONB string literal "null" stays "null" (not SQL NULL)
	if got, err := encodeParamValue("null", jsonbCol); err != nil || got != "null" {
		t.Fatalf("expected jsonb literal \"null\", got (%#v, %v)", got, err)
	}
	// ARRAY from JSON slice
	if got, err := encodeParamValue([]any{nil, "", "ok"}, arrCol); err != nil || got != `{NULL,"","ok"}` {
		t.Fatalf("unexpected array encoding: (%#v, %v)", got, err)
	}
	// ARRAY from raw PG literal string
	if got, err := encodeParamValue(`{a,b}`, arrCol); err != nil || got != `{a,b}` {
		t.Fatalf("unexpected raw array passthrough: (%#v, %v)", got, err)
	}
	// ARRAY invalid object -> BadRequestError
	if _, err := encodeParamValue(map[string]any{"bad": true}, arrCol); err == nil {
		t.Fatal("expected error for object passed to array column")
	}
}

func TestBuildPKWhere(t *testing.T) {
	colMap := map[string]mutateColMeta{
		"tenant_id": {Name: "tenant_id", TypeName: "int4", TypeCategory: 'N'},
		"id":        {Name: "id", TypeName: "uuid", TypeCategory: 'U'},
	}
	pkCols := []string{"tenant_id", "id"}

	clause, args, err := buildPKWhere(map[string]any{"tenant_id": json.Number("7"), "id": "abc"}, pkCols, colMap, 3)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if clause != `"tenant_id" = $3 AND "id" = $4` {
		t.Fatalf("unexpected clause: %s", clause)
	}
	if len(args) != 2 || args[0] != "7" || args[1] != "abc" {
		t.Fatalf("unexpected args: %#v", args)
	}

	// Missing PK column
	if _, _, err := buildPKWhere(map[string]any{"tenant_id": "7"}, pkCols, colMap, 1); err == nil {
		t.Fatal("expected error for missing PK column")
	}
	// Extra unknown PK column
	if _, _, err := buildPKWhere(map[string]any{"tenant_id": "7", "id": "abc", "extra": "x"}, pkCols, colMap, 1); err == nil {
		t.Fatal("expected error for extra PK column")
	}
	// Null PK value
	if _, _, err := buildPKWhere(map[string]any{"tenant_id": "7", "id": nil}, pkCols, colMap, 1); err == nil {
		t.Fatal("expected error for null PK value")
	}
}

func TestEvaluateResultTableMeta(t *testing.T) {
	baseCat := &tableCatalogInfo{
		OID:        100,
		Schema:     "public",
		Name:       "users",
		RelKind:    'r',
		PrimaryKey: []string{"id"},
		PKAttNums:  []int16{1},
		Columns: []TableColumnMeta{
			{Name: "id", Type: "uuid", Nullable: false, HasDefault: true, IsPrimaryKey: true},
			{Name: "email", Type: "text", Nullable: false},
		},
	}

	// 1. Nil catalog (JOIN or expression-only query)
	if meta, ed := evaluateResultTableMeta([]fieldOrigin{{TableOID: 0}}, nil); meta != nil || ed[0] {
		t.Fatalf("expected (nil, [false]), got (%#v, %#v)", meta, ed)
	}

	// 2. View / matview / foreign table
	for _, kind := range []byte{'v', 'm', 'f'} {
		viewCat := *baseCat
		viewCat.RelKind = kind
		meta, ed := evaluateResultTableMeta([]fieldOrigin{{100, 1}, {100, 2}}, &viewCat)
		if meta == nil || meta.Editable || meta.ReadOnlyReason == nil || *meta.ReadOnlyReason != "Views and foreign tables are read-only" {
			t.Fatalf("kind %c: unexpected meta %#v", kind, meta)
		}
		if ed[0] || ed[1] {
			t.Fatalf("kind %c: expected non-editable columns", kind)
		}
	}

	// 3. Table with no PK
	noPKCat := *baseCat
	noPKCat.PrimaryKey = []string{}
	noPKCat.PKAttNums = []int16{}
	meta, _ := evaluateResultTableMeta([]fieldOrigin{{100, 1}}, &noPKCat)
	if meta.Editable || meta.ReadOnlyReason == nil || *meta.ReadOnlyReason != "Table has no primary key" {
		t.Fatalf("expected no-PK reason, got %#v", meta)
	}

	// 4. Missing PK column in result
	meta, ed := evaluateResultTableMeta([]fieldOrigin{{100, 2}}, baseCat)
	if meta.Editable || meta.ReadOnlyReason == nil || *meta.ReadOnlyReason != "Query result must include all primary key columns" {
		t.Fatalf("expected missing-PK reason, got %#v", meta)
	}
	if ed[0] {
		t.Fatal("expected column editable=false when PK missing")
	}

	// 5. Duplicate column in result
	meta, _ = evaluateResultTableMeta([]fieldOrigin{{100, 1}, {100, 1}, {100, 2}}, baseCat)
	if meta.Editable || meta.ReadOnlyReason == nil || *meta.ReadOnlyReason != "Query result must include all primary key columns" {
		t.Fatalf("expected duplicate-col read-only reason, got %#v", meta)
	}

	// 6. Editable table with computed column (TableOID == 0)
	meta, ed = evaluateResultTableMeta([]fieldOrigin{{100, 1}, {100, 2}, {0, 0}}, baseCat)
	if !meta.Editable || meta.ReadOnlyReason != nil {
		t.Fatalf("expected editable=true, got %#v", meta)
	}
	if !ed[0] || !ed[1] || ed[2] {
		t.Fatalf("expected [true true false], got %#v", ed)
	}
}
