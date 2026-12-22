package db

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
)

func TestImportRowsAllOrNothing(t *testing.T) {
	f := newConsoleFixture(t)
	ctx := context.Background()
	made := f.table + "_New"
	t.Cleanup(func() { f.run("", `DROP TABLE IF EXISTS "`+made+`"`) })
	count := func(table string) any { return f.run("", `SELECT count(*) FROM "`+table+`"`).Rows[0][0] }

	resp, err := f.m.ImportRows(ctx, ImportRequest{Schema: "public", Table: f.table, Columns: []string{"name", "id"}},
		strings.NewReader("\"o\"\"ne\nline\",10\n\"\",11\n,12\n"))
	if err != nil || resp.Rows != 3 {
		t.Fatalf("resp = %+v, err = %v", resp, err)
	}
	got := f.run("", "SELECT name FROM {t} WHERE id >= 10 ORDER BY id").Rows
	if got[0][0] != "o\"ne\nline" || got[1][0] != "" || got[2][0] != nil {
		t.Errorf("rows = %q", got)
	}

	_, err = f.m.ImportRows(ctx, ImportRequest{Schema: "public", Table: made, Columns: []string{"id"},
		CreateSQL: `CREATE TABLE "` + made + `" (id int)`}, strings.NewReader("1\nx\n"))
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) || !strings.Contains(pgErr.Detail, "line 2, column id") {
		t.Fatalf("err = %#v, want the line and column", err)
	}
	if r := f.run("", `SELECT to_regclass('"`+made+`"')::text`); r.Rows[0][0] != nil {
		t.Error("the table of a failed import stayed")
	}

	if _, err := f.m.ImportRows(ctx, ImportRequest{Schema: "public", Table: made, Columns: []string{"id"},
		CreateSQL: `CREATE TABLE "` + made + `" (id int)`}, strings.NewReader("1\n2\n")); err != nil {
		t.Fatal(err)
	}
	if n := count(made); n != int64(2) && n != "2" {
		t.Errorf("count = %v", n)
	}
	var bad *BadRequestError
	if _, err := f.m.ImportRows(ctx, ImportRequest{Schema: "public", Table: made}, strings.NewReader("")); !errors.As(err, &bad) {
		t.Errorf("no columns: err = %v", err)
	}
}
