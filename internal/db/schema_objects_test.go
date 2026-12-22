package db

import (
	"context"
	"reflect"
	"strings"
	"testing"
)

func TestSchemaListsRoutinesTypesAndTriggers(t *testing.T) {
	f := newConsoleFixture(t)
	s := f.table + "_objects"
	t.Cleanup(func() { f.run("", "DROP SCHEMA IF EXISTS "+s+" CASCADE") })
	f.run("", `CREATE SCHEMA `+s+`;
		CREATE TYPE `+s+`.mood AS ENUM ('ok', 'it''s bad');
		CREATE DOMAIN `+s+`.age AS int DEFAULT 1 NOT NULL CONSTRAINT positive CHECK (VALUE > 0);
		CREATE TYPE `+s+`."Pair" AS (a int, "B" text);
		CREATE TYPE `+s+`.span AS RANGE (subtype = numeric);
		CREATE TABLE `+s+`.t (id int REFERENCES {t});
		CREATE FUNCTION `+s+`.touch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
		CREATE FUNCTION `+s+`.twice(n int) RETURNS int LANGUAGE sql AS 'SELECT n * 2';
		CREATE FUNCTION `+s+`.twice(n text) RETURNS text LANGUAGE sql AS 'SELECT n || n';
		CREATE PROCEDURE `+s+`.nothing() LANGUAGE sql AS '';
		CREATE TRIGGER on_insert BEFORE INSERT ON `+s+`.t FOR EACH ROW EXECUTE FUNCTION `+s+`.touch();
		ALTER TABLE `+s+`.t DISABLE TRIGGER on_insert`)

	resp, err := f.m.GetSchema(context.Background(), false)
	if err != nil {
		t.Fatal(err)
	}
	var got SchemaInfo
	for _, sc := range resp.Schemas {
		if sc.Name == s {
			got = sc
		}
	}

	if len(got.Tables) != 1 || len(got.Tables[0].Keys) != 1 {
		t.Fatalf("tables = %+v", got.Tables)
	}
	target := KeyTarget{Schema: "public", Table: f.table, Columns: []string{"id"}}
	if ref := got.Tables[0].Keys[0].References; ref == nil || !reflect.DeepEqual(*ref, target) {
		t.Errorf("foreign key points to %+v, want %+v", ref, target)
	}

	var routines []string
	for _, r := range got.Routines {
		if r.OID == 0 {
			t.Errorf("%s has no OID", r.Name)
		}
		routines = append(routines, r.Kind+" "+r.Name+"("+r.Arguments+") "+r.Returns)
	}
	want := "procedure nothing() |function touch() trigger|function twice(n integer) integer|function twice(n text) text"
	if g := strings.Join(routines, "|"); g != want {
		t.Errorf("routines = %s, want %s", g, want)
	}

	types := map[string]string{}
	for _, ty := range got.Types {
		types[ty.Kind] = ty.Definition
	}
	for kind, def := range map[string]string{
		"enum":      `create type ` + s + `.mood as enum ('ok', 'it''s bad');`,
		"domain":    `create domain ` + s + `.age as integer default 1 not null constraint positive CHECK (VALUE > 0);`,
		"composite": `create type ` + s + `."Pair" as (a integer, "B" text);`,
		"range":     `create type ` + s + `.span as range (subtype = numeric);`,
	} {
		if types[kind] != def {
			t.Errorf("%s = %s, want %s", kind, types[kind], def)
		}
	}
	if len(got.Types) != 4 {
		t.Errorf("types = %+v, want no row types of tables", got.Types)
	}

	// The foreign key's own triggers are not listed.
	trs := got.Tables[0].Triggers
	if len(trs) != 1 || trs[0].Name != "on_insert" || trs[0].Enabled || !strings.HasPrefix(trs[0].Definition, "CREATE TRIGGER on_insert BEFORE INSERT") {
		t.Errorf("triggers = %+v", trs)
	}
}

// The structure dialogs send all their statements at once and count on this.
func TestStatementsWithoutConsoleAreAtomic(t *testing.T) {
	f := newConsoleFixture(t)
	_, err := f.m.ExecuteQuery(context.Background(), QueryRequest{
		SQL: "ALTER TABLE " + f.table + " ADD extra int; ALTER TABLE " + f.table + " DROP no_such_column", Limit: 1})
	if err == nil {
		t.Fatal("the second statement must fail")
	}
	for _, c := range f.run("", "SELECT * FROM {t}").Columns {
		if c.Name == "extra" {
			t.Error("the first statement stayed")
		}
	}
}
