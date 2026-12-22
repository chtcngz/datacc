package db

import (
	"context"
	"testing"
)

func TestJoinResultsKnowTheirTables(t *testing.T) {
	f := newConsoleFixture(t)
	child := f.table + "_child"
	t.Cleanup(func() { f.run("", "DROP TABLE IF EXISTS "+child) })
	f.run("", "CREATE TABLE "+child+" (id int PRIMARY KEY, tid int, note text); INSERT INTO "+child+" VALUES (7, 1, 'x')")

	r := f.run("", "SELECT c.id, c.note AS remark, t.id, t.name, 1 + 1 AS two FROM "+child+" c JOIN {t} t ON t.id = c.tid")
	if r.Table != nil || len(r.Tables) != 2 || r.Tables[0].Name != child || !r.Tables[0].Editable || !r.Tables[1].Editable {
		t.Fatalf("table = %+v, tables = %+v", r.Table, r.Tables)
	}
	want := []*ColumnSource{{0, "id"}, {0, "note"}, {1, "id"}, {1, "name"}, nil}
	for i, c := range r.Columns {
		if (c.Source == nil) != (want[i] == nil) || c.Source != nil && *c.Source != *want[i] || c.Editable != (want[i] != nil) {
			t.Errorf("column %d = %+v (source %+v)", i, c, c.Source)
		}
	}

	// A table whose key is not in the result is read-only, the other one is not.
	r = f.run("", "SELECT c.id, c.note, t.name FROM "+child+" c JOIN {t} t ON t.id = c.tid")
	if !r.Columns[1].Editable || r.Columns[2].Editable || r.Tables[1].Editable {
		t.Errorf("columns = %+v, tables = %+v", r.Columns, r.Tables)
	}
	// A result of one table keeps its shape; an aliased column says what it is.
	r = f.run("", "SELECT id AS key, name FROM {t}")
	if r.Table == nil || r.Tables != nil || r.Columns[0].Source.Column != "id" {
		t.Errorf("result = %+v", r.ResultSet)
	}

	// Which row of a self-join a value belongs to is not known.
	r = f.run("", "SELECT a.id, b.name FROM {t} a JOIN {t} b ON b.id > a.id")
	if r.Table.Editable || r.Columns[1].Editable {
		t.Errorf("self-join = %+v", r.Table)
	}

	change := func(note, name string, pk int) (MutateResponse, error) {
		return f.m.MutateData(context.Background(), MutateRequest{
			Schema: "public", Table: child,
			Updates: []UpdateRow{{PK: map[string]any{"id": 7}, Changes: map[string]any{"note": note}}},
			Also: []MutateRequest{{Schema: "public", Table: f.table,
				Updates: []UpdateRow{{PK: map[string]any{"id": pk}, Changes: map[string]any{"name": name}}}}},
		})
	}
	if resp, err := change("y", "changed", 1); err != nil || resp.Updated != 2 {
		t.Fatalf("resp = %+v, err = %v", resp, err)
	}
	if _, err := change("z", "lost", 99); err == nil {
		t.Fatal("a row that is gone must fail the change")
	}
	got := f.run("", "SELECT c.note, t.name FROM "+child+" c JOIN {t} t ON t.id = c.tid").Rows[0]
	if got[0] != "y" || got[1] != "changed" {
		t.Errorf("row = %v, want the failed change undone in both tables", got)
	}
}
