package xlsx

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"encoding/xml"
	"flag"
	"io"
	"os"
	"strings"
	"testing"
)

var update = flag.Bool("update", false, "write the file that the web tests read back")

func write(t *testing.T, cols []Column, rows ...[]any) (*Writer, []byte) {
	t.Helper()
	var buf bytes.Buffer
	w, err := NewWriter(&buf, cols)
	if err != nil {
		t.Fatal(err)
	}
	for _, r := range rows {
		if err := w.Row(r); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	return w, buf.Bytes()
}

// sheetOf returns the XML of the sheet, once every part of the file is found to be XML.
func sheetOf(t *testing.T, file []byte) string {
	t.Helper()
	z, err := zip.NewReader(bytes.NewReader(file), int64(len(file)))
	if err != nil {
		t.Fatal(err)
	}
	sheet := ""
	for _, f := range z.File {
		r, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		body, err := io.ReadAll(r)
		if err != nil {
			t.Fatal(err)
		}
		dec := xml.NewDecoder(bytes.NewReader(body))
		for {
			if _, err := dec.Token(); err == io.EOF {
				break
			} else if err != nil {
				t.Fatalf("%s: %v", f.Name, err)
			}
		}
		if strings.HasPrefix(f.Name, "xl/worksheets/") {
			sheet = string(body)
		}
	}
	return sheet
}

func TestCells(t *testing.T) {
	cases := []struct {
		typ  string
		in   any
		want string
	}{
		{"int4", int64(42), `<c r="A2"><v>42</v></c>`},
		{"int4", json.Number("42"), `<c r="A2"><v>42</v></c>`},
		{"int8", "9007199254740993", `t="inlineStr"><is><t xml:space="preserve">9007199254740993<`},
		{"numeric", "12.5000", `<v>12.5000</v>`},
		{"numeric", "1234567890.123456789", `t="inlineStr"`},
		{"numeric", "NaN", `t="inlineStr"`},
		{"float8", 0.30000000000000004, `<v>0.30000000000000004</v>`},
		{"bool", true, `<c r="A2" t="b"><v>1</v></c>`},
		{"date", "2024-02-29", `s="2"><v>45351</v>`},
		{"date", "1899-12-31", `t="inlineStr"`},
		{"date", "infinity", `t="inlineStr"`},
		{"timestamp", "2026-12-26 12:00:00", `s="3"><v>46382.5</v>`},
		{"timestamptz", "2026-12-26T12:00:00+03:00", `t="inlineStr"`},
		{"text", "00123", `s="4" t="inlineStr"><is><t xml:space="preserve">00123<`},
		{"text", "=1+1", `t="inlineStr"><is><t xml:space="preserve">=1+1<`},
		{"text", "a<b>&\x01 _x0041_", `a&lt;b&gt;&amp;_x0001_ _x005F_x0041_<`},
		{"jsonb", json.RawMessage(`{"a": "<"}`), `>{"a":"&lt;"}<`},
		{"_text", []any{"x", nil}, `>["x",null]<`},
	}
	for _, c := range cases {
		_, file := write(t, []Column{{"c", c.typ}}, []any{c.in})
		if sheet := sheetOf(t, file); !strings.Contains(sheet, c.want) {
			t.Errorf("%s %v: no %s in %s", c.typ, c.in, c.want, sheet[strings.Index(sheet, `<row r="2"`):])
		}
	}
	if _, file := write(t, []Column{{"c", "text"}}, []any{nil}); !strings.Contains(sheetOf(t, file), `<row r="2"></row>`) {
		t.Error("NULL is not an empty cell")
	}
}

func TestLongTextIsCutAndCounted(t *testing.T) {
	w, file := write(t, []Column{{"c", "text"}}, []any{strings.Repeat("ğ", maxCellText)}, []any{strings.Repeat("😀", maxCellText)})
	if w.Cut != 1 {
		t.Errorf("Cut = %d, want 1", w.Cut)
	}
	if n := strings.Count(sheetOf(t, file), "😀"); n != maxCellText/2 {
		t.Errorf("%d characters are left, want %d", n, maxCellText/2)
	}
}

func TestLimits(t *testing.T) {
	if _, err := NewWriter(io.Discard, make([]Column, MaxColumns+1)); err == nil {
		t.Error("too many columns are taken")
	}
	w, _ := NewWriter(io.Discard, []Column{{"c", "text"}})
	if err := w.Row([]any{"a", "b"}); err == nil {
		t.Error("a row wider than the table is taken")
	}
	w.row = MaxRows
	if err := w.Row([]any{"a"}); err == nil {
		t.Error("too many rows are taken")
	}
}

func TestLetters(t *testing.T) {
	for i, want := range map[int]string{0: "A", 25: "Z", 26: "AA", 701: "ZZ", 702: "AAA", MaxColumns - 1: "XFD"} {
		if got := letters(i); got != want {
			t.Errorf("letters(%d) = %s, want %s", i, got, want)
		}
	}
}

// TestReadBackFixture keeps the file that web/tests/xlsxFile.test.ts reads back the same as what is
// written now. -update writes it.
func TestReadBackFixture(t *testing.T) {
	const path = "../../web/tests/testdata/written.xlsx"
	_, file := write(t, []Column{
		{"id", "int4"}, {"big", "int8"}, {"amount", "numeric"}, {"born", "date"}, {"seen", "timestamp"},
		{"zoned", "timestamptz"}, {"ok", "bool"}, {"note", "text"}, {"data", "jsonb"},
	},
		[]any{int64(1), "9007199254740993", "12.5000", "1899-12-31", "2026-12-26 10:11:12.123456", "2026-12-26T10:11:12+03:00", true, "00123", json.RawMessage(`{"a": "<b> & c"}`)},
		[]any{int64(-2), nil, "-0.5", "2024-02-29", "2026-12-27 00:00:00", nil, false, "", nil},
		[]any{int64(3), nil, "1234567890.123456789", nil, nil, nil, nil, "=1+1 _x0041_ \x01\r\n\tğ😀", json.RawMessage(`[1,2]`)},
	)
	if *update {
		if err := os.WriteFile(path, file, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	old, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if sheetOf(t, old) != sheetOf(t, file) {
		t.Error("the sheet changed: run go test ./internal/xlsx -update, then the web tests")
	}
}
