package db

import "testing"

func TestReadsTableTwice(t *testing.T) {
	cases := map[string]bool{
		`SELECT * FROM orders`:                                                                     false,
		`SELECT orders.id, orders.note FROM orders`:                                                false,
		`SELECT a.id, orders.note FROM a, orders`:                                                  false,
		`SELECT * FROM orders WHERE id IN (SELECT max(id) FROM orders)`:                            false,
		`SELECT * FROM orders o JOIN orders_old x ON x.id = o.id`:                                  false,
		`SELECT a.id, b.note FROM orders a JOIN orders b ON a.id = b.id`:                           true,
		`SELECT a.id, b.note FROM orders a, public.orders b`:                                       true,
		`select a.id, b.note from "public"."orders" a left join "orders" b on true`:                true,
		`SELECT a.id, b.note FROM (SELECT id FROM orders WHERE id > 1) a JOIN orders b USING (id)`: true,
	}
	for sql, want := range cases {
		if got := readsTableTwice(sql, "orders"); got != want {
			t.Errorf("%s: got %v", sql, got)
		}
	}
}

func TestStatementAt(t *testing.T) {
	if got := statementAt("select 1; select 2;", 1, 2); got != " select 2" {
		t.Errorf("got %q", got)
	}
	if got := statementAt("select ';'", 0, 1); got != "select ';'" {
		t.Errorf("got %q", got)
	}
}
