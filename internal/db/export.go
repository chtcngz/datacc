package db

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"datacc/internal/xlsx"
)

// ClampExportLimit applies default (50000) and upper bound (100000).
func ClampExportLimit(limit int) int {
	if limit <= 0 {
		return DefaultExportLimit
	}
	if limit > MaxExportLimit {
		return MaxExportLimit
	}
	return limit
}

// SanitizeExportFilename cleans an optional base filename into safe [a-zA-Z0-9._-] characters
// and guarantees the requested extension.
func SanitizeExportFilename(raw, fallback, ext string) string {
	if ext != "" && !strings.HasPrefix(ext, ".") {
		ext = "." + ext
	}
	ext = strings.ToLower(ext)

	s := strings.TrimSpace(raw)
	// Strip any directory prefix (both POSIX and Windows separators).
	if idx := strings.LastIndexAny(s, `/\`); idx >= 0 {
		s = s[idx+1:]
	}
	// Strip matching extension if caller already supplied it.
	if ext != "" && strings.HasSuffix(strings.ToLower(s), ext) {
		s = s[:len(s)-len(ext)]
	}

	var b strings.Builder
	b.Grow(len(s))
	for i := 0; i < len(s); i++ {
		ch := s[i]
		isAlphaNum := (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9')
		if isAlphaNum || ch == '.' || ch == '_' || ch == '-' {
			b.WriteByte(ch)
		} else {
			b.WriteByte('_')
		}
	}
	clean := strings.Trim(b.String(), "._-")
	// Collapse repeated dots to prevent any ".." artifacts.
	for strings.Contains(clean, "..") {
		clean = strings.ReplaceAll(clean, "..", ".")
	}
	clean = strings.Trim(clean, "._-")
	if len(clean) > 80 {
		clean = strings.Trim(clean[:80], "._-")
	}
	if clean == "" {
		clean = fallback
		if clean == "" {
			clean = "export"
		}
	}
	return clean + ext
}

// DeduplicateColumnNames ensures JSON object keys are unique without collisions
// (e.g. ["a", "a_2", "a"] -> ["a", "a_2", "a_3"]).
func DeduplicateColumnNames(cols []string) []string {
	used := make(map[string]bool, len(cols))
	out := make([]string, len(cols))
	for i, raw := range cols {
		base := raw
		if base == "" {
			base = "column"
		}
		if !used[base] {
			used[base] = true
			out[i] = base
			continue
		}
		for n := 2; ; n++ {
			candidate := fmt.Sprintf("%s_%d", base, n)
			if !used[candidate] {
				used[candidate] = true
				out[i] = candidate
				break
			}
		}
	}
	return out
}

// ExportQuery streams PostgreSQL query results directly to w as CSV, JSON or an Excel file.
// setHeaders is invoked ONLY after the query executes without initial error so callers can
// return a standard JSON error response on SQL failures.
func (m *Manager) ExportQuery(
	ctx context.Context,
	w io.Writer,
	req ExportRequest,
	setHeaders func(filename, contentType string),
) (err error) {
	if strings.TrimSpace(req.SQL) == "" {
		return newBadRequest("sql must not be empty")
	}
	format := strings.ToLower(strings.TrimSpace(req.Format))
	contentType, ok := ExportFormats[format]
	if !ok {
		return newBadRequest("format must be csv, json or xlsx")
	}
	limit := ClampExportLimit(req.Limit)

	pool, err := m.getPool()
	if err != nil {
		return err
	}

	if req.QueryID == "" {
		req.QueryID = GenerateUUIDv4()
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	entry := &activeQuery{queryID: req.QueryID, cancel: cancel}
	m.registry.register(entry)
	var out ExportOutcome
	defer func() {
		if err != nil && entry.wasCancelled() {
			err = ErrQueryCancelled
			if busy := entry.gaveWay(); busy != nil {
				err = busy
			}
		}
		if err != nil {
			out.Error = err.Error()
		}
		m.registry.unregister(entry)
		m.registry.keepOutcome(req.QueryID, out)
	}()
	// A write to a client that does not read would not notice that the export is cancelled.
	if a, ok := w.(interface{ Abort() }); ok {
		defer context.AfterFunc(ctx, a.Abort)()
	}

	transfers := m.getGuard().transfers
	_, err = transfers.acquire(ctx, false, func(w *waiter) { entry.setQueue(transfers, w) })
	entry.setQueue(nil, nil)
	if err != nil {
		return ErrQueryCancelled
	}
	defer transfers.release(false)

	l, err := m.lease(ctx, req.ConsoleRef)
	if err != nil {
		return err
	}
	defer l.release()
	defer func() { err = l.fail(err) }()
	m.registry.attach(entry, l.conn.PgConn(), l.console != nil)
	defer m.registry.detach(entry)

	done, err := m.giveWay(ctx, pool, entry, func() { m.cancelEntry(context.WithoutCancel(ctx), entry) })
	if err != nil {
		return err
	}
	defer done()

	restore, err := m.getGuard().limits.raiseTimeout(ctx, l.conn.PgConn(), transferTimeout)
	if err != nil {
		return err
	}
	defer restore()
	stop, err := newStopper(ctx, pool, l.conn, req.SQL)
	if err != nil {
		return err
	}
	defer func() {
		if finishErr := stop.finish(ctx); err == nil {
			err = finishErr
		}
	}()

	rows, err := l.conn.Query(ctx, req.SQL, pgx.QueryExecModeSimpleProtocol)
	if err != nil {
		return err
	}
	defer rows.Close()

	fds := rows.FieldDescriptions()
	missingType := false
	for _, fd := range fds {
		if _, ok := m.typeCache.Lookup(fd.DataTypeOID); !ok {
			missingType = true
			break
		}
	}
	if missingType {
		m.refreshTypeCache(ctx, pool)
	}

	colNames := make([]string, len(fds))
	colTypes := make([]TypeInfo, len(fds))
	for i, fd := range fds {
		ti, ok := m.typeCache.Lookup(fd.DataTypeOID)
		if !ok {
			ti = TypeInfo{OID: fd.DataTypeOID, Name: fmt.Sprintf("oid:%d", fd.DataTypeOID), Delim: ','}
		}
		colTypes[i] = ti
		colNames[i] = fd.Name
	}

	if setHeaders != nil {
		setHeaders(SanitizeExportFilename(req.Filename, "export", "."+format), contentType)
	}
	switch format {
	case "csv":
		out.Rows, out.Truncated, err = streamCSV(w, rows, colNames, colTypes, m.typeCache.Lookup, limit, stop)
	case "json":
		out.Rows, out.Truncated, err = streamJSON(w, rows, colNames, colTypes, m.typeCache.Lookup, limit, stop)
	case "xlsx":
		out.Rows, out.Truncated, out.CutCells, err = streamXLSX(w, rows, colNames, colTypes, m.typeCache.Lookup, limit, stop)
	}
	return err
}

// ExportFormats are the formats of ExportQuery with their content types.
var ExportFormats = map[string]string{
	"csv":  "text/csv; charset=utf-8",
	"json": "application/json; charset=utf-8",
	"xlsx": xlsx.ContentType,
}

// transferTimeout is the time limit of an export or import, which also waits for the network.
const transferTimeout = 10 * time.Minute

// closeRows ends the reading of an export whose limit is reached.
func closeRows(rows pgx.Rows, stop *stopper) error {
	return stop.drain(func() error {
		rows.Close()
		return rows.Err()
	})
}

// csvField is a field of a CSV line. NULL is an empty one and an empty text a quoted one, as in
// PostgreSQL's own COPY, so that an import tells them apart.
func csvField(val any) string {
	s := formatCSVCell(val)
	if (s == "" && val != nil) || strings.ContainsAny(s, "\",\r\n") || strings.HasPrefix(s, " ") {
		return `"` + strings.ReplaceAll(s, `"`, `""`) + `"`
	}
	return s
}

func streamCSV(
	w io.Writer,
	rows pgx.Rows,
	colNames []string,
	colTypes []TypeInfo,
	lookup TypeLookup,
	limit int,
	stop *stopper,
) (count int, truncated bool, err error) {
	bw := bufio.NewWriter(w)
	record := make([]string, len(colNames))
	for i, name := range colNames {
		record[i] = csvField(name)
	}
	if _, err := bw.WriteString(strings.Join(record, ",") + "\n"); err != nil {
		return count, truncated, err
	}

	for rows.Next() {
		if count >= limit {
			truncated = true
			break
		}
		raws := rows.RawValues()
		for i := range colNames {
			record[i] = ""
			if i < len(raws) {
				record[i] = csvField(ConvertValue(raws[i], colTypes[i], lookup))
			}
		}
		if _, err := bw.WriteString(strings.Join(record, ",") + "\n"); err != nil {
			return count, truncated, err
		}
		count++
	}
	if err := bw.Flush(); err != nil {
		return count, truncated, err
	}
	return count, truncated, closeRows(rows, stop)
}

func streamXLSX(
	w io.Writer,
	rows pgx.Rows,
	colNames []string,
	colTypes []TypeInfo,
	lookup TypeLookup,
	limit int,
	stop *stopper,
) (count int, truncated bool, cut int, err error) {
	cols := make([]xlsx.Column, len(colNames))
	for i := range cols {
		cols[i] = xlsx.Column{Name: colNames[i], Type: colTypes[i].Name}
	}
	sheet, err := xlsx.NewWriter(w, cols)
	if err != nil {
		return 0, false, 0, err
	}
	cells := make([]any, len(cols))
	for rows.Next() {
		if count >= limit {
			truncated = true
			break
		}
		raws := rows.RawValues()
		for i := range cells {
			cells[i] = nil
			if i < len(raws) {
				cells[i] = ConvertValue(raws[i], colTypes[i], lookup)
			}
		}
		if err := sheet.Row(cells); err != nil {
			return count, truncated, sheet.Cut, err
		}
		count++
	}
	// Closed only after the last error the rows can have: a file cut off must not look whole.
	if err := closeRows(rows, stop); err != nil {
		return count, truncated, sheet.Cut, err
	}
	return count, truncated, sheet.Cut, sheet.Close()
}

func streamJSON(
	w io.Writer,
	rows pgx.Rows,
	colNames []string,
	colTypes []TypeInfo,
	lookup TypeLookup,
	limit int,
	stop *stopper,
) (count int, truncated bool, err error) {
	dedup := DeduplicateColumnNames(colNames)
	encodedKeys := make([][]byte, len(dedup))
	for i, name := range dedup {
		b, err := json.Marshal(name)
		if err != nil {
			return count, truncated, err
		}
		encodedKeys[i] = b
	}

	if _, err := io.WriteString(w, "["); err != nil {
		return count, truncated, err
	}

	var lineBuf bytes.Buffer
	for rows.Next() {
		if count >= limit {
			truncated = true
			break
		}
		raws := rows.RawValues()
		lineBuf.Reset()
		if count == 0 {
			lineBuf.WriteString("\n  {")
		} else {
			lineBuf.WriteString(",\n  {")
		}
		for i := range dedup {
			if i > 0 {
				lineBuf.WriteByte(',')
			}
			lineBuf.Write(encodedKeys[i])
			lineBuf.WriteByte(':')
			var val any
			if i < len(raws) {
				val = ConvertValue(raws[i], colTypes[i], lookup)
			}
			encodedVal, err := json.Marshal(val)
			if err != nil {
				return count, truncated, err
			}
			lineBuf.Write(encodedVal)
		}
		lineBuf.WriteByte('}')
		if _, err := w.Write(lineBuf.Bytes()); err != nil {
			return count, truncated, err
		}
		count++
	}

	if err := closeRows(rows, stop); err != nil {
		return count, truncated, err
	}
	if count > 0 {
		if _, err := io.WriteString(w, "\n]\n"); err != nil {
			return count, truncated, err
		}
	} else {
		if _, err := io.WriteString(w, "]\n"); err != nil {
			return count, truncated, err
		}
	}
	return count, truncated, nil
}

func formatCSVCell(val any) string {
	if val == nil {
		return ""
	}
	switch v := val.(type) {
	case string:
		return v
	case bool:
		return strconv.FormatBool(v)
	case int64:
		return strconv.FormatInt(v, 10)
	case float64:
		return formatFloatParam(v)
	case json.RawMessage:
		var compact bytes.Buffer
		if err := json.Compact(&compact, v); err == nil {
			return compact.String()
		}
		return string(v)
	case []any, map[string]any:
		b, err := json.Marshal(v)
		if err == nil {
			return string(b)
		}
		return fmt.Sprintf("%v", v)
	default:
		return fmt.Sprintf("%v", v)
	}
}
