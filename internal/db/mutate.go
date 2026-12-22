package db

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

type mutateColMeta struct {
	Name         string
	TypeOID      uint32
	TypeName     string
	TypeCategory byte
	TypeDelim    byte
	ElemTypeName string
	ElemCategory byte
}

// QuoteIdent safely double-quotes a PostgreSQL identifier, escaping embedded quotes.
func QuoteIdent(ident string) string {
	return `"` + strings.ReplaceAll(ident, `"`, `""`) + `"`
}

func newBadRequest(format string, args ...any) error {
	return &BadRequestError{Message: fmt.Sprintf(format, args...)}
}

// MutateData executes deletes, updates, and inserts atomically inside a single PostgreSQL transaction.
// Execution order is strictly: deletes -> updates -> inserts.
func (m *Manager) MutateData(ctx context.Context, req MutateRequest) (resp MutateResponse, err error) {
	changes := append([]MutateRequest{req}, req.Also...)
	for _, c := range changes {
		if strings.TrimSpace(c.Schema) == "" || strings.TrimSpace(c.Table) == "" {
			return MutateResponse{}, newBadRequest("schema and table are required")
		}
	}

	start := time.Now()
	l, err := m.lease(ctx, req.ConsoleRef)
	if err != nil {
		return MutateResponse{}, err
	}
	defer l.release()
	defer func() { err = l.fail(err) }()
	tx, err := l.begin(ctx, req.ManualTx)
	if err != nil {
		return MutateResponse{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	for _, c := range changes {
		done, err := mutateTable(ctx, tx, c)
		if err != nil {
			return MutateResponse{}, err
		}
		resp.Deleted += done.Deleted
		resp.Updated += done.Updated
		resp.Inserted += done.Inserted
	}
	if err := tx.Commit(ctx); err != nil {
		return MutateResponse{}, err
	}
	resp.DurationMs = math.Round(float64(time.Since(start).Microseconds())/10.0) / 100.0
	return resp, nil
}

// mutateTable makes the changes of one table.
func mutateTable(ctx context.Context, tx editTx, req MutateRequest) (MutateResponse, error) {
	schema := strings.TrimSpace(req.Schema)
	table := strings.TrimSpace(req.Table)

	// 1. Validate target relation exists and is a base/partitioned table.
	var tableOID uint32
	var relKindStr string
	err := tx.QueryRow(ctx, `
		SELECT c.oid, c.relkind::text
		FROM pg_catalog.pg_class c
		JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
		WHERE n.nspname = $1 AND c.relname = $2
	`, schema, table).Scan(&tableOID, &relKindStr)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return MutateResponse{}, newBadRequest("table %s.%s not found", schema, table)
		}
		return MutateResponse{}, err
	}
	if len(relKindStr) == 0 || (relKindStr[0] != 'r' && relKindStr[0] != 'p') {
		return MutateResponse{}, newBadRequest("table %s.%s is read-only (views and foreign tables cannot be mutated)", schema, table)
	}

	// 2. Load column pg_type metadata (including array element type metadata).
	colRows, err := tx.Query(ctx, `
		SELECT a.attname,
		       a.atttypid,
		       t.typname,
		       t.typcategory::text,
		       t.typdelim::text,
		       COALESCE(et.typname, ''),
		       COALESCE(et.typcategory::text, '')
		FROM pg_catalog.pg_attribute a
		JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
		LEFT JOIN pg_catalog.pg_type et ON et.oid = t.typelem
		WHERE a.attrelid = $1
		  AND a.attnum > 0
		  AND NOT a.attisdropped
		ORDER BY a.attnum
	`, tableOID)
	if err != nil {
		return MutateResponse{}, err
	}
	colMap := make(map[string]mutateColMeta)
	for colRows.Next() {
		var name, typeName, catStr, delimStr, elemName, elemCatStr string
		var typeOID uint32
		if err := colRows.Scan(&name, &typeOID, &typeName, &catStr, &delimStr, &elemName, &elemCatStr); err != nil {
			colRows.Close()
			return MutateResponse{}, err
		}
		var cat, delim, elemCat byte
		if len(catStr) > 0 {
			cat = catStr[0]
		}
		if len(delimStr) > 0 {
			delim = delimStr[0]
		} else {
			delim = ','
		}
		if len(elemCatStr) > 0 {
			elemCat = elemCatStr[0]
		}
		colMap[name] = mutateColMeta{
			Name:         name,
			TypeOID:      typeOID,
			TypeName:     typeName,
			TypeCategory: cat,
			TypeDelim:    delim,
			ElemTypeName: elemName,
			ElemCategory: elemCat,
		}
	}
	if err := colRows.Err(); err != nil {
		colRows.Close()
		return MutateResponse{}, err
	}
	colRows.Close()

	// 3. Load primary key columns in exact index key order.
	pkRows, err := tx.Query(ctx, `
		SELECT a.attname
		FROM pg_catalog.pg_index i
		JOIN LATERAL unnest(i.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
		  ON k.ord <= i.indnkeyatts
		JOIN pg_catalog.pg_attribute a
		  ON a.attrelid = i.indrelid AND a.attnum = k.attnum
		WHERE i.indrelid = $1
		  AND i.indisprimary
		  AND NOT a.attisdropped
		ORDER BY k.ord
	`, tableOID)
	if err != nil {
		return MutateResponse{}, err
	}
	pkCols := make([]string, 0)
	for pkRows.Next() {
		var pkName string
		if err := pkRows.Scan(&pkName); err != nil {
			pkRows.Close()
			return MutateResponse{}, err
		}
		pkCols = append(pkCols, pkName)
	}
	if err := pkRows.Err(); err != nil {
		pkRows.Close()
		return MutateResponse{}, err
	}
	pkRows.Close()

	if (len(req.Updates) > 0 || len(req.Deletes) > 0) && len(pkCols) == 0 {
		return MutateResponse{}, newBadRequest("table %s.%s has no primary key", schema, table)
	}

	qualifiedTable := QuoteIdent(schema) + "." + QuoteIdent(table)
	var deleted, updated, inserted int

	// 4. DELETEs first (prevents unique constraint collisions during batch edits).
	for _, del := range req.Deletes {
		whereClause, pkArgs, err := buildPKWhere(del.PK, pkCols, colMap, 1)
		if err != nil {
			return MutateResponse{}, err
		}
		sqlStr := "DELETE FROM " + qualifiedTable + " WHERE " + whereClause
		execArgs := make([]any, 0, len(pkArgs)+1)
		execArgs = append(execArgs, pgx.QueryExecModeExec)
		execArgs = append(execArgs, pkArgs...)

		ct, err := tx.Exec(ctx, sqlStr, execArgs...)
		if err != nil {
			return MutateResponse{}, err
		}
		affected := ct.RowsAffected()
		if affected == 0 {
			return MutateResponse{}, ErrRowConflict
		}
		if affected > 1 {
			return MutateResponse{}, fmt.Errorf("safety abort: mutation affected multiple rows (%d)", affected)
		}
		deleted++
	}

	// 5. UPDATEs second (WHERE strictly uses original PK; PK columns themselves may appear in changes).
	for _, upd := range req.Updates {
		if len(upd.Changes)+len(upd.Defaults) == 0 {
			return MutateResponse{}, newBadRequest("update changes must not be empty")
		}
		changeCols := sortedKeys(upd.Changes)
		setParts := make([]string, 0, len(changeCols))
		args := make([]any, 0, len(changeCols)+len(pkCols)+1)
		args = append(args, pgx.QueryExecModeExec)

		argIdx := 1
		for _, colName := range changeCols {
			meta, ok := colMap[colName]
			if !ok {
				return MutateResponse{}, newBadRequest("unknown column %q", colName)
			}
			encoded, err := encodeParamValue(upd.Changes[colName], meta)
			if err != nil {
				return MutateResponse{}, err
			}
			setParts = append(setParts, fmt.Sprintf("%s = $%d", QuoteIdent(colName), argIdx))
			args = append(args, encoded)
			argIdx++
		}
		for _, colName := range upd.Defaults {
			if _, ok := colMap[colName]; !ok {
				return MutateResponse{}, newBadRequest("unknown column %q", colName)
			}
			setParts = append(setParts, QuoteIdent(colName)+" = DEFAULT")
		}

		whereClause, pkArgs, err := buildPKWhere(upd.PK, pkCols, colMap, argIdx)
		if err != nil {
			return MutateResponse{}, err
		}
		args = append(args, pkArgs...)

		sqlStr := "UPDATE " + qualifiedTable + " SET " + strings.Join(setParts, ", ") + " WHERE " + whereClause
		ct, err := tx.Exec(ctx, sqlStr, args...)
		if err != nil {
			return MutateResponse{}, err
		}
		affected := ct.RowsAffected()
		if affected == 0 {
			return MutateResponse{}, ErrRowConflict
		}
		if affected > 1 {
			return MutateResponse{}, fmt.Errorf("safety abort: mutation affected multiple rows (%d)", affected)
		}
		updated++
	}

	// 6. INSERTs last (omitted columns keep PostgreSQL DEFAULT values).
	for _, ins := range req.Inserts {
		if len(ins.Values) == 0 {
			sqlStr := "INSERT INTO " + qualifiedTable + " DEFAULT VALUES"
			if _, err := tx.Exec(ctx, sqlStr, pgx.QueryExecModeExec); err != nil {
				return MutateResponse{}, err
			}
			inserted++
			continue
		}

		valCols := sortedKeys(ins.Values)
		quotedCols := make([]string, 0, len(valCols))
		placeholders := make([]string, 0, len(valCols))
		args := make([]any, 0, len(valCols)+1)
		args = append(args, pgx.QueryExecModeExec)

		for i, colName := range valCols {
			meta, ok := colMap[colName]
			if !ok {
				return MutateResponse{}, newBadRequest("unknown column %q", colName)
			}
			encoded, err := encodeParamValue(ins.Values[colName], meta)
			if err != nil {
				return MutateResponse{}, err
			}
			quotedCols = append(quotedCols, QuoteIdent(colName))
			placeholders = append(placeholders, fmt.Sprintf("$%d", i+1))
			args = append(args, encoded)
		}

		sqlStr := "INSERT INTO " + qualifiedTable + " (" + strings.Join(quotedCols, ", ") + ") VALUES (" + strings.Join(placeholders, ", ") + ")"
		if _, err := tx.Exec(ctx, sqlStr, args...); err != nil {
			return MutateResponse{}, err
		}
		inserted++
	}

	return MutateResponse{Inserted: inserted, Updated: updated, Deleted: deleted}, nil
}

func buildPKWhere(pk map[string]any, pkCols []string, colMap map[string]mutateColMeta, startIdx int) (string, []any, error) {
	if len(pk) == 0 {
		return "", nil, newBadRequest("primary key values are required")
	}
	if len(pk) != len(pkCols) {
		return "", nil, newBadRequest("primary key must include exactly %v", pkCols)
	}
	parts := make([]string, 0, len(pkCols))
	args := make([]any, 0, len(pkCols))
	for i, pkCol := range pkCols {
		rawVal, exists := pk[pkCol]
		if !exists {
			return "", nil, newBadRequest("missing primary key column %q", pkCol)
		}
		if rawVal == nil {
			return "", nil, newBadRequest("primary key column %q must not be null", pkCol)
		}
		meta := colMap[pkCol]
		encoded, err := encodeParamValue(rawVal, meta)
		if err != nil {
			return "", nil, err
		}
		parts = append(parts, fmt.Sprintf("%s = $%d", QuoteIdent(pkCol), startIdx+i))
		args = append(args, encoded)
	}
	return strings.Join(parts, " AND "), args, nil
}

func sortedKeys(m map[string]any) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

// encodeParamValue converts a JSON-decoded mutation value into a nil (SQL NULL)
// or PostgreSQL text-format string parameter safe for pgx.QueryExecModeExec.
func encodeParamValue(val any, col mutateColMeta) (any, error) {
	if val == nil {
		return nil, nil
	}

	// JSON / JSONB columns preserve structured objects/arrays and JSON string literals.
	if col.TypeName == "json" || col.TypeName == "jsonb" {
		switch v := val.(type) {
		case string:
			return v, nil
		case json.Number:
			return v.String(), nil
		case bool:
			return strconv.FormatBool(v), nil
		case json.RawMessage:
			return string(v), nil
		default:
			b, err := json.Marshal(v)
			if err != nil {
				return nil, newBadRequest("invalid JSON value for column %q: %v", col.Name, err)
			}
			return string(b), nil
		}
	}

	// PostgreSQL ARRAY columns accept either a raw literal string "{...}" or a JSON array.
	if col.TypeCategory == 'A' {
		switch v := val.(type) {
		case string:
			return v, nil
		case []any:
			delim := col.TypeDelim
			if delim == 0 {
				delim = ','
			}
			return encodePGArrayLiteral(v, delim, col.ElemTypeName), nil
		default:
			return nil, newBadRequest("invalid array value for column %q", col.Name)
		}
	}

	switch v := val.(type) {
	case string:
		// Empty string "" stays "" (never converted to SQL NULL).
		return v, nil
	case json.Number:
		return v.String(), nil
	case bool:
		if v {
			return "true", nil
		}
		return "false", nil
	case int:
		return strconv.Itoa(v), nil
	case int64:
		return strconv.FormatInt(v, 10), nil
	case uint64:
		return strconv.FormatUint(v, 10), nil
	case float64:
		return formatFloatParam(v), nil
	case json.RawMessage:
		return string(v), nil
	case map[string]any, []any:
		b, err := json.Marshal(v)
		if err != nil {
			return nil, newBadRequest("invalid value for column %q: %v", col.Name, err)
		}
		return string(b), nil
	default:
		return fmt.Sprintf("%v", v), nil
	}
}

func formatFloatParam(f float64) string {
	if math.IsNaN(f) {
		return "NaN"
	}
	if math.IsInf(f, 1) {
		return "Infinity"
	}
	if math.IsInf(f, -1) {
		return "-Infinity"
	}
	return strconv.FormatFloat(f, 'f', -1, 64)
}

// encodePGArrayLiteral serializes a Go slice (including nested slices for multidimensional arrays)
// into a canonical, properly escaped PostgreSQL text-format array literal.
// Unquoted NULL represents SQL NULL; every scalar element is quoted so "", "NULL", JSONB objects,
// delimiters, quotes, and backslashes round-trip losslessly.
func encodePGArrayLiteral(items []any, delim byte, elemTypeName string) string {
	if delim == 0 {
		delim = ','
	}
	var b strings.Builder
	b.WriteByte('{')
	for i, item := range items {
		if i > 0 {
			b.WriteByte(delim)
		}
		if item == nil {
			b.WriteString("NULL")
			continue
		}
		if sub, ok := item.([]any); ok {
			b.WriteString(encodePGArrayLiteral(sub, delim, elemTypeName))
			continue
		}
		var elemStr string
		isJSONElem := elemTypeName == "json" || elemTypeName == "jsonb"
		switch v := item.(type) {
		case string:
			elemStr = v
		case json.Number:
			elemStr = v.String()
		case bool:
			elemStr = strconv.FormatBool(v)
		case int:
			elemStr = strconv.Itoa(v)
		case int64:
			elemStr = strconv.FormatInt(v, 10)
		case uint64:
			elemStr = strconv.FormatUint(v, 10)
		case float64:
			elemStr = formatFloatParam(v)
		case json.RawMessage:
			elemStr = string(v)
		default:
			if isJSONElem {
				raw, _ := json.Marshal(v)
				elemStr = string(raw)
			} else {
				raw, err := json.Marshal(v)
				if err == nil {
					elemStr = string(raw)
				} else {
					elemStr = fmt.Sprintf("%v", v)
				}
			}
		}
		writePGQuotedArrayElement(&b, elemStr)
	}
	b.WriteByte('}')
	return b.String()
}

func writePGQuotedArrayElement(b *strings.Builder, s string) {
	b.WriteByte('"')
	for i := 0; i < len(s); i++ {
		ch := s[i]
		if ch == '\\' || ch == '"' {
			b.WriteByte('\\')
		}
		b.WriteByte(ch)
	}
	b.WriteByte('"')
}
