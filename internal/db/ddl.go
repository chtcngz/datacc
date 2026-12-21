package db

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"

	"github.com/jackc/pgx/v5"
)

// TableDDLResponse is returned by GET /api/table/ddl.
type TableDDLResponse struct {
	Schema string `json:"schema"`
	Table  string `json:"table"`
	Kind   string `json:"kind"`
	DDL    string `json:"ddl"`
}

// DDLColumn describes a column used to format CREATE TABLE DDL.
type DDLColumn struct {
	Name    string
	Type    string
	NotNull bool
	Default string
}

// DDLConstraint describes a table constraint definition.
type DDLConstraint struct {
	Name string
	Def  string
}

var (
	simpleIdentRe = regexp.MustCompile(`^[a-z_][a-z0-9_]*$`)
	singlePKRe    = regexp.MustCompile(`(?i)^PRIMARY\s+KEY\s*\(\s*([^,()]+?)\s*\)$`)
	singleUniqRe  = regexp.MustCompile(`(?i)^UNIQUE\s*\(\s*([^,()]+?)\s*\)$`)
	nextvalRe     = regexp.MustCompile(`(?i)^nextval\(`)
)

func formatDDLIdent(ident string) string {
	if simpleIdentRe.MatchString(ident) {
		return ident
	}
	return QuoteIdent(ident)
}

func formatDDLObjectName(schemaName, tableName string) string {
	if schemaName == "" || schemaName == "public" {
		return formatDDLIdent(tableName)
	}
	return formatDDLIdent(schemaName) + "." + formatDDLIdent(tableName)
}

func unquoteIdentToken(tok string) string {
	tok = strings.TrimSpace(tok)
	if len(tok) >= 2 && tok[0] == '"' && tok[len(tok)-1] == '"' {
		return strings.ReplaceAll(tok[1:len(tok)-1], `""`, `"`)
	}
	return tok
}

func simplifyDDLColumnType(c DDLColumn) (typeStr string, defaultStr string, isSerial bool) {
	t := strings.TrimSpace(c.Type)
	d := strings.TrimSpace(c.Default)
	if nextvalRe.MatchString(d) {
		switch strings.ToLower(t) {
		case "integer", "int", "int4":
			return "serial", "", true
		case "bigint", "int8":
			return "bigserial", "", true
		case "smallint", "int2":
			return "smallserial", "", true
		}
	}
	return t, d, false
}

// FormatTableDDL renders a DataGrip-style PostgreSQL CREATE TABLE statement with aligned columns,
// inline single-column PK/UNIQUE constraints, table owner, and secondary indexes.
func FormatTableDDL(schemaName, tableName, kind, owner string, cols []DDLColumn, constraints []DDLConstraint, indexes []string) string {
	qualified := formatDDLObjectName(schemaName, tableName)
	createVerb := "create table "
	if kind == "foreign_table" {
		createVerb = "create foreign table "
	}

	// Collect inline single-column primary key / unique constraints.
	inlinePK := make(map[string]bool)
	inlineUniq := make(map[string]bool)
	tableConstraints := make([]DDLConstraint, 0, len(constraints))

	for _, con := range constraints {
		def := strings.TrimSpace(con.Def)
		if m := singlePKRe.FindStringSubmatch(def); m != nil {
			col := unquoteIdentToken(m[1])
			inlinePK[col] = true
			continue
		}
		if m := singleUniqRe.FindStringSubmatch(def); m != nil {
			col := unquoteIdentToken(m[1])
			inlineUniq[col] = true
			continue
		}
		tableConstraints = append(tableConstraints, con)
	}

	type preparedCol struct {
		ident    string
		typePart string
		notNull  bool
		inlines  []string
	}

	prepared := make([]preparedCol, 0, len(cols))
	maxNameLen := 0
	maxTypeLen := 0
	hasAnyNotNull := false

	for _, c := range cols {
		ident := formatDDLIdent(c.Name)
		tStr, dStr, isSerial := simplifyDDLColumnType(c)
		typePart := tStr
		if dStr != "" {
			typePart += " default " + dStr
		}
		var inlines []string
		if inlinePK[c.Name] {
			inlines = append(inlines, "primary key")
		}
		if inlineUniq[c.Name] {
			inlines = append(inlines, "unique")
		}
		notNull := c.NotNull && !isSerial && !inlinePK[c.Name]
		if notNull {
			hasAnyNotNull = true
		}
		if len(ident) > maxNameLen {
			maxNameLen = len(ident)
		}
		if len(typePart) > maxTypeLen {
			maxTypeLen = len(typePart)
		}
		prepared = append(prepared, preparedCol{
			ident:    ident,
			typePart: typePart,
			notNull:  notNull,
			inlines:  inlines,
		})
	}

	// Keep column alignment clean without excessive spacing when one default is huge.
	if maxNameLen > 24 {
		maxNameLen = 24
	}
	if maxTypeLen > 28 {
		maxTypeLen = 28
	}

	items := make([]string, 0, len(prepared)+len(tableConstraints))
	for _, pc := range prepared {
		var line strings.Builder
		line.WriteString("    ")
		line.WriteString(pc.ident)
		if len(pc.ident) < maxNameLen {
			line.WriteString(strings.Repeat(" ", maxNameLen-len(pc.ident)))
		}
		line.WriteByte(' ')
		line.WriteString(pc.typePart)
		if pc.notNull {
			if hasAnyNotNull && len(pc.typePart) < maxTypeLen {
				line.WriteString(strings.Repeat(" ", maxTypeLen-len(pc.typePart)))
			}
			line.WriteString(" not null")
		}
		for _, inl := range pc.inlines {
			line.WriteString("\n        ")
			line.WriteString(inl)
		}
		items = append(items, line.String())
	}

	for _, con := range tableConstraints {
		items = append(items, fmt.Sprintf("    constraint %s\n        %s", formatDDLIdent(con.Name), con.Def))
	}

	var out strings.Builder
	out.WriteString("-- auto-generated definition\n")
	out.WriteString(createVerb)
	out.WriteString(qualified)
	out.WriteString("\n(\n")
	if len(items) > 0 {
		out.WriteString(strings.Join(items, ",\n"))
		out.WriteByte('\n')
	}
	out.WriteString(");")

	if owner != "" && kind != "foreign_table" {
		out.WriteString("\n\nalter table ")
		out.WriteString(qualified)
		out.WriteString("\n    owner to ")
		out.WriteString(formatDDLIdent(owner))
		out.WriteByte(';')
	}

	if len(indexes) > 0 {
		out.WriteString("\n\n")
		for i, idxDef := range indexes {
			if i > 0 {
				out.WriteByte('\n')
			}
			stmt := strings.TrimSpace(idxDef)
			if !strings.HasSuffix(stmt, ";") {
				stmt += ";"
			}
			out.WriteString(stmt)
		}
	}
	return out.String()
}

// GetTableDDL generates PostgreSQL DDL for a table, partitioned table, foreign table, view, or materialized view.
func (m *Manager) GetTableDDL(ctx context.Context, schemaName, tableName string) (TableDDLResponse, error) {
	schemaName = strings.TrimSpace(schemaName)
	tableName = strings.TrimSpace(tableName)
	if schemaName == "" || tableName == "" {
		return TableDDLResponse{}, &BadRequestError{Message: "schema and table query parameters are required"}
	}

	pool, err := m.getPool()
	if err != nil {
		return TableDDLResponse{}, err
	}

	var oid uint32
	var relKind, owner string
	err = pool.QueryRow(ctx, `
		SELECT c.oid, c.relkind::text, pg_catalog.pg_get_userbyid(c.relowner)
		FROM pg_catalog.pg_class c
		JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
		WHERE n.nspname = $1 AND c.relname = $2
		  AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
	`, schemaName, tableName).Scan(&oid, &relKind, &owner)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return TableDDLResponse{}, &BadRequestError{Message: "table or view not found"}
		}
		return TableDDLResponse{}, err
	}

	qualified := formatDDLObjectName(schemaName, tableName)

	switch relKind {
	case "v", "m":
		var viewDef string
		if err := pool.QueryRow(ctx, `SELECT pg_catalog.pg_get_viewdef($1::oid, true)`, oid).Scan(&viewDef); err != nil {
			return TableDDLResponse{}, err
		}
		kind := "view"
		prefix := "create or replace view "
		if relKind == "m" {
			kind = "matview"
			prefix = "create materialized view "
		}
		ddl := "-- auto-generated definition\n" + prefix + qualified + " as\n" + strings.TrimSpace(viewDef)
		if !strings.HasSuffix(ddl, ";") {
			ddl += ";"
		}
		if owner != "" {
			alterKind := "view"
			if relKind == "m" {
				alterKind = "materialized view"
			}
			ddl += fmt.Sprintf("\n\nalter %s %s\n    owner to %s;", alterKind, qualified, formatDDLIdent(owner))
		}
		return TableDDLResponse{Schema: schemaName, Table: tableName, Kind: kind, DDL: ddl}, nil

	default:
		kind := "table"
		if relKind == "f" {
			kind = "foreign_table"
		}

		// 1. Columns
		colRows, err := pool.Query(ctx, `
			SELECT a.attname,
			       pg_catalog.format_type(a.atttypid, a.atttypmod) AS data_type,
			       a.attnotnull,
			       COALESCE(pg_catalog.pg_get_expr(ad.adbin, ad.adrelid), '') AS col_default
			FROM pg_catalog.pg_attribute a
			LEFT JOIN pg_catalog.pg_attrdef ad ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
			WHERE a.attrelid = $1::oid
			  AND a.attnum > 0
			  AND NOT a.attisdropped
			ORDER BY a.attnum
		`, oid)
		if err != nil {
			return TableDDLResponse{}, err
		}
		defer colRows.Close()

		cols := make([]DDLColumn, 0)
		for colRows.Next() {
			var c DDLColumn
			if err := colRows.Scan(&c.Name, &c.Type, &c.NotNull, &c.Default); err != nil {
				return TableDDLResponse{}, err
			}
			cols = append(cols, c)
		}
		if err := colRows.Err(); err != nil {
			return TableDDLResponse{}, err
		}
		colRows.Close()

		// 2. Constraints (PK, UNIQUE, FK, CHECK)
		conRows, err := pool.Query(ctx, `
			SELECT conname,
			       pg_catalog.pg_get_constraintdef(oid, true) AS condef
			FROM pg_catalog.pg_constraint
			WHERE conrelid = $1::oid
			ORDER BY
			  CASE contype
			    WHEN 'p' THEN 1
			    WHEN 'u' THEN 2
			    WHEN 'f' THEN 3
			    WHEN 'c' THEN 4
			    ELSE 5
			  END,
			  conname
		`, oid)
		if err != nil {
			return TableDDLResponse{}, err
		}
		defer conRows.Close()

		constraints := make([]DDLConstraint, 0)
		for conRows.Next() {
			var con DDLConstraint
			if err := conRows.Scan(&con.Name, &con.Def); err != nil {
				return TableDDLResponse{}, err
			}
			constraints = append(constraints, con)
		}
		if err := conRows.Err(); err != nil {
			return TableDDLResponse{}, err
		}
		conRows.Close()

		// 3. Secondary indexes not backing a constraint
		idxRows, err := pool.Query(ctx, `
			SELECT pg_catalog.pg_get_indexdef(i.indexrelid)
			FROM pg_catalog.pg_index i
			JOIN pg_catalog.pg_class ic ON ic.oid = i.indexrelid
			WHERE i.indrelid = $1::oid
			  AND NOT i.indisprimary
			  AND NOT EXISTS (
			    SELECT 1 FROM pg_catalog.pg_constraint con WHERE con.conindid = i.indexrelid
			  )
			ORDER BY ic.relname
		`, oid)
		if err != nil {
			return TableDDLResponse{}, err
		}
		defer idxRows.Close()

		indexes := make([]string, 0)
		for idxRows.Next() {
			var def string
			if err := idxRows.Scan(&def); err != nil {
				return TableDDLResponse{}, err
			}
			indexes = append(indexes, def)
		}
		if err := idxRows.Err(); err != nil {
			return TableDDLResponse{}, err
		}

		return TableDDLResponse{
			Schema: schemaName,
			Table:  tableName,
			Kind:   kind,
			DDL:    FormatTableDDL(schemaName, tableName, kind, owner, cols, constraints, indexes),
		}, nil
	}
}
