// Package protoschema reads .proto text and writes Protobuf messages as JSON (ProtoJSON). It does what
// datacc needs of protocompile and google.golang.org/protobuf, which would add over 5 MB to the program:
// the messages, enums and field options that decide how bytes are read. Services, custom options and
// extensions are passed over; an extension's data then counts as an unknown field, which is an error.
package protoschema

import (
	"fmt"
	"math"
	"strconv"
	"strings"
	"unicode/utf8"
)

type kind int

const (
	kindNamed kind = iota // a message or an enum, not looked up yet
	kindDouble
	kindFloat
	kindInt32
	kindInt64
	kindUint32
	kindUint64
	kindSint32
	kindSint64
	kindFixed32
	kindFixed64
	kindSfixed32
	kindSfixed64
	kindBool
	kindString
	kindBytes
	kindMessage
	kindGroup // a message written between a start and an end tag
	kindEnum
)

var scalars = map[string]kind{
	"double": kindDouble, "float": kindFloat, "int32": kindInt32, "int64": kindInt64, "uint32": kindUint32,
	"uint64": kindUint64, "sint32": kindSint32, "sint64": kindSint64, "fixed32": kindFixed32, "fixed64": kindFixed64,
	"sfixed32": kindSfixed32, "sfixed64": kindSfixed64, "bool": kindBool, "string": kindString, "bytes": kindBytes,
}

// Message is a message type.
type Message struct {
	name     string // with its package
	nested   []*Message
	fields   []*field
	byNumber map[int32]*field
	byName   map[string]bool
	mapEntry bool
	features features
	required bool // it, not a message in it, has required fields
}

type enum struct {
	name   string
	names  map[int32]string
	values map[string]int32
	first  int32
}

type field struct {
	name, json string
	number     int32
	kind       kind
	typeName   string
	message    *Message
	enum       *enum
	repeated   bool
	required   bool
	presence   bool // set and unset differ from zero
	oneof      string
	features   features
}

// features are the ones of an edition that change how a message is read.
type features struct{ implicit, required, delimited bool }

func (f features) with(options map[string]string) features {
	switch options["features.field_presence"] {
	case "EXPLICIT":
		f.implicit, f.required = false, false
	case "IMPLICIT":
		f.implicit, f.required = true, false
	case "LEGACY_REQUIRED":
		f.implicit, f.required = false, true
	}
	switch options["features.message_encoding"] {
	case "DELIMITED":
		f.delimited = true
	case "LENGTH_PREFIXED":
		f.delimited = false
	}
	return f
}

type file struct {
	path     string
	syntax   string // proto2, proto3 or editions
	pkg      string
	imports  []string
	public   map[string]bool
	features features
	messages []*Message
	enums    []*enum
}

type token struct {
	text string
	kind byte // i: identifier, n: number, s: string, p: punctuation, 0: the end
	line int
}

type parser struct {
	path   string
	tokens []token
	at     int
	depth  int
}

// Nesting a schema may have. Its text comes from a registry.
const maxNesting = 64

func (p *parser) fail(format string, args ...any) {
	panic(fmt.Errorf("%s:%d: %s", p.path, p.peek().line, fmt.Sprintf(format, args...)))
}

func isLetter(c byte) bool { return c == '_' || c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' }
func isDigit(c byte) bool  { return c >= '0' && c <= '9' }

func tokenize(path, src string) ([]token, error) {
	if !utf8.ValidString(src) {
		return nil, fmt.Errorf("%s: not UTF-8", path)
	}
	var out []token
	line := 1
	src = strings.TrimPrefix(src, "\uFEFF")
	for i := 0; i < len(src); {
		c := src[i]
		switch {
		case c == '\n':
			line++
			i++
		case c == ' ' || c == '\t' || c == '\r' || c == '\f' || c == '\v':
			i++
		case strings.HasPrefix(src[i:], "//"):
			for i < len(src) && src[i] != '\n' {
				i++
			}
		case strings.HasPrefix(src[i:], "/*"):
			end := strings.Index(src[i+2:], "*/")
			if end < 0 {
				return nil, fmt.Errorf("%s:%d: comment without an end", path, line)
			}
			line += strings.Count(src[i:i+end+4], "\n")
			i += end + 4
		case isLetter(c):
			start := i
			for i < len(src) && (isLetter(src[i]) || isDigit(src[i])) {
				i++
			}
			out = append(out, token{src[start:i], 'i', line})
		case isDigit(c) || c == '.' && i+1 < len(src) && isDigit(src[i+1]):
			start := i
			for i < len(src) && (isLetter(src[i]) || isDigit(src[i]) || src[i] == '.' || (src[i] == '+' || src[i] == '-') && (src[i-1] == 'e' || src[i-1] == 'E') && !strings.HasPrefix(src[start:], "0x")) {
				i++
			}
			out = append(out, token{src[start:i], 'n', line})
		case c == '"' || c == '\'':
			start := i
			for i++; i < len(src) && src[i] != c; i++ {
				if src[i] == '\n' {
					return nil, fmt.Errorf("%s:%d: text without an end", path, line)
				}
				if src[i] == '\\' {
					i++
				}
			}
			if i >= len(src) {
				return nil, fmt.Errorf("%s:%d: text without an end", path, line)
			}
			i++
			out = append(out, token{src[start:i], 's', line})
		case strings.IndexByte("{}[]()<>;=,.-+:/", c) >= 0:
			out = append(out, token{src[i : i+1], 'p', line})
			i++
		default:
			return nil, fmt.Errorf("%s:%d: unexpected %q", path, line, c)
		}
	}
	return append(out, token{"", 0, line}), nil
}

func (p *parser) peek() token { return p.tokens[p.at] }
func (p *parser) next() token {
	t := p.tokens[p.at]
	if t.kind != 0 {
		p.at++
	}
	return t
}
func (p *parser) is(text string) bool { t := p.peek(); return t.kind != 's' && t.text == text }
func (p *parser) accept(text string) bool {
	if t := p.peek(); t.kind != 0 && t.kind != 's' && t.text == text {
		p.at++
		return true
	}
	return false
}
func (p *parser) expect(text string) {
	if !p.accept(text) {
		p.fail("expected %q, found %q", text, p.peek().text)
	}
}
func (p *parser) ident() string {
	t := p.next()
	if t.kind != 'i' {
		p.fail("expected a name, found %q", t.text)
	}
	return t.text
}

// fullIdent is a name with dots, and one in front where the name is a complete one.
func (p *parser) fullIdent() string {
	var b strings.Builder
	if p.accept(".") {
		b.WriteByte('.')
	}
	b.WriteString(p.ident())
	for p.accept(".") {
		b.WriteByte('.')
		b.WriteString(p.ident())
	}
	return b.String()
}

func (p *parser) text() string {
	if p.peek().kind != 's' {
		p.fail("expected text, found %q", p.peek().text)
	}
	var b strings.Builder
	for p.peek().kind == 's' {
		raw := p.next().text
		s, err := unquote(raw[1 : len(raw)-1])
		if err != nil {
			p.fail("%v", err)
		}
		b.WriteString(s)
	}
	return b.String()
}

// unquote reads the escapes of names and paths. Default values, where the rarer ones are, are not used.
func unquote(s string) (string, error) {
	if !strings.Contains(s, `\`) {
		return s, nil
	}
	out, err := strconv.Unquote(`"` + strings.NewReplacer(`\'`, `'`, `\"`, `\"`, `\?`, `?`, `"`, `\"`, `\\`, `\\`).Replace(s) + `"`)
	if err != nil {
		return "", fmt.Errorf("unsupported escape in %q", s)
	}
	return out, nil
}

func (p *parser) integer() int64 {
	minus := p.accept("-")
	t := p.next()
	n, err := strconv.ParseUint(t.text, 0, 64)
	if t.kind != 'n' || strings.ContainsAny(t.text, "_") || err != nil || n > math.MaxInt64 {
		p.fail("expected a whole number, found %q", t.text)
	}
	if minus {
		return -int64(n)
	}
	return int64(n)
}

// skipBlock passes over what stands between a bracket just read and its end.
func (p *parser) skipBlock() {
	for open := 1; open > 0; {
		t := p.next()
		if t.kind == 0 {
			p.fail("a bracket has no end")
		}
		if t.kind == 'p' {
			switch t.text {
			case "{", "[", "(":
				open++
			case "}", "]", ")":
				open--
			}
		}
	}
}

func (p *parser) skipStatement() {
	for {
		t := p.next()
		switch {
		case t.kind == 0:
			p.fail("a statement has no end")
		case t.kind != 'p':
		case t.text == ";":
			return
		case t.text == "{" || t.text == "[" || t.text == "(":
			p.skipBlock()
		}
	}
}

// option reads name = value into the options. A value of more than one word is of no use here.
func (p *parser) option(into map[string]string) {
	var name strings.Builder
	for !p.is("=") {
		t := p.next()
		if t.kind == 0 || t.text == ";" || t.text == "]" {
			p.fail("an option has no value")
		}
		if t.text == "(" {
			name.WriteByte('(')
			for !p.is(")") {
				if p.peek().kind == 0 {
					p.fail("a bracket has no end")
				}
				name.WriteString(p.next().text)
			}
			continue
		}
		name.WriteString(t.text)
	}
	p.expect("=")
	switch {
	case p.accept("{"):
		// features = { field_presence: IMPLICIT }
		start := p.at
		p.skipBlock()
		if name.String() == "features" {
			for i := start; i+2 < p.at; i++ {
				if p.tokens[i].kind == 'i' && p.tokens[i+1].text == ":" {
					into["features."+p.tokens[i].text] = p.tokens[i+2].text
				}
			}
		}
	case p.peek().kind == 's':
		into[name.String()] = p.text()
	default:
		p.accept("-")
		if t := p.next(); t.kind == 'i' || t.kind == 'n' {
			into[name.String()] = t.text
		} else {
			p.fail("an option has no value")
		}
	}
}

func (p *parser) fieldOptions() map[string]string {
	options := map[string]string{}
	if !p.accept("[") {
		return options
	}
	for {
		p.option(options)
		if p.accept("]") {
			return options
		}
		p.expect(",")
	}
}

func parseFile(path, src string) (f *file, err error) {
	tokens, err := tokenize(path, src)
	if err != nil {
		return nil, err
	}
	p := &parser{path: path, tokens: tokens}
	defer func() {
		if r := recover(); r != nil {
			failure, ok := r.(error)
			if !ok {
				panic(r)
			}
			f, err = nil, failure
		}
	}()
	f = &file{path: path, syntax: "proto2", public: map[string]bool{}}
	if p.is("syntax") || p.is("edition") {
		word := p.next().text
		p.expect("=")
		version := p.text()
		p.expect(";")
		switch {
		case word == "edition" && (version == "2023" || version == "2024"):
			f.syntax = "editions"
		case word == "syntax" && (version == "proto2" || version == "proto3"):
			f.syntax = version
		default:
			return nil, fmt.Errorf("%s: unsupported %s %q", path, word, version)
		}
	}
	f.features.implicit = f.syntax == "proto3"
	// A file's features hold for all of it, wherever they stand.
	options := map[string]string{}
	for start := p.at; p.peek().kind != 0; {
		if p.accept("option") {
			p.option(options)
			p.expect(";")
			continue
		}
		if t := p.next(); t.text == "{" && t.kind == 'p' {
			p.skipBlock()
		}
		if p.peek().kind == 0 {
			p.at = start
			break
		}
	}
	p.at = 0
	if f.syntax != "proto2" || p.is("syntax") {
		p.skipStatement()
	}
	f.features = f.features.with(options)
	for p.peek().kind != 0 {
		switch {
		case p.accept(";"):
		case p.accept("package"):
			f.pkg = p.fullIdent()
			p.expect(";")
		case p.accept("import"):
			public := p.accept("public")
			if !public && !p.accept("weak") {
				p.accept("option")
			}
			name := p.text()
			p.expect(";")
			f.imports = append(f.imports, name)
			f.public[name] = public
		case p.accept("option"):
			p.skipStatement()
		case p.is("message") || p.is("enum") || p.is("export") || p.is("local"):
			if f.syntax == "editions" && !p.accept("export") {
				p.accept("local")
			}
			if p.accept("enum") {
				f.enums = append(f.enums, p.enum(f, f.pkg))
				continue
			}
			p.expect("message")
			f.messages = append(f.messages, p.message(f, f.pkg, f.features, p.ident()))
		case p.accept("service"), p.accept("extend"):
			p.fullIdent()
			p.expect("{")
			p.skipBlock()
		default:
			p.fail("unexpected %q", p.peek().text)
		}
	}
	return f, nil
}

func join(scope, name string) string {
	if scope == "" {
		return name
	}
	return scope + "." + name
}

// message reads the body of a message, from its bracket on.
func (p *parser) message(f *file, scope string, inherited features, name string) *Message {
	if p.depth++; p.depth > maxNesting {
		p.fail("messages are nested too deeply")
	}
	defer func() { p.depth-- }()
	m := &Message{name: join(scope, name), byNumber: map[int32]*field{}, byName: map[string]bool{}, features: inherited}
	p.expect("{")
	// Its own features hold for fields before them too.
	start, options := p.at, map[string]string{}
	for !p.is("}") {
		if p.accept("option") {
			p.option(options)
			p.expect(";")
			continue
		}
		t := p.next()
		if t.kind == 0 {
			p.fail("message %s has no end", m.name)
		}
		if t.kind == 'p' && t.text == "{" {
			p.skipBlock()
		}
	}
	p.at = start
	m.features = m.features.with(options)
	for !p.accept("}") {
		switch {
		case p.accept(";"):
		case p.accept("option"):
			p.skipStatement()
		case p.startsType("message"):
			p.next()
			f.nest(m, p.message(f, m.name, m.features, p.ident()))
		case p.startsType("enum"):
			p.next()
			f.enums = append(f.enums, p.enum(f, m.name))
		case p.is("reserved") && p.tokens[p.at+1].text != "." && p.tokens[p.at+2].text != "=":
			p.skipStatement()
		case p.is("extensions") && p.tokens[p.at+1].kind == 'n':
			p.skipStatement()
		case p.is("extend") && p.extendsHere():
			p.next()
			p.fullIdent()
			p.expect("{")
			p.skipBlock()
		case p.is("oneof") && p.tokens[p.at+1].kind == 'i' && p.tokens[p.at+2].text == "{":
			p.next()
			group := p.ident()
			p.expect("{")
			for !p.accept("}") {
				switch {
				case p.accept(";"):
				case p.accept("option"):
					p.skipStatement()
				default:
					p.field(f, m, group)
				}
			}
		default:
			p.field(f, m, "")
		}
	}
	return m
}

// startsType tells a nested definition from a field whose type has that name.
func (p *parser) startsType(word string) bool {
	return p.is(word) && p.tokens[p.at+1].kind == 'i' && p.tokens[p.at+2].text == "{"
}

func (p *parser) extendsHere() bool {
	for i := p.at + 1; ; i++ {
		switch t := p.tokens[i]; {
		case t.kind == 'i' || t.text == ".":
		default:
			return t.text == "{"
		}
	}
}

func (f *file) nest(m, child *Message) { m.nested = append(m.nested, child) }

func (p *parser) field(f *file, m *Message, oneof string) {
	x := &field{oneof: oneof}
	label := ""
	if next := p.tokens[p.at+1]; oneof == "" && (next.kind == 'i' || next.text == ".") {
		for _, word := range []string{"optional", "required", "repeated"} {
			// "optional optional = 1;" is a field of a type with that name.
			if label == "" && p.is(word) && p.tokens[p.at+2].text != "=" {
				p.next()
				label = word
			}
		}
	}
	x.repeated = label == "repeated"
	var entry *Message
	switch {
	case p.is("map") && p.tokens[p.at+1].text == "<":
		p.next()
		p.next()
		if label != "" || oneof != "" {
			p.fail("a map takes no label and is in no oneof")
		}
		key, ok := scalars[p.ident()]
		if !ok || key == kindDouble || key == kindFloat || key == kindBytes {
			p.fail("a map's key is a whole number, a bool or a string")
		}
		p.expect(",")
		value := &field{name: "value", json: "value", number: 2}
		p.fieldType(value)
		p.expect(">")
		entry = &Message{mapEntry: true, features: features{implicit: true}, byNumber: map[int32]*field{}, byName: map[string]bool{}}
		entry.add(p, &field{name: "key", json: "key", number: 1, kind: key})
		entry.add(p, value)
		x.kind, x.message, x.repeated = kindMessage, entry, true
	case p.is("group") && p.tokens[p.at+2].text == "=":
		p.next()
		name := p.ident()
		x.name, x.kind = strings.ToLower(name), kindGroup
		p.expect("=")
		x.number = p.number()
		options := p.fieldOptions()
		x.message = p.message(f, m.name, m.features, name)
		f.nest(m, x.message)
		p.finish(f, m, x, label, options)
		return
	default:
		p.fieldType(x)
	}
	x.name = p.ident()
	p.expect("=")
	x.number = p.number()
	options := p.fieldOptions()
	p.expect(";")
	if entry != nil {
		entry.name = join(m.name, entryName(x.name))
		f.nest(m, entry)
	}
	p.finish(f, m, x, label, options)
}

func (p *parser) number() int32 {
	n := p.integer()
	if n < 1 || n > 1<<29-1 || n >= 19000 && n <= 19999 {
		p.fail("field number %d is not allowed", n)
	}
	return int32(n)
}

func (p *parser) fieldType(x *field) {
	x.typeName = p.fullIdent()
	if k, ok := scalars[x.typeName]; ok {
		x.kind, x.typeName = k, ""
	}
}

func (p *parser) finish(f *file, m *Message, x *field, label string, options map[string]string) {
	x.features = m.features.with(options)
	if x.json = options["json_name"]; x.json == "" {
		x.json = camel(x.name)
	}
	x.required = label == "required" || f.syntax == "editions" && x.features.required
	x.presence = !x.repeated && (x.oneof != "" || label != "" || !x.features.implicit)
	m.add(p, x)
}

func (m *Message) add(p *parser, x *field) {
	if m.byNumber[x.number] != nil || m.byName[x.name] {
		p.fail("%s has two fields %q or two with number %d", m.name, x.name, x.number)
	}
	m.byNumber[x.number], m.byName[x.name] = x, true
	m.fields = append(m.fields, x)
	m.required = m.required || x.required
}

func (p *parser) enum(f *file, scope string) *enum {
	e := &enum{name: join(scope, p.ident()), names: map[int32]string{}, values: map[string]int32{}}
	p.expect("{")
	for !p.accept("}") {
		switch {
		case p.accept(";"):
		case p.is("option") && p.tokens[p.at+1].text != "=":
			p.skipStatement()
		case p.is("reserved") && p.tokens[p.at+1].text != "=":
			p.skipStatement()
		default:
			name := p.ident()
			p.expect("=")
			n := p.integer()
			if n < math.MinInt32 || n > math.MaxInt32 {
				p.fail("enum value %d is too large", n)
			}
			p.fieldOptions()
			p.expect(";")
			if len(e.values) == 0 {
				e.first = int32(n)
			}
			e.values[name] = int32(n)
			if _, known := e.names[int32(n)]; !known {
				e.names[int32(n)] = name // of two names for a value the first one is written
			}
		}
	}
	if len(e.values) == 0 {
		p.fail("enum %s has no values", e.name)
	}
	return e
}

// camel is the JSON name protoc gives a field.
func camel(name string) string {
	var b strings.Builder
	up := false
	for i := 0; i < len(name); i++ {
		c := name[i]
		if c == '_' {
			up = true
			continue
		}
		if up && c >= 'a' && c <= 'z' {
			c -= 'a' - 'A'
		}
		up = false
		b.WriteByte(c)
	}
	return b.String()
}

func entryName(name string) string {
	var b strings.Builder
	up := true
	for i := 0; i < len(name); i++ {
		c := name[i]
		if c == '_' {
			up = true
			continue
		}
		if up && c >= 'a' && c <= 'z' {
			c -= 'a' - 'A'
		}
		up = false
		b.WriteByte(c)
	}
	return b.String() + "Entry"
}
