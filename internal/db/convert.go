package db

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"math"
	"strconv"
	"strings"
	"sync"
)

// TypeLookup returns TypeInfo for a given PostgreSQL OID.
type TypeLookup func(oid uint32) (TypeInfo, bool)

// builtinTypes provides zero-latency metadata for standard PostgreSQL OIDs.
var builtinTypes = map[uint32]TypeInfo{
	16:   {OID: 16, Name: "bool", Category: 'B', Delim: ','},
	17:   {OID: 17, Name: "bytea", Category: 'U', Delim: ','},
	18:   {OID: 18, Name: "char", Category: 'S', Delim: ','},
	19:   {OID: 19, Name: "name", Category: 'S', Delim: ','},
	20:   {OID: 20, Name: "int8", Category: 'N', Delim: ','},
	21:   {OID: 21, Name: "int2", Category: 'N', Delim: ','},
	23:   {OID: 23, Name: "int4", Category: 'N', Delim: ','},
	25:   {OID: 25, Name: "text", Category: 'S', Delim: ','},
	26:   {OID: 26, Name: "oid", Category: 'N', Delim: ','},
	114:  {OID: 114, Name: "json", Category: 'U', Delim: ','},
	142:  {OID: 142, Name: "xml", Category: 'U', Delim: ','},
	143:  {OID: 143, Name: "_xml", Category: 'A', ElemOID: 142, Delim: ','},
	199:  {OID: 199, Name: "_json", Category: 'A', ElemOID: 114, Delim: ','},
	600:  {OID: 600, Name: "point", Category: 'G', Delim: ','},
	601:  {OID: 601, Name: "lseg", Category: 'G', Delim: ','},
	602:  {OID: 602, Name: "path", Category: 'G', Delim: ','},
	603:  {OID: 603, Name: "box", Category: 'G', Delim: ';'},
	604:  {OID: 604, Name: "polygon", Category: 'G', Delim: ','},
	628:  {OID: 628, Name: "line", Category: 'G', Delim: ','},
	650:  {OID: 650, Name: "cidr", Category: 'I', Delim: ','},
	651:  {OID: 651, Name: "_cidr", Category: 'A', ElemOID: 650, Delim: ','},
	700:  {OID: 700, Name: "float4", Category: 'N', Delim: ','},
	701:  {OID: 701, Name: "float8", Category: 'N', Delim: ','},
	718:  {OID: 718, Name: "circle", Category: 'G', Delim: ','},
	774:  {OID: 774, Name: "macaddr8", Category: 'U', Delim: ','},
	790:  {OID: 790, Name: "money", Category: 'N', Delim: ','},
	791:  {OID: 791, Name: "_money", Category: 'A', ElemOID: 790, Delim: ','},
	829:  {OID: 829, Name: "macaddr", Category: 'U', Delim: ','},
	869:  {OID: 869, Name: "inet", Category: 'I', Delim: ','},
	1000: {OID: 1000, Name: "_bool", Category: 'A', ElemOID: 16, Delim: ','},
	1001: {OID: 1001, Name: "_bytea", Category: 'A', ElemOID: 17, Delim: ','},
	1002: {OID: 1002, Name: "_char", Category: 'A', ElemOID: 18, Delim: ','},
	1003: {OID: 1003, Name: "_name", Category: 'A', ElemOID: 19, Delim: ','},
	1005: {OID: 1005, Name: "_int2", Category: 'A', ElemOID: 21, Delim: ','},
	1007: {OID: 1007, Name: "_int4", Category: 'A', ElemOID: 23, Delim: ','},
	1009: {OID: 1009, Name: "_text", Category: 'A', ElemOID: 25, Delim: ','},
	1014: {OID: 1014, Name: "_bpchar", Category: 'A', ElemOID: 1042, Delim: ','},
	1015: {OID: 1015, Name: "_varchar", Category: 'A', ElemOID: 1043, Delim: ','},
	1016: {OID: 1016, Name: "_int8", Category: 'A', ElemOID: 20, Delim: ','},
	1020: {OID: 1020, Name: "_box", Category: 'A', ElemOID: 603, Delim: ';'},
	1021: {OID: 1021, Name: "_float4", Category: 'A', ElemOID: 700, Delim: ','},
	1022: {OID: 1022, Name: "_float8", Category: 'A', ElemOID: 701, Delim: ','},
	1028: {OID: 1028, Name: "_oid", Category: 'A', ElemOID: 26, Delim: ','},
	1040: {OID: 1040, Name: "_macaddr", Category: 'A', ElemOID: 829, Delim: ','},
	1041: {OID: 1041, Name: "_inet", Category: 'A', ElemOID: 869, Delim: ','},
	1042: {OID: 1042, Name: "bpchar", Category: 'S', Delim: ','},
	1043: {OID: 1043, Name: "varchar", Category: 'S', Delim: ','},
	1082: {OID: 1082, Name: "date", Category: 'D', Delim: ','},
	1083: {OID: 1083, Name: "time", Category: 'D', Delim: ','},
	1114: {OID: 1114, Name: "timestamp", Category: 'D', Delim: ','},
	1115: {OID: 1115, Name: "_timestamp", Category: 'A', ElemOID: 1114, Delim: ','},
	1182: {OID: 1182, Name: "_date", Category: 'A', ElemOID: 1082, Delim: ','},
	1183: {OID: 1183, Name: "_time", Category: 'A', ElemOID: 1083, Delim: ','},
	1184: {OID: 1184, Name: "timestamptz", Category: 'D', Delim: ','},
	1185: {OID: 1185, Name: "_timestamptz", Category: 'A', ElemOID: 1184, Delim: ','},
	1186: {OID: 1186, Name: "interval", Category: 'T', Delim: ','},
	1187: {OID: 1187, Name: "_interval", Category: 'A', ElemOID: 1186, Delim: ','},
	1231: {OID: 1231, Name: "_numeric", Category: 'A', ElemOID: 1700, Delim: ','},
	1266: {OID: 1266, Name: "timetz", Category: 'D', Delim: ','},
	1270: {OID: 1270, Name: "_timetz", Category: 'A', ElemOID: 1266, Delim: ','},
	1560: {OID: 1560, Name: "bit", Category: 'V', Delim: ','},
	1562: {OID: 1562, Name: "varbit", Category: 'V', Delim: ','},
	1700: {OID: 1700, Name: "numeric", Category: 'N', Delim: ','},
	2950: {OID: 2950, Name: "uuid", Category: 'U', Delim: ','},
	2951: {OID: 2951, Name: "_uuid", Category: 'A', ElemOID: 2950, Delim: ','},
	3614: {OID: 3614, Name: "tsvector", Category: 'U', Delim: ','},
	3615: {OID: 3615, Name: "tsquery", Category: 'U', Delim: ','},
	3802: {OID: 3802, Name: "jsonb", Category: 'U', Delim: ','},
	3807: {OID: 3807, Name: "_jsonb", Category: 'A', ElemOID: 3802, Delim: ','},
}

// TypeCache stores pg_type metadata keyed by OID.
type TypeCache struct {
	mu    sync.RWMutex
	types map[uint32]TypeInfo
}

// NewTypeCache initializes a TypeCache pre-populated with built-in PostgreSQL OIDs.
func NewTypeCache() *TypeCache {
	m := make(map[uint32]TypeInfo, len(builtinTypes))
	for k, v := range builtinTypes {
		m[k] = v
	}
	return &TypeCache{types: m}
}

// Lookup returns TypeInfo for an OID.
func (tc *TypeCache) Lookup(oid uint32) (TypeInfo, bool) {
	tc.mu.RLock()
	ti, ok := tc.types[oid]
	tc.mu.RUnlock()
	return ti, ok
}

// Replace updates the cache with freshly loaded pg_type rows while keeping built-ins as fallback.
func (tc *TypeCache) Replace(entries map[uint32]TypeInfo) {
	next := make(map[uint32]TypeInfo, len(builtinTypes)+len(entries))
	for k, v := range builtinTypes {
		next[k] = v
	}
	for k, v := range entries {
		next[k] = v
	}
	tc.mu.Lock()
	tc.types = next
	tc.mu.Unlock()
}

// BuiltinTypeLookup looks up only standard PostgreSQL built-in OIDs.
func BuiltinTypeLookup(oid uint32) (TypeInfo, bool) {
	ti, ok := builtinTypes[oid]
	return ti, ok
}

// ConvertValue converts a PostgreSQL text-format raw byte slice into a lossless JSON-safe Go value
// strictly following SPEC.md Section 6.
func ConvertValue(raw []byte, ti TypeInfo, lookup TypeLookup) any {
	if raw == nil {
		return nil
	}
	return convertNonNull(raw, ti, lookup)
}

func convertNonNull(raw []byte, ti TypeInfo, lookup TypeLookup) any {
	// Handle PostgreSQL array types recursively.
	if ti.Category == 'A' && ti.ElemOID != 0 {
		elemTI := TypeInfo{OID: ti.ElemOID, Name: "unknown", Delim: ','}
		if lookup != nil {
			if found, ok := lookup(ti.ElemOID); ok {
				elemTI = found
			}
		}
		delim := ti.Delim
		if delim == 0 {
			delim = ','
		}
		if arr, ok := parsePGArray(raw, delim, elemTI, lookup); ok {
			return arr
		}
		return string(raw)
	}

	switch ti.OID {
	case 16: // bool
		return parseBool(raw)
	case 21, 23, 26: // int2, int4, oid
		return parseInt(raw)
	case 20: // int8
		return parseInt8(raw)
	case 700, 701: // float4, float8
		return parseFloat(raw)
	case 1700, 790: // numeric/decimal, money
		return string(raw)
	case 2950: // uuid
		return strings.ToLower(strings.TrimSpace(string(raw)))
	case 1184: // timestamptz
		return formatTimestamptz(string(raw))
	case 1114, 1082, 1083, 1266, 1186: // timestamp, date, time, timetz, interval
		return string(raw)
	case 114, 3802: // json, jsonb
		return parseJSONValue(raw)
	case 17: // bytea
		return formatBytea(raw)
	}

	// Fallback by typname when OID is unknown or from a different version/extension.
	switch ti.Name {
	case "bool":
		return parseBool(raw)
	case "int2", "int4", "oid":
		return parseInt(raw)
	case "int8":
		return parseInt8(raw)
	case "float4", "float8":
		return parseFloat(raw)
	case "numeric", "decimal", "money":
		return string(raw)
	case "uuid":
		return strings.ToLower(strings.TrimSpace(string(raw)))
	case "timestamptz":
		return formatTimestamptz(string(raw))
	case "json", "jsonb":
		return parseJSONValue(raw)
	case "bytea":
		return formatBytea(raw)
	default:
		// All other types (text, varchar, bpchar, timestamp, date, time, timetz,
		// interval, enum, inet, cidr, macaddr, xml, tsvector, domain, composite, etc.)
		return string(raw)
	}
}

func parseBool(raw []byte) any {
	s := string(raw)
	switch strings.ToLower(strings.TrimSpace(s)) {
	case "t", "true":
		return true
	case "f", "false":
		return false
	default:
		return s
	}
}

func parseInt(raw []byte) any {
	s := strings.TrimSpace(string(raw))
	v, err := strconv.ParseInt(s, 10, 64)
	if err != nil {
		return string(raw)
	}
	return v
}

func parseInt8(raw []byte) any {
	s := strings.TrimSpace(string(raw))
	v, err := strconv.ParseInt(s, 10, 64)
	if err != nil {
		return s
	}
	if v >= MinSafeInteger && v <= MaxSafeInteger {
		return v
	}
	return s
}

func parseFloat(raw []byte) any {
	s := strings.TrimSpace(string(raw))
	switch strings.ToLower(s) {
	case "nan":
		return "NaN"
	case "inf", "+inf", "infinity", "+infinity":
		return "Infinity"
	case "-inf", "-infinity":
		return "-Infinity"
	}
	f, err := strconv.ParseFloat(s, 64)
	if err != nil {
		return s
	}
	if math.IsNaN(f) {
		return "NaN"
	}
	if math.IsInf(f, 1) {
		return "Infinity"
	}
	if math.IsInf(f, -1) {
		return "-Infinity"
	}
	return f
}

func parseJSONValue(raw []byte) any {
	trimmed := bytes.TrimSpace(raw)
	// Per SPEC.md: JSONB literal 'null'::jsonb must return string "null",
	// so JSON null is reserved exclusively for SQL NULL.
	if bytes.Equal(trimmed, []byte("null")) {
		return "null"
	}
	if json.Valid(trimmed) {
		copied := make([]byte, len(trimmed))
		copy(copied, trimmed)
		return json.RawMessage(copied)
	}
	return string(raw)
}

func formatBytea(raw []byte) string {
	// PostgreSQL default hex output: \x followed by hex digits (empty bytea is "\x").
	if bytes.HasPrefix(raw, []byte(`\x`)) {
		return strings.ToLower(string(raw))
	}
	// Legacy escape format fallback -> convert to standard hex format.
	decoded := decodeByteaEscape(raw)
	return `\x` + hex.EncodeToString(decoded)
}

func decodeByteaEscape(raw []byte) []byte {
	out := make([]byte, 0, len(raw))
	for i := 0; i < len(raw); i++ {
		if raw[i] != '\\' || i+1 >= len(raw) {
			out = append(out, raw[i])
			continue
		}
		if raw[i+1] == '\\' {
			out = append(out, '\\')
			i++
			continue
		}
		if i+3 < len(raw) && isOctal(raw[i+1]) && isOctal(raw[i+2]) && isOctal(raw[i+3]) {
			val := (raw[i+1]-'0')*64 + (raw[i+2]-'0')*8 + (raw[i+3] - '0')
			out = append(out, val)
			i += 3
			continue
		}
		out = append(out, raw[i])
	}
	return out
}

func isOctal(b byte) bool {
	return b >= '0' && b <= '7'
}

// formatTimestamptz converts PostgreSQL text timestamptz strings into ISO-8601/RFC3339
// preserving microsecond precision (e.g. "2026-12-19 01:55:12.345678+03" ->
// "2026-12-19T01:55:12.345678+03:00").
func formatTimestamptz(s string) string {
	trimmed := strings.TrimSpace(s)
	lower := strings.ToLower(trimmed)
	if lower == "infinity" || lower == "-infinity" || strings.HasSuffix(trimmed, " BC") || strings.HasSuffix(trimmed, " AD") {
		return trimmed
	}
	// Expect "YYYY-MM-DD HH:MM:SS[.ffffff](+|-)HH[:MM[:SS]]"
	spaceIdx := strings.IndexByte(trimmed, ' ')
	if spaceIdx != 10 {
		return trimmed
	}
	datePart := trimmed[:spaceIdx]
	timeAndTZ := trimmed[spaceIdx+1:]

	// Find timezone sign after time portion (skip any leading positions).
	tzIdx := strings.LastIndexAny(timeAndTZ, "+-")
	if tzIdx <= 0 {
		return datePart + "T" + timeAndTZ
	}
	timePart := timeAndTZ[:tzIdx]
	sign := timeAndTZ[tzIdx : tzIdx+1]
	tzRest := timeAndTZ[tzIdx+1:]

	// Normalize +HH -> +HH:00 (and keep +HH:MM or +HH:MM:SS as is).
	if len(tzRest) == 2 && isDigit(tzRest[0]) && isDigit(tzRest[1]) {
		tzRest = tzRest + ":00"
	} else if len(tzRest) == 1 && isDigit(tzRest[0]) {
		tzRest = "0" + tzRest + ":00"
	}
	return datePart + "T" + timePart + sign + tzRest
}

func isDigit(b byte) bool {
	return b >= '0' && b <= '9'
}

// parsePGArray parses PostgreSQL text-format arrays (including multidimensional arrays,
// quoted strings, escaped quotes/backslashes, unquoted NULL vs quoted "NULL", and JSONB elements).
// Returns (result, true) on valid array syntax, or (nil, false) to safely fall back to string.
func parsePGArray(raw []byte, delim byte, elemTI TypeInfo, lookup TypeLookup) ([]any, bool) {
	s := string(raw)
	if len(s) == 0 {
		return nil, false
	}
	// Skip optional explicit dimension prefix, e.g. "[1:3]={a,b,c}".
	if s[0] == '[' {
		eqIdx := strings.IndexByte(s, '=')
		if eqIdx < 0 || eqIdx+1 >= len(s) {
			return nil, false
		}
		s = s[eqIdx+1:]
	}
	if len(s) < 2 || s[0] != '{' {
		return nil, false
	}

	p := arrayParser{
		s:      s,
		delim:  delim,
		elemTI: elemTI,
		lookup: lookup,
	}
	val, ok := p.parseDimension()
	if !ok {
		return nil, false
	}
	// Ensure no unexpected trailing bytes.
	if p.pos != len(p.s) {
		return nil, false
	}
	return val, true
}

type arrayParser struct {
	s      string
	pos    int
	delim  byte
	elemTI TypeInfo
	lookup TypeLookup
}

func (p *arrayParser) parseDimension() ([]any, bool) {
	if p.pos >= len(p.s) || p.s[p.pos] != '{' {
		return nil, false
	}
	p.pos++ // skip '{'

	result := make([]any, 0)
	if p.pos < len(p.s) && p.s[p.pos] == '}' {
		p.pos++ // empty array "{}"
		return result, true
	}

	for {
		if p.pos >= len(p.s) {
			return nil, false
		}
		if p.s[p.pos] == '{' {
			sub, ok := p.parseDimension()
			if !ok {
				return nil, false
			}
			result = append(result, sub)
		} else if p.s[p.pos] == '"' {
			elem, ok := p.parseQuotedElement()
			if !ok {
				return nil, false
			}
			// Quoted elements are never SQL NULL (even if content is "NULL").
			result = append(result, convertNonNull([]byte(elem), p.elemTI, p.lookup))
		} else {
			elem, ok := p.parseUnquotedElement()
			if !ok {
				return nil, false
			}
			if strings.EqualFold(elem, "NULL") {
				result = append(result, nil)
			} else {
				result = append(result, convertNonNull([]byte(elem), p.elemTI, p.lookup))
			}
		}

		if p.pos >= len(p.s) {
			return nil, false
		}
		if p.s[p.pos] == '}' {
			p.pos++
			return result, true
		}
		if p.s[p.pos] == p.delim {
			p.pos++
			continue
		}
		return nil, false
	}
}

func (p *arrayParser) parseQuotedElement() (string, bool) {
	p.pos++ // skip opening '"'
	var b strings.Builder
	for p.pos < len(p.s) {
		ch := p.s[p.pos]
		if ch == '\\' {
			if p.pos+1 >= len(p.s) {
				return "", false
			}
			p.pos++
			b.WriteByte(p.s[p.pos])
			p.pos++
			continue
		}
		if ch == '"' {
			p.pos++ // skip closing '"'
			return b.String(), true
		}
		b.WriteByte(ch)
		p.pos++
	}
	return "", false
}

func (p *arrayParser) parseUnquotedElement() (string, bool) {
	start := p.pos
	for p.pos < len(p.s) {
		ch := p.s[p.pos]
		if ch == p.delim || ch == '}' {
			return p.s[start:p.pos], true
		}
		p.pos++
	}
	return "", false
}
