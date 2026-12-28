package db

import (
	"context"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
)

func TestSumTables(t *testing.T) {
	s := Sizes{
		Tables:  []TableSize{{Schema: "a", Name: "t", TableBytes: 10, ToastBytes: 5}, {Schema: "b", Name: "t", TableBytes: 12}, {Schema: "a", Name: "s", TableBytes: 12}},
		Indexes: []IndexSize{{Schema: "a", Table: "t", Bytes: 3}, {Schema: "a", Table: "t", Bytes: 4}},
	}
	sumTables(&s)
	if g := s.Tables; g[0].TotalBytes != 22 || g[0].IndexBytes != 7 || g[1].Schema != "a" || g[2].Schema != "b" {
		t.Errorf("%+v", g)
	}
}

func TestSizesRealServer(t *testing.T) {
	params := realServerParams(t)
	ctx := context.Background()
	c := other(t, params, "sizes")
	mustExec(t, c, `DROP SCHEMA IF EXISTS sz CASCADE; CREATE SCHEMA sz;
		CREATE TABLE sz.big(id int PRIMARY KEY, code text UNIQUE, a int, note text, during int4range, EXCLUDE USING gist (during WITH &&));
		ALTER TABLE sz.big ALTER note SET STORAGE EXTERNAL;
		INSERT INTO sz.big(id, code, a, note) SELECT i, 'c' || i, i, repeat('x', 4000) FROM generate_series(1, 500) i;
		CREATE INDEX big_a ON sz.big(a); CREATE INDEX "Odd one" ON sz.big((a + 1));
		CREATE TABLE sz.parts(id int) PARTITION BY RANGE (id); CREATE TABLE sz.part1 PARTITION OF sz.parts FOR VALUES FROM (0) TO (10);
		CREATE MATERIALIZED VIEW sz.mat AS SELECT id FROM sz.big;`)
	mustExec(t, c, "ANALYZE sz.big")
	t.Cleanup(func() { mustExec(t, other(t, params, "sizes clean"), "DROP SCHEMA sz CASCADE") })
	m := NewManager(ctx, params)
	defer m.Close()

	read := func() (map[string]TableSize, map[string]IndexSize) {
		t.Helper()
		s, err := m.Sizes(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if s.Database != "postgres" || s.Bytes == 0 || s.Replica {
			t.Errorf("%s %d %v", s.Database, s.Bytes, s.Replica)
		}
		tables, indexes := map[string]TableSize{}, map[string]IndexSize{}
		for _, x := range s.Tables {
			if x.Schema == "sz" {
				tables[x.Name] = x
			}
			if x.Schema == "pg_catalog" || x.Schema == "pg_toast" {
				t.Errorf("a table of the server: %+v", x)
			}
		}
		for _, x := range s.Indexes {
			if x.Schema == "sz" {
				indexes[x.Name] = x
			}
		}
		return tables, indexes
	}
	tables, indexes := read()
	big := tables["big"]
	if big.Rows != 500 || big.TableBytes == 0 || big.ToastBytes < 500*4000 || big.IndexBytes == 0 || big.Estimated ||
		big.TotalBytes != big.TableBytes+big.ToastBytes+big.IndexBytes {
		t.Errorf("big: %+v", big)
	}
	var whole int64
	if err := c.QueryRow(ctx, "SELECT pg_table_size('sz.big') + pg_indexes_size('sz.big')").Scan(&whole); err != nil || whole < big.TotalBytes || whole > big.TotalBytes+64*1024 {
		t.Errorf("the server says %d, %v; got %d", whole, err, big.TotalBytes)
	}
	if tables["part1"].PartitionOf != "parts" || tables["mat"].Kind != "matview" {
		t.Errorf("%+v", tables)
	}
	for name, needed := range map[string]string{"big_pkey": "primary", "big_code_key": "unique", "big_during_excl": "constraint", "big_a": "", "Odd one": ""} {
		if i, ok := indexes[name]; !ok || i.Needed != needed || i.Table != "big" || i.Bytes == 0 || i.Definition == "" || i.Invalid {
			t.Errorf("%s: %+v", name, i)
		}
	}

	// A table that somebody has locked does not keep the list waiting.
	holder := other(t, params, "sizes holder")
	mustExec(t, holder, "BEGIN; LOCK TABLE sz.big IN ACCESS EXCLUSIVE MODE")
	start := time.Now()
	tables, _ = read()
	if took := time.Since(start); took > 900*time.Millisecond {
		t.Errorf("waited %s for the lock", took)
	}
	if b := tables["big"]; !b.Estimated || b.TableBytes == 0 {
		t.Errorf("locked: %+v", b)
	}
	_, _ = holder.Exec(ctx, "ROLLBACK", pgx.QueryExecModeSimpleProtocol)
}
