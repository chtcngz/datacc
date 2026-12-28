package db

import (
	"cmp"
	"context"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"
)

// sizesTimeout bounds the reading of sizes: the server looks at the files of every table and index.
const sizesTimeout = 25 * time.Second

// Sizes is what the tables and indexes of a database take, and how often they are used.
type Sizes struct {
	Database string `json:"database"`
	Bytes    int64  `json:"bytes"`
	// CountedSince is when the counting of scans began; nil if it was never reset.
	CountedSince *time.Time `json:"countedSince"`
	// Replica tells that this server only follows another, which counts its own scans.
	Replica bool        `json:"replica"`
	Tables  []TableSize `json:"tables"`
	Indexes []IndexSize `json:"indexes"`
}

// TableSize is a table, a partition or a materialized view.
type TableSize struct {
	Schema      string `json:"schema"`
	Name        string `json:"name"`
	Kind        string `json:"kind"`                  // table, or matview
	PartitionOf string `json:"partitionOf,omitempty"` // the name of the partitioned table
	Rows        int64  `json:"rows"`                  // an estimate; -1 if the server has none
	DeadRows    int64  `json:"deadRows"`
	TotalBytes  int64  `json:"totalBytes"`
	TableBytes  int64  `json:"tableBytes"` // the rows, without what is stored apart
	ToastBytes  int64  `json:"toastBytes"` // long values, stored apart
	IndexBytes  int64  `json:"indexBytes"`
	SeqScans    int64  `json:"seqScans"`
	IndexScans  int64  `json:"indexScans"`
	// Vacuumed is when the table was cleaned last, by hand or by the server.
	Vacuumed *time.Time `json:"vacuumed"`
	// Estimated: it was locked, so its size is the one of the last time the server cleaned it.
	Estimated bool `json:"estimated,omitempty"`
}

// IndexSize is an index.
type IndexSize struct {
	Schema     string `json:"schema"`
	Table      string `json:"table"`
	Name       string `json:"name"`
	Definition string `json:"definition"` // "" while the table is locked: reading it waits for the lock
	Bytes      int64  `json:"bytes"`
	Scans      int64  `json:"scans"`
	// Needed says why the index is needed even if no query reads it: primary, unique, constraint, replica
	// (identity) or partition (it belongs to the index of a partitioned table). "" is an ordinary index.
	Needed    string `json:"needed,omitempty"`
	Invalid   bool   `json:"invalid,omitempty"` // left behind by a CREATE INDEX CONCURRENTLY that failed
	Estimated bool   `json:"estimated,omitempty"`
}

// The size functions wait for a lock on the table. Behind an ALTER TABLE that waits itself, that would keep the
// whole list waiting, so for a relation somebody has locked, or wants to lock, the size is worked out from the
// pages the server counted last.
const lockedCTE = `WITH locked AS (
	SELECT DISTINCT relation FROM pg_catalog.pg_locks
	WHERE locktype = 'relation' AND mode = 'AccessExclusiveLock'
	  AND database = (SELECT oid FROM pg_catalog.pg_database WHERE datname = current_database())
), block AS (SELECT current_setting('block_size')::bigint AS size) `

const ownSchemas = ` n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\_toast%' AND n.nspname NOT LIKE 'pg\_temp%'`

const tableSizesSQL = lockedCTE + `
SELECT n.nspname, c.relname, CASE c.relkind WHEN 'm' THEN 'matview' ELSE 'table' END,
       coalesce((SELECT p.relname FROM pg_catalog.pg_inherits i JOIN pg_catalog.pg_class p ON p.oid = i.inhparent
                 WHERE i.inhrelid = c.oid AND c.relispartition LIMIT 1), ''),
       CASE WHEN c.reltuples < 0 OR (c.reltuples = 0 AND c.relpages = 0) THEN coalesce(nullif(s.n_live_tup, 0), CASE WHEN c.reltuples < 0 THEN -1 ELSE 0 END)
            ELSE c.reltuples END::bigint,
       coalesce(s.n_dead_tup, 0),
       CASE WHEN l.relation IS NULL THEN coalesce(pg_catalog.pg_relation_size(c.oid), 0) ELSE c.relpages * block.size END,
       CASE WHEN c.reltoastrelid = 0 THEN 0
            WHEN l.relation IS NULL AND lt.relation IS NULL THEN coalesce(pg_catalog.pg_total_relation_size(c.reltoastrelid), 0)
            ELSE coalesce(t.relpages, 0) * block.size END,
       coalesce(s.seq_scan, 0), coalesce(s.idx_scan, 0),
       greatest(s.last_vacuum, s.last_autovacuum),
       l.relation IS NOT NULL OR lt.relation IS NOT NULL
FROM pg_catalog.pg_class c
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
CROSS JOIN block
LEFT JOIN pg_catalog.pg_class t ON t.oid = c.reltoastrelid
LEFT JOIN locked l ON l.relation = c.oid
LEFT JOIN locked lt ON lt.relation = c.reltoastrelid
LEFT JOIN pg_catalog.pg_stat_all_tables s ON s.relid = c.oid
WHERE c.relkind IN ('r', 'm') AND` + ownSchemas

const indexSizesSQL = lockedCTE + `
SELECT n.nspname, t.relname, c.relname,
       CASE WHEN l.relation IS NULL AND lt.relation IS NULL THEN pg_catalog.pg_get_indexdef(c.oid) ELSE '' END,
       CASE WHEN l.relation IS NULL THEN coalesce(pg_catalog.pg_relation_size(c.oid), 0) ELSE c.relpages * block.size END,
       coalesce(s.idx_scan, 0),
       CASE WHEN x.indisprimary THEN 'primary' WHEN x.indisunique THEN 'unique'
            WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_constraint k WHERE k.conindid = c.oid AND k.contype = 'x') THEN 'constraint'
            WHEN x.indisreplident THEN 'replica'
            WHEN c.relispartition THEN 'partition' ELSE '' END,
       NOT x.indisvalid,
       l.relation IS NOT NULL
FROM pg_catalog.pg_index x
JOIN pg_catalog.pg_class c ON c.oid = x.indexrelid
JOIN pg_catalog.pg_class t ON t.oid = x.indrelid
JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
CROSS JOIN block
LEFT JOIN locked l ON l.relation = c.oid
LEFT JOIN locked lt ON lt.relation = t.oid
LEFT JOIN pg_catalog.pg_stat_all_indexes s ON s.indexrelid = c.oid
WHERE c.relkind = 'i' AND` + ownSchemas + `
ORDER BY 5 DESC, n.nspname, c.relname`

// Sizes reads what the tables and indexes of the database take.
func (m *Manager) Sizes(ctx context.Context) (Sizes, error) {
	pool, err := m.getPool()
	if err != nil {
		return Sizes{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, sizesTimeout)
	defer cancel()

	out := Sizes{}
	err = pgx.BeginTxFunc(ctx, pool, pgx.TxOptions{AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		// For a lock taken after the look at pg_locks: better no list than one more that waits in the queue.
		if _, err := tx.Exec(ctx, "SET LOCAL lock_timeout = '1s'"); err != nil {
			return err
		}
		err := tx.QueryRow(ctx, `
			SELECT current_database(), pg_catalog.pg_database_size(current_database()), pg_catalog.pg_is_in_recovery(),
			       (SELECT stats_reset FROM pg_catalog.pg_stat_database WHERE datname = current_database())
		`).Scan(&out.Database, &out.Bytes, &out.Replica, &out.CountedSince)
		if err != nil {
			return err
		}
		rows, err := tx.Query(ctx, tableSizesSQL)
		if err != nil {
			return err
		}
		out.Tables, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (t TableSize, err error) {
			err = row.Scan(&t.Schema, &t.Name, &t.Kind, &t.PartitionOf, &t.Rows, &t.DeadRows, &t.TableBytes, &t.ToastBytes,
				&t.SeqScans, &t.IndexScans, &t.Vacuumed, &t.Estimated)
			return t, err
		})
		if err != nil {
			return err
		}
		rows, err = tx.Query(ctx, indexSizesSQL)
		if err != nil {
			return err
		}
		out.Indexes, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (i IndexSize, err error) {
			err = row.Scan(&i.Schema, &i.Table, &i.Name, &i.Definition, &i.Bytes, &i.Scans, &i.Needed, &i.Invalid, &i.Estimated)
			return i, err
		})
		return err
	})
	if err != nil {
		return Sizes{}, err
	}
	m.markConnected(ctx, pool)
	sumTables(&out)
	return out, nil
}

// sumTables adds up what belongs to each table and puts the largest first.
func sumTables(s *Sizes) {
	type name struct{ schema, table string }
	indexes := make(map[name]int64)
	for _, i := range s.Indexes {
		indexes[name{i.Schema, i.Table}] += i.Bytes
	}
	for n := range s.Tables {
		t := &s.Tables[n]
		t.IndexBytes = indexes[name{t.Schema, t.Name}]
		t.TotalBytes = t.TableBytes + t.ToastBytes + t.IndexBytes
	}
	slices.SortFunc(s.Tables, func(a, b TableSize) int {
		return cmp.Or(cmp.Compare(b.TotalBytes, a.TotalBytes), cmp.Compare(a.Schema, b.Schema), cmp.Compare(a.Name, b.Name))
	})
}
