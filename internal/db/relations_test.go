package db

import (
	"reflect"
	"testing"
)

func TestResultCarriesItsForeignKeys(t *testing.T) {
	f := newConsoleFixture(t)
	child, parts := f.table+"_child", f.table+"_parts"
	t.Cleanup(func() { f.run("", "DROP TABLE IF EXISTS "+child+", "+parts) })
	f.run("", "ALTER TABLE {t} ADD UNIQUE (id, name)")
	f.run("", "CREATE TABLE "+child+` (id int PRIMARY KEY, parent int CONSTRAINT up REFERENCES `+child+`,
		tid int, tname text, CONSTRAINT pair FOREIGN KEY (tname, tid) REFERENCES {t} (name, id))`)
	f.run("", "CREATE TABLE "+parts+" (id int, tid int CONSTRAINT part_t REFERENCES {t}, PRIMARY KEY (id)) PARTITION BY RANGE (id)")
	f.run("", "CREATE TABLE "+parts+"_1 PARTITION OF "+parts+" FOR VALUES FROM (0) TO (10)")

	up := TableRelation{Name: "up", Columns: []string{"parent"}, Schema: "public", Table: child, OtherColumns: []string{"id"}}
	down := TableRelation{Name: "up", Columns: []string{"id"}, Schema: "public", Table: child, OtherColumns: []string{"parent"}}
	pair := TableRelation{Name: "pair", Columns: []string{"tname", "tid"}, Schema: "public", Table: f.table, OtherColumns: []string{"name", "id"}}

	got := f.run("", "SELECT * FROM "+child).Table
	if want := []TableRelation{pair, up}; !reflect.DeepEqual(got.ForeignKeys, want) {
		t.Errorf("foreign keys = %+v, want %+v", got.ForeignKeys, want)
	}
	if want := []TableRelation{down}; !reflect.DeepEqual(got.ReferencedBy, want) {
		t.Errorf("referenced by = %+v, want %+v", got.ReferencedBy, want)
	}

	got = f.run("", "SELECT * FROM {t}").Table
	if len(got.ForeignKeys) != 0 || len(got.ReferencedBy) != 2 {
		t.Fatalf("parent: %+v / %+v, want none and one per referencing table", got.ForeignKeys, got.ReferencedBy)
	}
	if r := got.ReferencedBy[1]; r.Table != parts || r.Name != "part_t" {
		t.Errorf("partitioned table's key = %+v", r)
	}
}
