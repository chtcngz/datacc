// Package xlsx writes a table as an Excel file, row by row.
package xlsx

import (
	"archive/zip"
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf16"
)

// ContentType is the media type of the file.
const ContentType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"

// What a sheet of Excel holds at most.
const (
	MaxRows     = 1 << 20
	MaxColumns  = 1 << 14
	maxCellText = 32767 // UTF-16 units
)

// Column is a column of the table. Type is the name of its PostgreSQL type.
type Column struct {
	Name string `json:"name"`
	Type string `json:"type"`
}

// Writer writes the one sheet of a file. Close completes the file.
type Writer struct {
	zip   *zip.Writer
	sheet *bufio.Writer
	cols  []Column
	refs  []string // the columns' letters
	row   int
	// Cut counts the texts that were too long for a cell.
	Cut int
}

// The styles of cells, by their place in cellXfs.
const (
	styleHeader   = 1
	styleDate     = 2
	styleDateTime = 3
	styleText     = 4
)

const xmlHead = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` + "\n"

const mainNS = `xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"`

var parts = []struct{ name, body string }{
	{"[Content_Types].xml", `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`},
	{"_rels/.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`},
	{"xl/workbook.xml", `<workbook ` + mainNS + ` xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Data" sheetId="1" r:id="rId1"/></sheets></workbook>`},
	{"xl/_rels/workbook.xml.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`},
	{"xl/styles.xml", `<styleSheet ` + mainNS + `><numFmts count="2"><numFmt numFmtId="164" formatCode="yyyy\-mm\-dd"/><numFmt numFmtId="165" formatCode="yyyy\-mm\-dd\ hh:mm:ss"/></numFmts>` +
		`<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>` +
		`<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>` +
		`<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
		`<cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/>` +
		`<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>` +
		`<xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`},
}

// NewWriter begins a file with the names of the columns as its first, fixed row.
func NewWriter(w io.Writer, cols []Column) (*Writer, error) {
	if len(cols) > MaxColumns {
		return nil, fmt.Errorf("a sheet of Excel holds at most %d columns", MaxColumns)
	}
	x := &Writer{zip: zip.NewWriter(w), cols: cols}
	for _, p := range parts {
		f, err := x.zip.Create(p.name)
		if err != nil {
			return nil, err
		}
		if _, err := io.WriteString(f, xmlHead+p.body); err != nil {
			return nil, err
		}
	}
	f, err := x.zip.Create("xl/worksheets/sheet1.xml")
	if err != nil {
		return nil, err
	}
	x.sheet = bufio.NewWriter(f)
	x.sheet.WriteString(xmlHead + `<worksheet ` + mainNS + `><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`)
	if len(cols) > 0 {
		x.sheet.WriteString("<cols>")
		for i, c := range cols {
			fmt.Fprintf(x.sheet, `<col min="%d" max="%d" width="%d" customWidth="1"/>`, i+1, i+1, width(c))
		}
		x.sheet.WriteString("</cols>")
	}
	x.sheet.WriteString("<sheetData>")
	x.row = 1
	x.sheet.WriteString(`<row r="1">`)
	for i, c := range cols {
		x.refs = append(x.refs, letters(i))
		x.text(i, styleHeader, c.Name)
	}
	_, err = x.sheet.WriteString("</row>")
	return x, err
}

// Row writes a row. A value is nil (an empty cell), or as JSON or the database conversion gives it.
func (x *Writer) Row(cells []any) error {
	if x.row >= MaxRows {
		return fmt.Errorf("a sheet of Excel holds at most %d rows", MaxRows)
	}
	if len(cells) > len(x.cols) {
		return errors.New("a row has more cells than there are columns")
	}
	x.row++
	fmt.Fprintf(x.sheet, `<row r="%d">`, x.row)
	for i, v := range cells {
		x.cell(i, v)
	}
	// The buffer keeps the first error of all the writes.
	_, err := x.sheet.WriteString("</row>")
	return err
}

// Close completes the file.
func (x *Writer) Close() error {
	x.sheet.WriteString("</sheetData></worksheet>")
	if err := x.sheet.Flush(); err != nil {
		return err
	}
	return x.zip.Close()
}

func (x *Writer) cell(i int, v any) {
	switch v := v.(type) {
	case nil:
	case bool:
		n := "0"
		if v {
			n = "1"
		}
		fmt.Fprintf(x.sheet, `<c r="%s%d" t="b"><v>%s</v></c>`, x.refs[i], x.row, n)
	case string:
		x.typed(i, v)
	case json.Number:
		x.typed(i, v.String())
	case float64:
		x.typed(i, strconv.FormatFloat(v, 'g', -1, 64))
	case int64:
		x.typed(i, strconv.FormatInt(v, 10))
	default:
		// The text of a JSON value, with its signs < > & as they are.
		var b strings.Builder
		enc := json.NewEncoder(&b)
		enc.SetEscapeHTML(false)
		if enc.Encode(v) != nil {
			fmt.Fprint(&b, v)
		}
		x.text(i, 0, strings.TrimSpace(b.String()))
	}
}

// typed writes numbers and dates as such, unless Excel would change them.
func (x *Writer) typed(i int, s string) {
	switch t := strings.ToLower(x.cols[i].Type); {
	case isNumeric(t):
		// A float is a number of Excel's own kind, however many digits it has.
		if exactNumber(s) || strings.HasPrefix(t, "float") && plainNumber.MatchString(s) {
			fmt.Fprintf(x.sheet, `<c r="%s%d"><v>%s</v></c>`, x.refs[i], x.row, s)
			return
		}
	case t == "date":
		if n, ok := serial("2006-01-02", s); ok {
			fmt.Fprintf(x.sheet, `<c r="%s%d" s="%d"><v>%s</v></c>`, x.refs[i], x.row, styleDate, n)
			return
		}
	case t == "timestamp":
		// One with a time zone stays a text: a cell of Excel has none.
		if n, ok := serial("2006-01-02 15:04:05", strings.Replace(s, "T", " ", 1)); ok {
			fmt.Fprintf(x.sheet, `<c r="%s%d" s="%d"><v>%s</v></c>`, x.refs[i], x.row, styleDateTime, n)
			return
		}
	}
	style := 0
	if plainNumber.MatchString(s) {
		// "00123" and the like stay what they are when the cell is edited.
		style = styleText
	}
	x.text(i, style, s)
}

func isNumeric(t string) bool {
	switch t {
	case "int2", "int4", "int8", "oid", "numeric", "decimal", "float4", "float8":
		return true
	}
	return false
}

var plainNumber = regexp.MustCompile(`^-?\d+(\.\d+)?([eE][+-]?\d+)?$`)

// exactNumber: Excel keeps 15 digits of a number.
func exactNumber(s string) bool {
	if !plainNumber.MatchString(s) {
		return false
	}
	if n, err := strconv.ParseFloat(s, 64); err != nil || n > 9e307 || n < -9e307 {
		return false
	}
	mantissa, _, _ := strings.Cut(strings.ToLower(s), "e")
	digits := strings.TrimLeft(strings.NewReplacer("-", "", ".", "").Replace(mantissa), "0")
	return len(strings.TrimRight(digits, "0")) <= 15
}

var (
	firstDay = time.Date(1899, 12, 30, 0, 0, 0, 0, time.UTC)
	// Before it Excel counts a 29 February 1900 that never was.
	firstDate = time.Date(1900, 3, 1, 0, 0, 0, 0, time.UTC)
	lastDate  = time.Date(10000, 1, 1, 0, 0, 0, 0, time.UTC)
)

// serial is a time as Excel counts it, in days.
func serial(layout, s string) (string, bool) {
	t, err := time.Parse(layout, s)
	if err != nil || t.Before(firstDate) || !t.Before(lastDate) {
		return "", false
	}
	seconds := t.Unix() - firstDay.Unix()
	days, rest := seconds/86400, float64(seconds%86400)+float64(t.Nanosecond())/1e9
	return strconv.FormatFloat(float64(days)+rest/86400, 'f', -1, 64), true
}

func (x *Writer) text(i, style int, s string) {
	fmt.Fprintf(x.sheet, `<c r="%s%d"`, x.refs[i], x.row)
	if style > 0 {
		fmt.Fprintf(x.sheet, ` s="%d"`, style)
	}
	x.sheet.WriteString(` t="inlineStr"><is><t xml:space="preserve">`)
	if short, cut := shorten(s); cut {
		s = short
		x.Cut++
	}
	writeEscaped(x.sheet, s)
	x.sheet.WriteString(`</t></is></c>`)
}

func shorten(s string) (string, bool) {
	if len(s) <= maxCellText {
		return s, false
	}
	units := 0
	for i, r := range s {
		units += max(1, utf16.RuneLen(r))
		if units > maxCellText {
			return s[:i], true
		}
	}
	return s, false
}

// escaped is how the format writes a character that XML has no place for.
var escaped = regexp.MustCompile(`^_x[0-9A-Fa-f]{4}_`)

func writeEscaped(w *bufio.Writer, s string) {
	for i, r := range s {
		switch {
		case r == '&':
			w.WriteString("&amp;")
		case r == '<':
			w.WriteString("&lt;")
		case r == '>':
			w.WriteString("&gt;")
		case r == '\t' || r == '\n':
			w.WriteRune(r)
		case r < 0x20 || r == 0xFFFE || r == 0xFFFF:
			fmt.Fprintf(w, "_x%04X_", r)
		case r == '_' && escaped.MatchString(s[i:]):
			w.WriteString("_x005F_")
		default:
			w.WriteRune(r)
		}
	}
}

// letters is the name of a column: A, B, … Z, AA.
func letters(i int) string {
	name := ""
	for i++; i > 0; i = (i - 1) / 26 {
		name = string(rune('A'+(i-1)%26)) + name
	}
	return name
}

func width(c Column) int {
	w := 14
	switch strings.ToLower(c.Type) {
	case "text", "varchar", "json", "jsonb", "timestamptz":
		w = 32
	case "uuid":
		w = 38
	case "timestamp":
		w = 20
	}
	return min(60, max(w, len([]rune(c.Name))+3))
}
