package db

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strconv"
	"testing"
	"time"
)

func TestInDatabaseNotConnected(t *testing.T) {
	m := NewManager(context.Background(), ConnectParams{})
	if _, err := m.InDatabase(context.Background(), "orders"); !errors.Is(err, ErrNotConnected) {
		t.Fatalf("err = %v, want ErrNotConnected", err)
	}
	if s, err := m.InDatabase(context.Background(), ""); err != nil || s != Session(m) {
		t.Fatalf("the empty name must be the connected database, got %v, %v", s, err)
	}
}

// realServerParams skips the test unless DATACC_TEST_PG_HOST (and _PORT, _PASSWORD; user postgres)
// names a real server.
func realServerParams(t *testing.T) ConnectParams {
	t.Helper()
	host := os.Getenv("DATACC_TEST_PG_HOST")
	if host == "" {
		t.Skip("DATACC_TEST_PG_HOST not set")
	}
	port, _ := strconv.Atoi(os.Getenv("DATACC_TEST_PG_PORT"))
	return ConnectParams{Host: host, Port: port, User: "postgres", Password: os.Getenv("DATACC_TEST_PG_PASSWORD"), Database: "postgres"}
}

func TestInDatabaseRealServer(t *testing.T) {
	params := realServerParams(t)
	ctx := context.Background()
	m := NewManager(ctx, params)
	defer m.Close()

	exec := func(s Session, sql string) QueryResponse {
		t.Helper()
		r, err := s.ExecuteQuery(ctx, QueryRequest{SQL: sql, Limit: 10})
		if err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
		return r
	}
	name := fmt.Sprintf("datacc test %d", time.Now().UnixNano()) // a name that needs quoting
	exec(m, `CREATE DATABASE "`+name+`"`)
	t.Cleanup(func() {
		c := NewManager(ctx, params)
		defer c.Close()
		_, _ = c.ExecuteQuery(ctx, QueryRequest{SQL: `DROP DATABASE "` + name + `" WITH (FORCE)`, Limit: 1})
	})

	other, err := m.InDatabase(ctx, name)
	if err != nil {
		t.Fatal(err)
	}
	if again, _ := m.InDatabase(ctx, name); again != other {
		t.Error("the database was opened twice")
	}
	exec(other, `CREATE TYPE mood AS ENUM ('ok'); CREATE TABLE only_here (id int PRIMARY KEY, m mood); INSERT INTO only_here VALUES (1, 'ok')`)
	if r := exec(other, `SELECT current_database(), m FROM only_here`); r.Rows[0][0] != name || r.Columns[1].DataType != "mood" {
		t.Errorf("unexpected result: %+v", r)
	}
	if _, err := m.ExecuteQuery(ctx, QueryRequest{SQL: `SELECT * FROM only_here`, Limit: 1}); err == nil {
		t.Error("the table is seen from the connected database")
	}

	for _, s := range []Session{m, other} {
		sc, err := s.GetSchema(ctx, false)
		if err != nil {
			t.Fatal(err)
		}
		listed := false
		for _, d := range sc.Databases {
			listed = listed || d.Name == name && d.Connectable
		}
		if !listed || sc.TotalDatabases != len(sc.Databases) {
			t.Errorf("%s: databases = %+v (total %d)", sc.Database, sc.Databases, sc.TotalDatabases)
		}
	}

	// A query of another database is cancelled through the one registry.
	done := make(chan error, 1)
	go func() {
		_, err := other.ExecuteQuery(ctx, QueryRequest{QueryID: "slow", SQL: `SELECT pg_sleep(20)`, Limit: 1})
		done <- err
	}()
	deadline := time.Now().Add(5 * time.Second)
	for ok := false; !ok && time.Now().Before(deadline); time.Sleep(20 * time.Millisecond) {
		ok, _ = m.Cancel(ctx, "slow")
	}
	if err := <-done; !errors.Is(err, ErrQueryCancelled) {
		t.Errorf("cancel: err = %v", err)
	}

	if _, err := m.InDatabase(ctx, "no such database"); err == nil {
		t.Error("a database that does not exist was opened")
	}
	if _, err := m.Connect(ctx, params); err != nil {
		t.Fatal(err)
	}
	if fresh, err := m.InDatabase(ctx, name); err != nil || fresh == other {
		t.Errorf("a new connection must not keep the old pools: %v", err)
	}
}
