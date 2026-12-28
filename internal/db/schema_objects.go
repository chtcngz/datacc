package db

import (
	"context"

	"github.com/jackc/pgx/v5/pgxpool"
)

// userSchemas is the condition on pg_namespace n for the schemas the tree shows; $1 includes the
// system ones.
const userSchemas = `n.nspname NOT LIKE 'pg_toast%'
		  AND n.nspname NOT LIKE 'pg_temp%'
		  AND ($1::bool OR n.nspname NOT IN ('pg_catalog', 'information_schema'))`

// loadRoutines reads the functions, procedures and aggregates. Their source is left out: it can be
// long, and pg_get_functiondef gives it by OID when one is opened. The constructors a range type
// brings along are not listed.
func loadRoutines(ctx context.Context, pool *pgxpool.Pool, includeSystem bool, add func(schema string, r RoutineInfo)) error {
	rows, err := pool.Query(ctx, `
		SELECT n.nspname, p.oid, p.proname,
		       CASE p.prokind WHEN 'p' THEN 'procedure' WHEN 'a' THEN 'aggregate' ELSE 'function' END,
		       pg_catalog.pg_get_function_identity_arguments(p.oid),
		       COALESCE(pg_catalog.pg_get_function_result(p.oid), '')
		FROM pg_catalog.pg_proc p
		JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
		WHERE `+userSchemas+`
		  AND NOT EXISTS (
		    SELECT 1 FROM pg_catalog.pg_depend d
		    WHERE d.classid = 'pg_catalog.pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'i'
		  )
		ORDER BY n.nspname, p.proname, 5
	`, includeSystem)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var schema string
		var r RoutineInfo
		if err := rows.Scan(&schema, &r.OID, &r.Name, &r.Kind, &r.Arguments, &r.Returns); err != nil {
			return err
		}
		add(schema, r)
	}
	return rows.Err()
}

// loadTypes reads the enums, domains, ranges and composite types that are not a table's row type.
func loadTypes(ctx context.Context, pool *pgxpool.Pool, includeSystem bool, add func(schema string, t TypeObject)) error {
	rows, err := pool.Query(ctx, `
		SELECT n.nspname, t.typname,
		       CASE t.typtype WHEN 'e' THEN 'enum' WHEN 'd' THEN 'domain' WHEN 'r' THEN 'range' ELSE 'composite' END,
		       CASE t.typtype
		         WHEN 'e' THEN pg_catalog.format('create type %I.%I as enum (%s);', n.nspname, t.typname, (
		           SELECT string_agg(pg_catalog.quote_literal(e.enumlabel), ', ' ORDER BY e.enumsortorder)
		           FROM pg_catalog.pg_enum e WHERE e.enumtypid = t.oid))
		         WHEN 'd' THEN pg_catalog.format('create domain %I.%I as %s', n.nspname, t.typname,
		             pg_catalog.format_type(t.typbasetype, t.typtypmod))
		           || COALESCE(' default ' || t.typdefault, '')
		           || CASE WHEN t.typnotnull THEN ' not null' ELSE '' END
		           || COALESCE((
		             SELECT string_agg(pg_catalog.format(' constraint %I %s', con.conname,
		                               pg_catalog.pg_get_constraintdef(con.oid, true)), '' ORDER BY con.conname)
		             FROM pg_catalog.pg_constraint con WHERE con.contypid = t.oid AND con.contype = 'c'), '')
		           || ';'
		         WHEN 'r' THEN pg_catalog.format('create type %I.%I as range (subtype = %s);', n.nspname, t.typname, (
		           SELECT pg_catalog.format_type(r.rngsubtype, NULL)
		           FROM pg_catalog.pg_range r WHERE r.rngtypid = t.oid))
		         ELSE pg_catalog.format('create type %I.%I as (%s);', n.nspname, t.typname, (
		           SELECT string_agg(pg_catalog.format('%I %s', a.attname,
		                             pg_catalog.format_type(a.atttypid, a.atttypmod)), ', ' ORDER BY a.attnum)
		           FROM pg_catalog.pg_attribute a
		           WHERE a.attrelid = t.typrelid AND a.attnum > 0 AND NOT a.attisdropped))
		       END
		FROM pg_catalog.pg_type t
		JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
		LEFT JOIN pg_catalog.pg_class c ON c.oid = t.typrelid
		WHERE (t.typtype IN ('e', 'd', 'r') OR (t.typtype = 'c' AND c.relkind = 'c'))
		  AND `+userSchemas+`
		ORDER BY n.nspname, t.typname
	`, includeSystem)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var schema string
		var t TypeObject
		if err := rows.Scan(&schema, &t.Name, &t.Kind, &t.Definition); err != nil {
			return err
		}
		add(schema, t)
	}
	return rows.Err()
}

// loadTriggers reads the triggers users made; those behind foreign keys are left out.
// The condition of a trigger (WHEN) cannot be read while its table is locked.
func loadTriggers(ctx context.Context, pool *pgxpool.Pool, includeSystem bool, locked []uint32, add func(schema, table string, t TriggerInfo)) error {
	quick, err := impatient(ctx, pool)
	if err != nil {
		return err
	}
	defer func() { _ = quick.Rollback(ctx) }()
	rows, err := quick.Query(ctx, `
		SELECT n.nspname, c.relname, t.tgname, t.tgenabled <> 'D',
		       CASE WHEN t.tgqual IS NULL OR c.oid <> ALL($2::oid[]) THEN pg_catalog.pg_get_triggerdef(t.oid, true) || ';'
		            ELSE '-- The table is locked by another connection. Refresh the tree when it is free.' END
		FROM pg_catalog.pg_trigger t
		JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
		JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
		WHERE NOT t.tgisinternal
		  AND `+userSchemas+`
		ORDER BY n.nspname, c.relname, t.tgname
	`, includeSystem, locked)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var schema, table string
		var t TriggerInfo
		if err := rows.Scan(&schema, &table, &t.Name, &t.Enabled, &t.Definition); err != nil {
			return err
		}
		add(schema, table, t)
	}
	return rows.Err()
}
