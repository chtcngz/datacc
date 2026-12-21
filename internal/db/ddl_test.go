package db

import (
	"strings"
	"testing"
)

func TestFormatTableDDL(t *testing.T) {
	cols := []DDLColumn{
		{Name: "id", Type: "uuid", NotNull: true, Default: "gen_random_uuid()"},
		{Name: "email", Type: "text", NotNull: true},
		{Name: "bio", Type: "text"},
	}
	cons := []DDLConstraint{
		{Name: "users_pkey", Def: "PRIMARY KEY (id)"},
		{Name: "users_email_key", Def: "UNIQUE (email)"},
	}
	idxs := []string{
		`CREATE INDEX idx_users_bio ON public.users USING btree (bio)`,
	}

	got := FormatTableDDL("public", "users", "table", cols, cons, idxs)
	wantParts := []string{
		`CREATE TABLE "public"."users" (`,
		`"id" uuid DEFAULT gen_random_uuid() NOT NULL`,
		`"email" text NOT NULL`,
		`"bio" text`,
		`CONSTRAINT "users_pkey" PRIMARY KEY (id)`,
		`CONSTRAINT "users_email_key" UNIQUE (email)`,
		`CREATE INDEX idx_users_bio ON public.users USING btree (bio);`,
	}
	for _, part := range wantParts {
		if !strings.Contains(got, part) {
			t.Fatalf("DDL missing %q:\n%s", part, got)
		}
	}
}
