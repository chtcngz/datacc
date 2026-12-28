package db

import (
	"context"
	"errors"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// lockedRelations lists what somebody has locked, or waits to lock, so that not even reading is possible.
// pg_get_indexdef and pg_get_expr wait for that lock, and one such table would keep the whole tree from loading.
func lockedRelations(ctx context.Context, pool *pgxpool.Pool) ([]uint32, error) {
	oids := make([]uint32, 0)
	err := pool.QueryRow(ctx, `
		SELECT COALESCE(array_agg(DISTINCT relation), ARRAY[]::oid[])
		FROM pg_catalog.pg_locks
		WHERE locktype = 'relation' AND mode = 'AccessExclusiveLock'
		  AND database = (SELECT oid FROM pg_catalog.pg_database WHERE datname = current_database())
	`).Scan(&oids)
	return oids, err
}

// GetSchema fetches the database -> schema -> table/view -> column/primaryKey/index tree
// using bulk pg_catalog queries (no N+1).
func (m *Manager) GetSchema(ctx context.Context, includeSystem bool) (SchemaResponse, error) {
	for try := 1; ; try++ {
		out, err := m.loadSchema(ctx, includeSystem)
		// A table was locked after the locks were read; the next time it is among them.
		if !lockTimedOut(err) || try == 3 {
			return out, err
		}
	}
}

func lockTimedOut(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "55P03"
}

// impatient begins a transaction for reads that can meet a lock taken after the look at pg_locks. They give up
// at once, for GetSchema to look again: with the connection's own limit the tree would stand still for seconds.
func impatient(ctx context.Context, pool *pgxpool.Pool) (pgx.Tx, error) {
	return pool.BeginTx(ctx, pgx.TxOptions{BeginQuery: "BEGIN READ ONLY; SET LOCAL lock_timeout = '300ms'"})
}

// Replaced in tests.
var readLocked = lockedRelations

func (m *Manager) loadSchema(ctx context.Context, includeSystem bool) (SchemaResponse, error) {
	pool, err := m.getPool()
	if err != nil {
		return SchemaResponse{}, err
	}

	var dbName, rawVersion string
	if err := pool.QueryRow(ctx, "SELECT current_database(), current_setting('server_version')").Scan(&dbName, &rawVersion); err != nil {
		return SchemaResponse{}, err
	}
	databases, err := listDatabases(ctx, pool)
	if err != nil {
		return SchemaResponse{}, err
	}
	locked, err := readLocked(ctx, pool)
	if err != nil {
		return SchemaResponse{}, err
	}
	version := rawVersion
	if idx := strings.IndexByte(rawVersion, ' '); idx > 0 {
		version = rawVersion[:idx]
	}
	m.markConnected(ctx, pool)
	m.mu.Lock()
	m.serverVersion = version
	m.mu.Unlock()

	// 1. Schemas (pg_toast* and pg_temp* always excluded; public first among non-system schemas).
	schemaRows, err := pool.Query(ctx, `
		SELECT n.nspname,
		       (n.nspname IN ('pg_catalog', 'information_schema')) AS is_system
		FROM pg_catalog.pg_namespace n
		WHERE n.nspname NOT LIKE 'pg_toast%'
		  AND n.nspname NOT LIKE 'pg_temp%'
		  AND ($1::bool OR n.nspname NOT IN ('pg_catalog', 'information_schema'))
		ORDER BY
		  (n.nspname IN ('pg_catalog', 'information_schema')) ASC,
		  (n.nspname = 'public') DESC,
		  n.nspname ASC
	`, includeSystem)
	if err != nil {
		return SchemaResponse{}, err
	}
	defer schemaRows.Close()

	schemas := make([]SchemaInfo, 0)
	schemaMap := make(map[string]*SchemaInfo)
	schemaOrder := make([]string, 0)
	for schemaRows.Next() {
		var name string
		var isSystem bool
		if err := schemaRows.Scan(&name, &isSystem); err != nil {
			return SchemaResponse{}, err
		}
		info := SchemaInfo{
			Name:      name,
			IsSystem:  isSystem,
			Tables:    make([]TableInfo, 0),
			Sequences: make([]SequenceInfo, 0),
		}
		schemas = append(schemas, info)
		schemaOrder = append(schemaOrder, name)
	}
	if err := schemaRows.Err(); err != nil {
		return SchemaResponse{}, err
	}
	schemaRows.Close()

	for i := range schemas {
		schemaMap[schemas[i].Name] = &schemas[i]
	}

	type tableKey struct {
		schema string
		table  string
	}
	tableMap := make(map[tableKey]*TableInfo)

	// 2. Relations (tables, partitioned tables, views, materialized views, foreign tables).
	relRows, err := pool.Query(ctx, `
		SELECT n.nspname,
		       c.relname,
		       CASE c.relkind
		         WHEN 'r' THEN 'table'
		         WHEN 'p' THEN 'table'
		         WHEN 'v' THEN 'view'
		         WHEN 'm' THEN 'matview'
		         WHEN 'f' THEN 'foreign_table'
		       END AS kind,
		       c.reltuples::bigint AS estimated_rows,
		       c.oid = ANY($2::oid[]) AS locked
		FROM pg_catalog.pg_class c
		JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
		WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
		  AND n.nspname NOT LIKE 'pg_toast%'
		  AND n.nspname NOT LIKE 'pg_temp%'
		  AND ($1::bool OR n.nspname NOT IN ('pg_catalog', 'information_schema'))
		ORDER BY n.nspname, c.relname
	`, includeSystem, locked)
	if err != nil {
		return SchemaResponse{}, err
	}
	defer relRows.Close()

	for relRows.Next() {
		var schemaName, tableName, kind string
		var relTuples int64
		var isLocked bool
		if err := relRows.Scan(&schemaName, &tableName, &kind, &relTuples, &isLocked); err != nil {
			return SchemaResponse{}, err
		}
		sc, ok := schemaMap[schemaName]
		if !ok {
			continue
		}
		var est *int64
		if relTuples >= 0 {
			v := relTuples
			est = &v
		}
		sc.Tables = append(sc.Tables, TableInfo{
			Name:          tableName,
			Kind:          kind,
			Locked:        isLocked,
			EstimatedRows: est,
			PrimaryKey:    make([]string, 0),
			Columns:       make([]ColumnInfo, 0),
			Keys:          make([]KeyInfo, 0),
			Indexes:       make([]IndexInfo, 0),
		})
	}
	if err := relRows.Err(); err != nil {
		return SchemaResponse{}, err
	}
	relRows.Close()

	// Build table pointer index after all appends so pointers stay valid.
	for _, sName := range schemaOrder {
		sc := schemaMap[sName]
		for i := range sc.Tables {
			t := &sc.Tables[i]
			tableMap[tableKey{schema: sName, table: t.Name}] = t
		}
	}

	// 3. Columns (including isPrimaryKey).
	quick, err := impatient(ctx, pool)
	if err != nil {
		return SchemaResponse{}, err
	}
	defer func() { _ = quick.Rollback(ctx) }()
	colRows, err := quick.Query(ctx, `
		SELECT n.nspname,
		       c.relname,
		       a.attname,
		       pg_catalog.format_type(a.atttypid, a.atttypmod) AS data_type,
		       NOT a.attnotnull AS nullable,
		       CASE WHEN c.oid <> ALL($2::oid[]) THEN pg_catalog.pg_get_expr(ad.adbin, ad.adrelid) END AS column_default,
		       COALESCE(pk.is_pk, false) AS is_primary_key
		FROM pg_catalog.pg_attribute a
		JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
		JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
		LEFT JOIN pg_catalog.pg_attrdef ad ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
		LEFT JOIN (
		  SELECT i.indrelid, unnest(i.indkey::int2[]) AS attnum, true AS is_pk
		  FROM pg_catalog.pg_index i
		  WHERE i.indisprimary
		) pk ON pk.indrelid = a.attrelid AND pk.attnum = a.attnum
		WHERE a.attnum > 0
		  AND NOT a.attisdropped
		  AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
		  AND n.nspname NOT LIKE 'pg_toast%'
		  AND n.nspname NOT LIKE 'pg_temp%'
		  AND ($1::bool OR n.nspname NOT IN ('pg_catalog', 'information_schema'))
		ORDER BY n.nspname, c.relname, a.attnum
	`, includeSystem, locked)
	if err != nil {
		return SchemaResponse{}, err
	}
	defer colRows.Close()

	for colRows.Next() {
		var schemaName, tableName, colName, dataType string
		var nullable, isPK bool
		var colDefault *string
		if err := colRows.Scan(&schemaName, &tableName, &colName, &dataType, &nullable, &colDefault, &isPK); err != nil {
			return SchemaResponse{}, err
		}
		t, ok := tableMap[tableKey{schema: schemaName, table: tableName}]
		if !ok {
			continue
		}
		t.Columns = append(t.Columns, ColumnInfo{
			Name:         colName,
			Type:         dataType,
			Nullable:     nullable,
			Default:      colDefault,
			IsPrimaryKey: isPK,
		})
	}
	if err := colRows.Err(); err != nil {
		return SchemaResponse{}, err
	}
	colRows.Close()

	// 4. Indexes (also populates table.PrimaryKey in exact key order).
	idxRows, err := quick.Query(ctx, `
		SELECT n.nspname,
		       t.relname AS table_name,
		       ic.relname AS index_name,
		       i.indisprimary,
		       i.indisunique,
		       am.amname AS method,
		       COALESCE(
		         ARRAY(
		           SELECT CASE WHEN t.oid <> ALL($2::oid[]) THEN pg_catalog.pg_get_indexdef(i.indexrelid, k.ord::int, true)
		                       ELSE COALESCE(pg_catalog.quote_ident(a.attname), '(expression)') END
		           FROM unnest(i.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
		           LEFT JOIN pg_catalog.pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
		           WHERE k.ord <= i.indnkeyatts
		           ORDER BY k.ord
		         ),
		         ARRAY[]::text[]
		       ) AS columns,
		       CASE WHEN t.oid <> ALL($2::oid[]) THEN pg_catalog.pg_get_indexdef(i.indexrelid) ELSE '' END AS definition
		FROM pg_catalog.pg_index i
		JOIN pg_catalog.pg_class t ON t.oid = i.indrelid
		JOIN pg_catalog.pg_class ic ON ic.oid = i.indexrelid
		JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
		JOIN pg_catalog.pg_am am ON am.oid = ic.relam
		WHERE t.relkind IN ('r', 'p', 'm')
		  AND n.nspname NOT LIKE 'pg_toast%'
		  AND n.nspname NOT LIKE 'pg_temp%'
		  AND ($1::bool OR n.nspname NOT IN ('pg_catalog', 'information_schema'))
		ORDER BY n.nspname, t.relname, i.indisprimary DESC, ic.relname
	`, includeSystem, locked)
	if err != nil {
		return SchemaResponse{}, err
	}
	defer idxRows.Close()

	for idxRows.Next() {
		var schemaName, tableName, indexName, method, definition string
		var isPrimary, isUnique bool
		var cols []string
		if err := idxRows.Scan(&schemaName, &tableName, &indexName, &isPrimary, &isUnique, &method, &cols, &definition); err != nil {
			return SchemaResponse{}, err
		}
		t, ok := tableMap[tableKey{schema: schemaName, table: tableName}]
		if !ok {
			continue
		}
		if cols == nil {
			cols = make([]string, 0)
		}
		t.Indexes = append(t.Indexes, IndexInfo{
			Name:       indexName,
			Primary:    isPrimary,
			Unique:     isUnique,
			Method:     method,
			Columns:    cols,
			Definition: definition,
		})
		if isPrimary && len(t.PrimaryKey) == 0 {
			pk := make([]string, len(cols))
			copy(pk, cols)
			t.PrimaryKey = pk
		}
	}
	if err := idxRows.Err(); err != nil {
		return SchemaResponse{}, err
	}
	idxRows.Close()
	if err := quick.Rollback(ctx); err != nil {
		return SchemaResponse{}, err
	}

	// 5. Keys (primary, unique, foreign constraints).
	keyRows, err := pool.Query(ctx, `
		SELECT n.nspname,
		       t.relname AS table_name,
		       con.conname,
		       CASE con.contype
		         WHEN 'p' THEN 'primary'
		         WHEN 'u' THEN 'unique'
		         WHEN 'f' THEN 'foreign'
		       END AS key_type,
		       COALESCE(
		         ARRAY(
		           SELECT a.attname
		           FROM unnest(con.conkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
		           JOIN pg_catalog.pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
		           ORDER BY k.ord
		         ),
		         ARRAY[]::text[]
		       ) AS columns,
		       pg_catalog.pg_get_constraintdef(con.oid, true) AS definition,
		       COALESCE(fn.nspname, ''),
		       COALESCE(ft.relname, ''),
		       ARRAY(
		         SELECT a.attname::text
		         FROM unnest(con.confkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
		         JOIN pg_catalog.pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.attnum
		         ORDER BY k.ord
		       )
		FROM pg_catalog.pg_constraint con
		LEFT JOIN pg_catalog.pg_class ft ON ft.oid = con.confrelid
		LEFT JOIN pg_catalog.pg_namespace fn ON fn.oid = ft.relnamespace
		JOIN pg_catalog.pg_class t ON t.oid = con.conrelid
		JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
		WHERE con.contype IN ('p', 'u', 'f')
		  AND t.relkind IN ('r', 'p', 'f')
		  AND n.nspname NOT LIKE 'pg_toast%'
		  AND n.nspname NOT LIKE 'pg_temp%'
		  AND ($1::bool OR n.nspname NOT IN ('pg_catalog', 'information_schema'))
		ORDER BY n.nspname, t.relname,
		  CASE con.contype WHEN 'p' THEN 1 WHEN 'u' THEN 2 WHEN 'f' THEN 3 ELSE 4 END,
		  con.conname
	`, includeSystem)
	if err == nil {
		for keyRows.Next() {
			var schemaName, tableName, keyName, keyType, definition string
			var cols []string
			var target KeyTarget
			if scanErr := keyRows.Scan(&schemaName, &tableName, &keyName, &keyType, &cols, &definition,
				&target.Schema, &target.Table, &target.Columns); scanErr != nil {
				keyRows.Close()
				return SchemaResponse{}, scanErr
			}
			t, ok := tableMap[tableKey{schema: schemaName, table: tableName}]
			if !ok {
				continue
			}
			if cols == nil {
				cols = make([]string, 0)
			}
			key := KeyInfo{
				Name:       keyName,
				Type:       keyType,
				Columns:    cols,
				Definition: definition,
			}
			if target.Table != "" {
				key.References = &target
			}
			t.Keys = append(t.Keys, key)
		}
		if err := keyRows.Err(); err != nil {
			keyRows.Close()
			return SchemaResponse{}, err
		}
		keyRows.Close()
	}

	// 6. Sequences per schema.
	seqRows, err := pool.Query(ctx, `
		SELECT n.nspname,
		       c.relname,
		       COALESCE(pg_catalog.format_type(s.seqtypid, NULL), 'bigint') AS data_type
		FROM pg_catalog.pg_class c
		JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
		LEFT JOIN pg_catalog.pg_sequence s ON s.seqrelid = c.oid
		WHERE c.relkind = 'S'
		  AND n.nspname NOT LIKE 'pg_toast%'
		  AND n.nspname NOT LIKE 'pg_temp%'
		  AND ($1::bool OR n.nspname NOT IN ('pg_catalog', 'information_schema'))
		ORDER BY n.nspname, c.relname
	`, includeSystem)
	if err == nil {
		for seqRows.Next() {
			var schemaName, seqName, dataType string
			if scanErr := seqRows.Scan(&schemaName, &seqName, &dataType); scanErr != nil {
				seqRows.Close()
				return SchemaResponse{}, scanErr
			}
			sc, ok := schemaMap[schemaName]
			if !ok {
				continue
			}
			sc.Sequences = append(sc.Sequences, SequenceInfo{
				Name:     seqName,
				DataType: dataType,
			})
		}
		if err := seqRows.Err(); err != nil {
			seqRows.Close()
			return SchemaResponse{}, err
		}
		seqRows.Close()
	}

	// 7. Functions, types and triggers. A server that lacks a catalog column still shows the rest.
	_ = loadRoutines(ctx, pool, includeSystem, func(schema string, r RoutineInfo) {
		if sc := schemaMap[schema]; sc != nil {
			sc.Routines = append(sc.Routines, r)
		}
	})
	_ = loadTypes(ctx, pool, includeSystem, func(schema string, t TypeObject) {
		if sc := schemaMap[schema]; sc != nil {
			sc.Types = append(sc.Types, t)
		}
	})
	err = loadTriggers(ctx, pool, includeSystem, locked, func(schema, table string, tr TriggerInfo) {
		if t := tableMap[tableKey{schema: schema, table: table}]; t != nil {
			t.Triggers = append(t.Triggers, tr)
		}
	})
	if lockTimedOut(err) {
		return SchemaResponse{}, err
	}

	return SchemaResponse{
		Database:       dbName,
		ServerVersion:  version,
		TotalDatabases: len(databases),
		Databases:      databases,
		Schemas:        schemas,
	}, nil
}
