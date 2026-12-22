package db

import (
	"context"

	"github.com/jackc/pgx/v5"
)

// TableRelation is a foreign key seen from one of its two tables: Columns are that table's, and
// match the columns of the other table, Schema.Table, in order.
type TableRelation struct {
	Name         string   `json:"name"`
	Columns      []string `json:"columns"`
	Schema       string   `json:"schema"`
	Table        string   `json:"table"`
	OtherColumns []string `json:"otherColumns"`
}

// loadRelations returns the foreign keys of a table and those of other tables that point to it.
// The copies PostgreSQL keeps of a foreign key for each partition are left out.
func loadRelations(ctx context.Context, conn *pgx.Conn, oid uint32) (foreignKeys, referencedBy []TableRelation, err error) {
	rows, err := conn.Query(ctx, `
		WITH rel AS (
		  SELECT true AS outgoing, c.conname, c.conrelid AS own, c.conkey AS own_cols, c.confrelid AS other, c.confkey AS other_cols
		  FROM pg_catalog.pg_constraint c
		  WHERE c.contype = 'f' AND c.conrelid = $1
		    AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint p WHERE p.oid = c.conparentid AND p.conrelid = c.conrelid)
		  UNION ALL
		  SELECT false, c.conname, c.confrelid, c.confkey, c.conrelid, c.conkey
		  FROM pg_catalog.pg_constraint c
		  WHERE c.contype = 'f' AND c.confrelid = $1
		    AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint p WHERE p.oid = c.conparentid AND p.confrelid = c.confrelid)
		)
		SELECT rel.outgoing, rel.conname, n.nspname, t.relname,
		       ARRAY(SELECT a.attname::text FROM unnest(rel.own_cols) WITH ORDINALITY AS k(num, ord)
		             JOIN pg_catalog.pg_attribute a ON a.attrelid = rel.own AND a.attnum = k.num ORDER BY k.ord),
		       ARRAY(SELECT a.attname::text FROM unnest(rel.other_cols) WITH ORDINALITY AS k(num, ord)
		             JOIN pg_catalog.pg_attribute a ON a.attrelid = rel.other AND a.attnum = k.num ORDER BY k.ord)
		FROM rel
		JOIN pg_catalog.pg_class t ON t.oid = rel.other
		JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
		ORDER BY n.nspname, t.relname, rel.conname
	`, oid)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	foreignKeys, referencedBy = []TableRelation{}, []TableRelation{}
	for rows.Next() {
		var outgoing bool
		var r TableRelation
		if err := rows.Scan(&outgoing, &r.Name, &r.Schema, &r.Table, &r.Columns, &r.OtherColumns); err != nil {
			return nil, nil, err
		}
		if outgoing {
			foreignKeys = append(foreignKeys, r)
		} else {
			referencedBy = append(referencedBy, r)
		}
	}
	return foreignKeys, referencedBy, rows.Err()
}
