package redis

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"strconv"
	"strings"
)

// RESPKind identifies the type of a RESP2 protocol value.
type RESPKind int

const (
	RESPSimpleString RESPKind = iota
	RESPError
	RESPInteger
	RESPBulkString
	RESPArray
	RESPNull
)

// RESPValue represents a single decoded RESP2 frame.
type RESPValue struct {
	Kind   RESPKind
	Str    string
	Int    int64
	Array  []RESPValue
	IsNull bool
}

// writeCommand encodes a Redis command as a RESP2 array of bulk strings.
func writeCommand(w io.Writer, args ...string) error {
	var b strings.Builder
	b.WriteByte('*')
	b.WriteString(strconv.Itoa(len(args)))
	b.WriteString("\r\n")
	for _, arg := range args {
		b.WriteByte('$')
		b.WriteString(strconv.Itoa(len(arg)))
		b.WriteString("\r\n")
		b.WriteString(arg)
		b.WriteString("\r\n")
	}
	_, err := io.WriteString(w, b.String())
	return err
}

func readCRLFLine(r *bufio.Reader) (string, error) {
	line, err := r.ReadString('\n')
	if err != nil {
		return "", err
	}
	line = strings.TrimSuffix(line, "\n")
	line = strings.TrimSuffix(line, "\r")
	return line, nil
}

// maxReplyBytes caps the memory that a reply takes, about: a large value would otherwise take all
// there is. valueOverhead is what each value takes beside its text.
const (
	maxReplyBytes = 32 << 20
	valueOverhead = 80
)

// ReplyTooLargeError means that a reply was not read. The rest of it is still on the connection,
// which must be closed.
type ReplyTooLargeError struct{}

func (*ReplyTooLargeError) Error() string {
	return fmt.Sprintf("the reply is larger than %d MB and was not read. Ask for less, for example with SCAN, GETRANGE, LRANGE or HSCAN", maxReplyBytes>>20)
}

// readReply decodes a single RESP2 frame of limited size from r.
func readReply(r *bufio.Reader) (RESPValue, error) {
	left := maxReplyBytes
	return readFrame(r, &left)
}

func spend(left *int, n int) error {
	if n > *left {
		return &ReplyTooLargeError{}
	}
	*left -= n
	return nil
}

func readFrame(r *bufio.Reader, left *int) (RESPValue, error) {
	prefix, err := r.ReadByte()
	if err != nil {
		return RESPValue{}, err
	}
	line, err := readCRLFLine(r)
	if err != nil {
		return RESPValue{}, err
	}

	switch prefix {
	case '+':
		return RESPValue{Kind: RESPSimpleString, Str: line}, nil
	case '-':
		return RESPValue{Kind: RESPError, Str: line}, nil
	case ':':
		n, err := strconv.ParseInt(line, 10, 64)
		if err != nil {
			return RESPValue{}, fmt.Errorf("invalid RESP integer %q: %w", line, err)
		}
		return RESPValue{Kind: RESPInteger, Int: n}, nil
	case '$':
		length, err := strconv.Atoi(line)
		if err != nil {
			return RESPValue{}, fmt.Errorf("invalid RESP bulk length %q: %w", line, err)
		}
		if length < 0 {
			return RESPValue{Kind: RESPNull, IsNull: true}, nil
		}
		if err := spend(left, length); err != nil {
			return RESPValue{}, err
		}
		buf := make([]byte, length+2)
		if _, err := io.ReadFull(r, buf); err != nil {
			return RESPValue{}, err
		}
		if buf[length] != '\r' || buf[length+1] != '\n' {
			return RESPValue{}, errors.New("invalid RESP bulk terminator")
		}
		return RESPValue{Kind: RESPBulkString, Str: string(buf[:length])}, nil
	case '*':
		count, err := strconv.Atoi(line)
		if err != nil {
			return RESPValue{}, fmt.Errorf("invalid RESP array length %q: %w", line, err)
		}
		if count < 0 {
			return RESPValue{Kind: RESPNull, IsNull: true}, nil
		}
		if count > maxReplyBytes/valueOverhead {
			return RESPValue{}, &ReplyTooLargeError{}
		}
		if err := spend(left, count*valueOverhead); err != nil {
			return RESPValue{}, err
		}
		arr := make([]RESPValue, count)
		for i := 0; i < count; i++ {
			v, err := readFrame(r, left)
			if err != nil {
				return RESPValue{}, err
			}
			arr[i] = v
		}
		return RESPValue{Kind: RESPArray, Array: arr}, nil
	default:
		return RESPValue{}, fmt.Errorf("unexpected RESP prefix %q", prefix)
	}
}

// ParseCommandLine tokenizes a redis-cli style command string into arguments.
func ParseCommandLine(input string) ([]string, error) {
	var args []string
	var cur strings.Builder
	inToken := false
	quote := byte(0)

	for i := 0; i < len(input); i++ {
		ch := input[i]
		if quote != 0 {
			if ch == '\\' && quote == '"' && i+1 < len(input) {
				i++
				switch input[i] {
				case 'n':
					cur.WriteByte('\n')
				case 'r':
					cur.WriteByte('\r')
				case 't':
					cur.WriteByte('\t')
				case '\\':
					cur.WriteByte('\\')
				case '"':
					cur.WriteByte('"')
				default:
					cur.WriteByte('\\')
					cur.WriteByte(input[i])
				}
				continue
			}
			if ch == '\\' && quote == '\'' && i+1 < len(input) && (input[i+1] == '\'' || input[i+1] == '\\') {
				i++
				cur.WriteByte(input[i])
				continue
			}
			if ch == quote {
				quote = 0
				continue
			}
			cur.WriteByte(ch)
			continue
		}

		if ch == ' ' || ch == '\t' || ch == '\r' || ch == '\n' {
			if inToken {
				args = append(args, cur.String())
				cur.Reset()
				inToken = false
			}
			continue
		}

		if ch == '"' || ch == '\'' {
			quote = ch
			inToken = true
			continue
		}

		if ch == '\\' && i+1 < len(input) {
			i++
			cur.WriteByte(input[i])
			inToken = true
			continue
		}

		cur.WriteByte(ch)
		inToken = true
	}

	if quote != 0 {
		return nil, errors.New("unclosed quote in command")
	}
	if inToken {
		args = append(args, cur.String())
	}
	return args, nil
}

// FormatRESP formats a RESPValue similarly to redis-cli output.
func FormatRESP(v RESPValue) string {
	return formatRESPIndent(v, "")
}

func formatRESPIndent(v RESPValue, indent string) string {
	switch v.Kind {
	case RESPNull:
		return "(nil)"
	case RESPSimpleString:
		return v.Str
	case RESPError:
		return "(error) " + v.Str
	case RESPInteger:
		return fmt.Sprintf("(integer) %d", v.Int)
	case RESPBulkString:
		return strconv.Quote(v.Str)
	case RESPArray:
		if len(v.Array) == 0 {
			return "(empty array)"
		}
		var b strings.Builder
		numWidth := len(strconv.Itoa(len(v.Array)))
		for i, item := range v.Array {
			if i > 0 {
				b.WriteByte('\n')
				b.WriteString(indent)
			}
			prefix := fmt.Sprintf("%*d) ", numWidth, i+1)
			b.WriteString(prefix)
			if item.Kind == RESPArray && len(item.Array) > 0 {
				b.WriteString(formatRESPIndent(item, indent+strings.Repeat(" ", len(prefix))))
			} else {
				b.WriteString(formatRESPIndent(item, indent))
			}
		}
		return b.String()
	default:
		return ""
	}
}

// respToJSONValue converts a RESPValue into a clean JSON-serializable Go value.
func respToJSONValue(v RESPValue) any {
	switch v.Kind {
	case RESPNull:
		return nil
	case RESPSimpleString, RESPBulkString:
		return v.Str
	case RESPError:
		return map[string]string{"error": v.Str}
	case RESPInteger:
		return v.Int
	case RESPArray:
		out := make([]any, len(v.Array))
		for i, item := range v.Array {
			out[i] = respToJSONValue(item)
		}
		return out
	default:
		return nil
	}
}
