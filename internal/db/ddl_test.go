package db

import (
	"strings"
	"testing"
)

func TestFormatTableDDL(t *testing.T) {
	cols := []DDLColumn{
		{Name: "id", Type: "integer", NotNull: true, Default: "nextval('customers_id_seq'::regclass)"},
		{Name: "email", Type: "text", NotNull: true},
		{Name: "is_premium", Type: "boolean", NotNull: true, Default: "false"},
		{Name: "bio", Type: "text"},
	}
	cons := []DDLConstraint{
		{Name: "customers_pkey", Def: "PRIMARY KEY (id)"},
		{Name: "customers_email_key", Def: "UNIQUE (email)"},
		{Name: "customers_org_fk", Def: "FOREIGN KEY (org_id) REFERENCES orgs(id)"},
	}
	idxs := []string{
		`CREATE INDEX idx_customers_bio ON public.customers USING btree (bio)`,
	}

	got := FormatTableDDL("public", "customers", "table", "demo", cols, cons, idxs)
	wantParts := []string{
		"-- auto-generated definition",
		"create table customers",
		"serial\n        primary key,",
		"email",
		"not null\n        unique,",
		"boolean default false",
		"not null,",
		"constraint customers_org_fk\n        FOREIGN KEY (org_id) REFERENCES orgs(id)",
		"alter table customers\n    owner to demo;",
		"CREATE INDEX idx_customers_bio ON public.customers USING btree (bio);",
	}
	for _, part := range wantParts {
		if !strings.Contains(got, part) {
			t.Fatalf("DDL missing %q:\n%s", part, got)
		}
	}
}
