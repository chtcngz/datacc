package db

import (
	"context"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// One locked table must not keep the whole tree from loading.
func TestSchemaLoadsWhileATableIsLocked(t *testing.T) {
	params := realServerParams(t)
	ctx := context.Background()
	c := other(t, params, "tree")
	mustExec(t, c, `DROP SCHEMA IF EXISTS tl CASCADE; CREATE SCHEMA tl;
		CREATE TABLE tl.held("Id" int PRIMARY KEY, code text UNIQUE DEFAULT 'x', up int REFERENCES tl.held);
		CREATE INDEX held_mix ON tl.held(code, lower(code));
		CREATE TABLE tl.free(id serial PRIMARY KEY, held int REFERENCES tl.held);
		CREATE FUNCTION tl.touch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
		CREATE TRIGGER held_when BEFORE UPDATE ON tl.held FOR EACH ROW WHEN (NEW.code IS NOT NULL) EXECUTE PROCEDURE tl.touch();`)
	t.Cleanup(func() { mustExec(t, other(t, params, "tree clean"), "DROP SCHEMA tl CASCADE") })
	m := NewManager(ctx, params)
	defer m.Close()

	read := func() map[string]TableInfo {
		t.Helper()
		start := time.Now()
		resp, err := m.GetSchema(ctx, false)
		if err != nil {
			t.Fatal(err)
		}
		// A lock taken between the look at the locks and the read costs one short wait, not the 5 s of the connection.
		if took := time.Since(start); took > time.Second {
			t.Errorf("waited %s", took)
		}
		out := map[string]TableInfo{}
		for _, s := range resp.Schemas {
			if s.Name == "tl" {
				for _, x := range s.Tables {
					out[x.Name] = x
				}
			}
		}
		return out
	}
	index := func(x TableInfo, name string) IndexInfo {
		for _, i := range x.Indexes {
			if i.Name == name {
				return i
			}
		}
		t.Fatalf("no index %s in %+v", name, x)
		return IndexInfo{}
	}

	before := read()["held"]
	if before.Locked || before.Columns[1].Default == nil || index(before, "held_mix").Definition == "" || len(before.Triggers) != 1 {
		t.Fatalf("not locked: %+v", before)
	}

	check := func(what string) {
		t.Helper()
		all := read()
		held, free := all["held"], all["free"]
		if !held.Locked || len(held.Columns) != 3 || len(held.Keys) != 3 || len(held.Triggers) != 1 {
			t.Errorf("%s: %+v", what, held)
		}
		if len(held.PrimaryKey) != 1 || held.PrimaryKey[0] != before.PrimaryKey[0] {
			t.Errorf("%s: primary key %v, was %v", what, held.PrimaryKey, before.PrimaryKey)
		}
		if i := index(held, "held_mix"); i.Definition != "" || len(i.Columns) != 2 || i.Columns[0] != "code" || i.Columns[1] != "(expression)" {
			t.Errorf("%s: %+v", what, i)
		}
		if free.Locked || free.Columns[0].Default == nil || index(free, "free_pkey").Definition == "" {
			t.Errorf("%s: the other table: %+v", what, free)
		}
	}

	holder := other(t, params, "tree holder")
	mustExec(t, holder, "BEGIN; LOCK TABLE tl.held IN ACCESS EXCLUSIVE MODE")
	check("held")
	// Locked just after the locks were read: the first look does not know of it.
	looks := 0
	readLocked = func(ctx context.Context, pool *pgxpool.Pool) ([]uint32, error) {
		if looks++; looks == 1 {
			return []uint32{}, nil
		}
		return lockedRelations(ctx, pool)
	}
	defer func() { readLocked = lockedRelations }()
	check("locked meanwhile")
	if looks != 2 {
		t.Errorf("looked at the locks %d times", looks)
	}
	mustExec(t, holder, "ROLLBACK")

	// An ALTER TABLE that waits itself makes everyone else wait behind it.
	mustExec(t, holder, "BEGIN; SELECT * FROM tl.held")
	waiter := other(t, params, "tree waiter")
	done := make(chan error, 1)
	go func() {
		_, err := waiter.Exec(ctx, "ALTER TABLE tl.held ADD COLUMN later int", pgx.QueryExecModeSimpleProtocol)
		done <- err
	}()
	for start := time.Now(); !read()["held"].Locked; time.Sleep(20 * time.Millisecond) {
		if time.Since(start) > 5*time.Second {
			t.Fatal("the ALTER TABLE never waited")
		}
	}
	check("waiting")
	mustExec(t, holder, "ROLLBACK")
	if err := <-done; err != nil {
		t.Error(err)
	}
	if after := read()["held"]; after.Locked || len(after.Columns) != 4 {
		t.Errorf("after: %+v", after)
	}
}
