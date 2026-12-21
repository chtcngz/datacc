package db

import (
	"context"
	"errors"
	"fmt"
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

// FormatTableDDL renders a clean PostgreSQL CREATE TABLE statement with constraints and secondary indexes.
func FormatTableDDL(schemaName, tableName, kind string, cols []DDLColumn, constraints []DDLConstraint, indexes []string) string {
	qualified := QuoteIdent(schemaName) + "." + QuoteIdent(tableName)
	header := "CREATE TABLE " + qualified + " ("
	if kind == "foreign_table" {
		header = "CREATE FOREIGN TABLE " + qualified + " ("
	}

	items := make([]string, 0, len(cols)+len(constraints))
	for _, c := range cols {
		var line strings.Builder
		line.WriteString("  ")
		line.WriteString(QuoteIdent(c.Name))
		line.WriteByte(' ')
		line.WriteString(c.Type)
		if c.Default != "" {
			line.WriteString(" DEFAULT ")
			line.WriteString(c.Default)
		}
		if c.NotNull {
			line.WriteString(" NOT NULL")
		}
		items = append(items, line.String())
	}
	for _, con := range constraints {
		items = append(items, fmt.Sprintf("  CONSTRAINT %s %s", QuoteIdent(con.Name), con.Def))
	}

	var out strings.Builder
	out.WriteString(header)
	if len(items) > 0 {
		out.WriteByte('\n')
		out.WriteString(strings.Join(items, ",\n"))
		out.WriteByte('\n')
	}
	out.WriteString(");")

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
	var relKind string
	err = pool.QueryRow(ctx, `
		SELECT c.oid, c.relkind::text
		FROM pg_catalog.pg_class c
		JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
		WHERE n.nspname = $1 AND c.relname = $2
		  AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
	`, schemaName, tableName).Scan(&oid, &relKind)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return TableDDLResponse{}, &BadRequestError{Message: "table or view not found"}
		}
		return TableDDLResponse{}, err
	}

	qualified := QuoteIdent(schemaName) + "." + QuoteIdent(tableName)

	switch relKind {
	case "v", "m":
		var viewDef string
		if err := pool.QueryRow(ctx, `SELECT pg_catalog.pg_get_viewdef($1::oid, true)`, oid).Scan(&viewDef); err != nil {
			return TableDDLResponse{}, err
		}
		kind := "view"
		prefix := "CREATE OR REPLACE VIEW "
		if relKind == "m" {
			kind = "matview"
			prefix = "CREATE MATERIALIZED VIEW "
		}
		ddl := prefix + qualified + " AS\n" + strings.TrimSpace(viewDef)
		if !strings.HasSuffix(ddl, ";") {
			ddl += ";"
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
			DDL:    FormatTableDDL(schemaName, tableName, kind, cols, constraints, indexes),
		}, nil
	}
}
