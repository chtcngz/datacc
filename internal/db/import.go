package db

import (
	"context"
	"errors"
	"io"
	"math"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
)

// ImportRequest is the first line of the POST /api/import body; the rows follow it.
type ImportRequest struct {
	Database string   `json:"database,omitempty"` // "": the connected database
	Schema   string   `json:"schema"`
	Table    string   `json:"table"`
	Columns  []string `json:"columns"`
	// CreateSQL makes the table first, in the same transaction.
	CreateSQL string `json:"createSql,omitempty"`
}

// ImportResponse matches the POST /api/import response body.
type ImportResponse struct {
	Rows       int64   `json:"rows"`
	DurationMs float64 `json:"durationMs"`
}

// ImportRows copies rows, in the CSV of COPY (an unquoted empty field is NULL), into a table. All of
// them go in or none.
func (m *Manager) ImportRows(ctx context.Context, req ImportRequest, rows io.Reader) (resp ImportResponse, err error) {
	if req.Schema == "" || req.Table == "" || len(req.Columns) == 0 {
		return ImportResponse{}, newBadRequest("schema, table and columns are required")
	}
	pool, err := m.getPool()
	if err != nil {
		return ImportResponse{}, err
	}
	transfers := m.getGuard().transfers
	if _, err := transfers.acquire(ctx, false, nil); err != nil {
		return ImportResponse{}, ErrQueryCancelled
	}
	defer transfers.release(false)
	if err := m.getGuard().monitor.rest(ctx); err != nil {
		return ImportResponse{}, ErrQueryCancelled
	}
	start := time.Now()
	outer := ctx
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	entry := &activeQuery{}
	defer func() {
		if busy := entry.gaveWay(); busy != nil && err != nil && outer.Err() == nil {
			err = busy
		}
	}()
	defer m.giveWay(ctx, pool, entry, cancel)()
	conn, err := pool.Acquire(ctx)
	if err != nil {
		return ImportResponse{}, err
	}
	defer conn.Release()
	restore, err := m.getGuard().limits.raiseTimeout(ctx, conn.Conn().PgConn(), transferTimeout)
	if err != nil {
		return ImportResponse{}, err
	}
	defer restore()
	tx, err := conn.Begin(ctx)
	if err != nil {
		return ImportResponse{}, err
	}
	// The request's context may be over, and the table must not stay locked.
	defer func() { _ = tx.Rollback(context.WithoutCancel(ctx)) }()

	if strings.TrimSpace(req.CreateSQL) != "" {
		if _, err := tx.Exec(ctx, req.CreateSQL); err != nil {
			return ImportResponse{}, err
		}
	}
	quoted := make([]string, len(req.Columns))
	for i, c := range req.Columns {
		quoted[i] = QuoteIdent(c)
	}
	copySQL := "COPY " + QuoteIdent(req.Schema) + "." + QuoteIdent(req.Table) +
		" (" + strings.Join(quoted, ", ") + ") FROM STDIN WITH (FORMAT csv, ENCODING 'UTF8')"
	tag, err := tx.Conn().PgConn().CopyFrom(ctx, rows, copySQL)
	if err != nil {
		// Where names the line and column that failed.
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Detail == "" {
			pgErr.Detail = pgErr.Where
		}
		return ImportResponse{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return ImportResponse{}, err
	}
	return ImportResponse{
		Rows:       tag.RowsAffected(),
		DurationMs: math.Round(float64(time.Since(start).Microseconds())/10.0) / 100.0,
	}, nil
}
