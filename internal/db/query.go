package db

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"math"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

type activeQuery struct {
	mu        sync.Mutex
	queryID   string
	pid       uint32
	pgConn    *pgconn.PgConn
	cancel    context.CancelFunc
	keepConn  bool // a console's: cancelling must not cost it its connection
	cancelled bool
	busy      *BusyError // it was stopped to give way
	done      bool
	rested    time.Duration // before it began, to give way
	notices   []string
	queue     *slots // while it waits for its turn
	waiter    *waiter
}

func (aq *activeQuery) setQueue(s *slots, w *waiter) {
	aq.mu.Lock()
	aq.queue, aq.waiter = s, w
	aq.mu.Unlock()
}

func (aq *activeQuery) addNotice(msg string) {
	aq.mu.Lock()
	aq.notices = append(aq.notices, msg)
	aq.mu.Unlock()
}

func (aq *activeQuery) drainNotices() []string {
	aq.mu.Lock()
	defer aq.mu.Unlock()
	if len(aq.notices) == 0 {
		return make([]string, 0)
	}
	out := make([]string, len(aq.notices))
	copy(out, aq.notices)
	return out
}

func (aq *activeQuery) wasCancelled() bool {
	aq.mu.Lock()
	defer aq.mu.Unlock()
	return aq.cancelled
}

func (aq *activeQuery) giveWay(why BusyError) {
	aq.mu.Lock()
	if aq.busy == nil {
		aq.busy = &why
	}
	aq.mu.Unlock()
}

func (aq *activeQuery) gaveWay() *BusyError {
	aq.mu.Lock()
	defer aq.mu.Unlock()
	return aq.busy
}

func (aq *activeQuery) markDone() {
	aq.mu.Lock()
	aq.done = true
	aq.pgConn = nil
	aq.mu.Unlock()
}

type queryRegistry struct {
	mu    sync.Mutex
	byID  map[string]*activeQuery
	byPID map[uint32]*activeQuery

	outcomes   map[string]ExportOutcome // of the latest exports
	outcomeIDs []string
}

// maxOutcomes is how many exports are remembered after their end.
const maxOutcomes = 100

func (r *queryRegistry) keepOutcome(id string, o ExportOutcome) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.outcomes[id] = o
	r.outcomeIDs = append(r.outcomeIDs, id)
	if len(r.outcomeIDs) > maxOutcomes {
		delete(r.outcomes, r.outcomeIDs[0])
		r.outcomeIDs = r.outcomeIDs[1:]
	}
}

func (r *queryRegistry) outcome(id string) *ExportOutcome {
	r.mu.Lock()
	defer r.mu.Unlock()
	if o, ok := r.outcomes[id]; ok {
		return &o
	}
	return nil
}

func newQueryRegistry() *queryRegistry {
	return &queryRegistry{
		byID:  make(map[string]*activeQuery),
		byPID: make(map[uint32]*activeQuery),

		outcomes: make(map[string]ExportOutcome),
	}
}

func (r *queryRegistry) register(aq *activeQuery) {
	r.mu.Lock()
	r.byID[aq.queryID] = aq
	if aq.pid != 0 {
		r.byPID[aq.pid] = aq
	}
	r.mu.Unlock()
}

// attach names the connection the query runs on from now on.
func (r *queryRegistry) attach(aq *activeQuery, conn *pgconn.PgConn, keepConn bool) {
	aq.mu.Lock()
	aq.pid, aq.pgConn, aq.keepConn = conn.PID(), conn, keepConn
	aq.mu.Unlock()
	r.mu.Lock()
	r.byPID[conn.PID()] = aq
	r.mu.Unlock()
}

// detach is for a query that goes back to the queue, or is about to end.
func (r *queryRegistry) detach(aq *activeQuery) {
	aq.mu.Lock()
	pid := aq.pid
	aq.pid, aq.pgConn = 0, nil
	aq.mu.Unlock()
	r.mu.Lock()
	if r.byPID[pid] == aq {
		delete(r.byPID, pid)
	}
	r.mu.Unlock()
}

func (r *queryRegistry) unregister(aq *activeQuery) {
	aq.markDone()
	r.mu.Lock()
	if cur, ok := r.byID[aq.queryID]; ok && cur == aq {
		delete(r.byID, aq.queryID)
	}
	if aq.pid != 0 {
		if cur, ok := r.byPID[aq.pid]; ok && cur == aq {
			delete(r.byPID, aq.pid)
		}
	}
	r.mu.Unlock()
}

func (r *queryRegistry) get(queryID string) (*activeQuery, bool) {
	r.mu.Lock()
	aq, ok := r.byID[queryID]
	r.mu.Unlock()
	return aq, ok
}

func (r *queryRegistry) snapshot() []*activeQuery {
	r.mu.Lock()
	out := make([]*activeQuery, 0, len(r.byID))
	for _, aq := range r.byID {
		out = append(out, aq)
	}
	r.mu.Unlock()
	return out
}

func (r *queryRegistry) addNotice(pid uint32, msg string) {
	r.mu.Lock()
	aq, ok := r.byPID[pid]
	r.mu.Unlock()
	if ok && aq != nil {
		aq.addNotice(msg)
	}
}

// ExecuteQuery runs SQL with the simple protocol, without modifying the user's SQL.
// Rows are capped during iteration; checking for the (limit+1)th row determines Truncated.
// It waits while Limits.MaxQueries others run.
func (m *Manager) ExecuteQuery(ctx context.Context, req QueryRequest) (resp QueryResponse, err error) {
	if strings.TrimSpace(req.SQL) == "" {
		return QueryResponse{}, fmt.Errorf("sql must not be empty")
	}
	if _, err := m.getPool(); err != nil {
		return QueryResponse{}, err
	}
	if req.QueryID = strings.TrimSpace(req.QueryID); req.QueryID == "" {
		req.QueryID = GenerateUUIDv4()
	}

	// Known from the start, so that a query can also be cancelled while it waits.
	qCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	entry := &activeQuery{queryID: req.QueryID, cancel: cancel}
	m.registry.register(entry)
	defer m.registry.unregister(entry)

	guard := m.getGuard()
	queue := guard.queries
	if err := guard.yielded.check(req.SQL); err != nil {
		return QueryResponse{}, err
	}
	fastOK := isSingleRead(req.SQL) && !req.InTransaction && !req.ManualTx
	var waited time.Duration
	for {
		fast := false
		if !endsTransaction(req.SQL) {
			start := time.Now()
			fast, err = queue.acquire(qCtx, fastOK, func(w *waiter) { entry.setQueue(queue, w) })
			entry.setQueue(nil, nil)
			waited += time.Since(start)
			if err != nil {
				return QueryResponse{}, ErrQueryCancelled
			}
		}
		resp, err = m.runQuery(qCtx, req, entry, fast)
		waited += entry.rested
		m.registry.detach(entry)
		if !endsTransaction(req.SQL) {
			queue.release(fast)
		}
		if fast && errors.Is(err, errLeaveFastLane) {
			fastOK = false
			continue
		}
		if busy := entry.gaveWay(); busy != nil && err != nil {
			guard.yielded.add(req.SQL)
			var ce *ConsoleError
			if errors.As(err, &ce) {
				return resp, &ConsoleError{Err: busy, TxStatus: ce.TxStatus}
			}
			return resp, busy
		}
		if ms := roundMs(waited); ms >= 1 {
			resp.QueuedMs = ms
		}
		return resp, err
	}
}

// errLeaveFastLane sends a query from the fast lane to the queue.
var errLeaveFastLane = errors.New("not a query for the fast lane")

func roundMs(d time.Duration) float64 {
	return math.Round(float64(d.Microseconds())/10.0) / 100.0
}

func (m *Manager) runQuery(ctx context.Context, req QueryRequest, entry *activeQuery, fast bool) (resp QueryResponse, err error) {
	sqlText := req.SQL
	limit := ClampLimit(req.Limit)
	pool, err := m.getPool()
	if err != nil {
		return QueryResponse{}, err
	}

	start := time.Now()
	l, err := m.lease(ctx, req.ConsoleRef)
	if err != nil {
		if errors.Is(err, context.Canceled) || entry.wasCancelled() {
			return QueryResponse{}, ErrQueryCancelled
		}
		return QueryResponse{}, err
	}
	defer l.release()
	defer func() {
		// A cancel that comes while the query is being prepared ends that step with an error of its own.
		if err != nil && entry.wasCancelled() {
			err = ErrQueryCancelled
		}
		err = l.fail(err)
	}()
	conn := l.conn

	m.markConnected(ctx, pool)

	pgConn := conn.PgConn()
	m.registry.attach(entry, pgConn, l.console != nil)

	if fast {
		if txStatusOf(conn) != TxIdle {
			return QueryResponse{}, errLeaveFastLane
		}
		restore, err := tightenTimeout(ctx, pgConn, fastLaneTimeout)
		if err != nil {
			return QueryResponse{}, errLeaveFastLane
		}
		defer restore()
	}

	if req.ManualTx && l.console != nil && txStatusOf(conn) == TxIdle && !controlsTransaction(sqlText) {
		if _, err := conn.Exec(ctx, "BEGIN"); err != nil {
			return QueryResponse{}, err
		}
	}

	if !endsTransaction(sqlText) {
		done, err := m.giveWay(ctx, pool, entry, func() { m.cancelEntry(context.WithoutCancel(ctx), entry) })
		if err != nil {
			return QueryResponse{}, err
		}
		defer done()
		entry.rested = time.Since(start)
		start = time.Now()
	}

	stop, err := newStopper(ctx, pool, conn, sqlText)
	if err != nil {
		return QueryResponse{}, err
	}
	// The server ignores a cancel request that comes before the query.
	if entry.wasCancelled() {
		return QueryResponse{}, ErrQueryCancelled
	}
	raw, omitted, err := readResults(ctx, pgConn, sqlText, req.Offset, limit, func(fds []pgconn.FieldDescription) []TypeInfo {
		return m.columnTypes(ctx, pool, fds)
	}, m.typeCache.Lookup, stop)
	if finishErr := stop.finish(ctx); err == nil {
		err = finishErr
	}
	if err != nil {
		if fast && !entry.wasCancelled() && ctx.Err() == nil && isStatementTimeout(err) {
			return QueryResponse{}, errLeaveFastLane
		}
		if isCancelledError(err, entry) {
			return QueryResponse{}, ErrQueryCancelled
		}
		return QueryResponse{}, err
	}
	if omitted > 0 {
		entry.addNotice(fmt.Sprintf("%d more results are not shown", omitted))
	}
	if slices.ContainsFunc(raw, func(r rawResult) bool { return r.SizeCapped }) {
		entry.addNotice(fmt.Sprintf("Only the first rows are shown: a run returns at most %d MB. Select fewer columns, use a smaller page, or export the result.", maxResultBytes>>20))
	}

	results := make([]ResultSet, len(raw))
	for i, r := range raw {
		if oids := sourceTables(r.origins); len(oids) > 0 && len(oids) <= maxSourceTables && txStatusOf(conn) != TxFailed {
			cats := make([]*tableCatalogInfo, len(oids))
			for t, oid := range oids {
				if cats[t], err = loadTableCatalogByOID(ctx, conn, oid); err != nil {
					break
				}
			}
			if err == nil {
				describeSources(&r.ResultSet, r.origins, cats, statementAt(sqlText, i, len(raw)+omitted))
			}
			err = nil
		}
		if *m.getGuard().limits.ReadOnly {
			makeReadOnly(&r.ResultSet)
		}
		results[i] = r.ResultSet
	}

	return QueryResponse{
		QueryID:     req.QueryID,
		ResultSet:   results[0],
		MoreResults: results[1:],
		Limit:       limit,
		DurationMs:  roundMs(time.Since(start)),
		Notices:     entry.drainNotices(),
		TxStatus:    l.txStatus(),
	}, nil
}

// maxResults caps the results kept of one run, for long scripts.
const maxResults = 100

// maxResultBytes caps the memory that the rows of one run take, about: a page of rows with large
// values would otherwise take all there is.
const maxResultBytes = 32 << 20

// cellOverhead is what a value takes beside its text.
const cellOverhead = 40

type rawResult struct {
	ResultSet
	origins []fieldOrigin
}

// readResults runs all statements of sqlText with the simple protocol. An error of any of them is
// the run's. At least one result is returned; omitted counts those beyond maxResults.
func readResults(
	ctx context.Context,
	conn *pgconn.PgConn,
	sqlText string,
	offset, limit int,
	typesOf func([]pgconn.FieldDescription) []TypeInfo,
	lookup TypeLookup,
	stop *stopper,
) (results []rawResult, omitted int, err error) {
	size := 0
	mrr := conn.Exec(ctx, sqlText)
	stopped := false
	defer func() {
		if closeErr := mrr.Close(); closeErr != nil && !stopped {
			err = closeErr
		}
		if len(results) == 0 { // nothing but comments
			results = append(results, rawResult{ResultSet: emptyResultSet()})
		}
	}()
	for mrr.NextResult() {
		rr := mrr.ResultReader()
		if len(results) == maxResults {
			omitted++
			_, _ = rr.Close()
			continue
		}
		fds := rr.FieldDescriptions()
		res := rawResult{ResultSet: emptyResultSet()}
		types := typesOf(fds)
		for i, fd := range fds {
			res.Columns = append(res.Columns, QueryColumn{Name: fd.Name, DataType: types[i].Name, TypeOID: fd.DataTypeOID})
			res.origins = append(res.origins, fieldOrigin{TableOID: fd.TableOID, TableAttributeNumber: fd.TableAttributeNumber})
		}
		for skipped := 0; rr.NextRow(); {
			if skipped < offset {
				skipped++
				continue
			}
			if len(res.Rows) >= limit {
				res.Truncated = true
				break
			}
			values := rr.Values()
			for _, v := range values {
				size += len(v) + cellOverhead
			}
			if size > maxResultBytes && len(res.Rows) > 0 {
				res.Truncated, res.SizeCapped = true, true
				break
			}
			row := make([]any, len(fds))
			for i := range fds {
				row[i] = ConvertValue(values[i], types[i], lookup)
			}
			res.Rows = append(res.Rows, row)
		}
		var tag pgconn.CommandTag
		rest := func() (err error) {
			tag, err = rr.Close()
			return err
		}
		var closeErr error
		if res.Truncated {
			closeErr = stop.drain(rest)
			stopped = stop.hasStopped()
		} else {
			closeErr = rest()
		}
		if closeErr != nil {
			return results, omitted, closeErr
		}
		res.RowCount = len(res.Rows)
		res.CommandTag = tag.String()
		if len(fds) == 0 {
			n := tag.RowsAffected()
			res.AffectedRows = &n
		}
		results = append(results, res)
	}
	return results, omitted, nil
}

func emptyResultSet() ResultSet {
	return ResultSet{Columns: make([]QueryColumn, 0), Rows: make([][]any, 0)}
}

// columnTypes looks up the columns' types, reading pg_type again for one created since.
func (m *Manager) columnTypes(ctx context.Context, pool *pgxpool.Pool, fds []pgconn.FieldDescription) []TypeInfo {
	for _, fd := range fds {
		if _, ok := m.typeCache.Lookup(fd.DataTypeOID); !ok {
			m.refreshTypeCache(ctx, pool)
			break
		}
	}
	types := make([]TypeInfo, len(fds))
	for i, fd := range fds {
		ti, ok := m.typeCache.Lookup(fd.DataTypeOID)
		if !ok {
			ti = TypeInfo{OID: fd.DataTypeOID, Name: fmt.Sprintf("oid:%d", fd.DataTypeOID), Delim: ','}
		}
		types[i] = ti
	}
	return types
}

// maxSourceTables bounds the tables of a join that are looked up.
const maxSourceTables = 10

// sourceTables returns the tables that a result's columns come from, in order of appearance.
func sourceTables(origins []fieldOrigin) []uint32 {
	var oids []uint32
	for _, o := range origins {
		if o.TableOID != 0 && !slices.Contains(oids, o.TableOID) {
			oids = append(oids, o.TableOID)
		}
	}
	return oids
}

// describeSources fills in the tables of the result and which of its columns can be edited.
func describeSources(r *ResultSet, origins []fieldOrigin, cats []*tableCatalogInfo, sql string) {
	for t, cat := range cats {
		meta, editable := evaluateResultTableMeta(origins, cat)
		if meta.Editable && readsTableTwice(sql, cat.Name) {
			reason := "The query reads the table more than once"
			meta.Editable, meta.ReadOnlyReason = false, &reason
			editable = make([]bool, len(origins))
		}
		if len(cats) == 1 {
			r.Table = meta
		} else {
			r.Tables = append(r.Tables, *meta)
		}
		for c, o := range origins {
			name, known := cat.ColumnNames[int16(o.TableAttributeNumber)]
			if o.TableOID != cat.OID || !known {
				continue
			}
			r.Columns[c].Source = &ColumnSource{Table: t, Column: name}
			r.Columns[c].Editable = editable[c]
		}
	}
}

// makeReadOnly is for the results of a read-only connection.
func makeReadOnly(r *ResultSet) {
	reason := "The connection is read-only"
	lock := func(t *ResultTableMeta) {
		if t.Editable {
			t.Editable, t.ReadOnlyReason = false, &reason
		}
	}
	if r.Table != nil {
		lock(r.Table)
	}
	for i := range r.Tables {
		lock(&r.Tables[i])
	}
	for i := range r.Columns {
		r.Columns[i].Editable = false
	}
}

type fieldOrigin struct {
	TableOID             uint32
	TableAttributeNumber uint16
}

type tableCatalogInfo struct {
	OID        uint32
	Schema     string
	Name       string
	RelKind    byte
	PrimaryKey []string
	PKAttNums  []int16
	Columns    []TableColumnMeta
	// ColumnNames are the names by attribute number.
	ColumnNames map[int16]string

	ForeignKeys  []TableRelation
	ReferencedBy []TableRelation
}

// evaluateResultTableMeta determines whether a query result backed by a single relation OID
// supports inline CRUD editing according to SPEC.md Section 5.4.
func evaluateResultTableMeta(fields []fieldOrigin, cat *tableCatalogInfo) (*ResultTableMeta, []bool) {
	colEditable := make([]bool, len(fields))
	if cat == nil {
		return nil, colEditable
	}

	pk := cat.PrimaryKey
	if pk == nil {
		pk = make([]string, 0)
	}
	cols := cat.Columns
	if cols == nil {
		cols = make([]TableColumnMeta, 0)
	}

	meta := &ResultTableMeta{
		Schema:     cat.Schema,
		Name:       cat.Name,
		PrimaryKey: pk,
		Columns:    cols,

		ForeignKeys:  append([]TableRelation{}, cat.ForeignKeys...),
		ReferencedBy: append([]TableRelation{}, cat.ReferencedBy...),
	}

	if cat.RelKind != 'r' && cat.RelKind != 'p' {
		reason := "Views and foreign tables are read-only"
		meta.Editable = false
		meta.ReadOnlyReason = &reason
		return meta, colEditable
	}

	if len(cat.PrimaryKey) == 0 || len(cat.PKAttNums) == 0 {
		reason := "Table has no primary key"
		meta.Editable = false
		meta.ReadOnlyReason = &reason
		return meta, colEditable
	}

	seenAtt := make(map[int16]bool, len(fields))
	hasDuplicate := false
	for _, fd := range fields {
		if fd.TableOID == cat.OID && fd.TableAttributeNumber > 0 {
			att := int16(fd.TableAttributeNumber)
			if seenAtt[att] {
				hasDuplicate = true
			}
			seenAtt[att] = true
		}
	}

	allPKPresent := true
	for _, pkAtt := range cat.PKAttNums {
		if !seenAtt[pkAtt] {
			allPKPresent = false
			break
		}
	}

	if !allPKPresent || hasDuplicate {
		reason := "Query result must include all primary key columns"
		meta.Editable = false
		meta.ReadOnlyReason = &reason
		return meta, colEditable
	}

	meta.Editable = true
	meta.ReadOnlyReason = nil
	for i, fd := range fields {
		if fd.TableOID == cat.OID && fd.TableAttributeNumber > 0 {
			colEditable[i] = true
		}
	}
	return meta, colEditable
}

func loadTableCatalogByOID(ctx context.Context, conn *pgx.Conn, oid uint32) (*tableCatalogInfo, error) {
	var schemaName, tableName, relKindStr string
	err := conn.QueryRow(ctx, `
		SELECT n.nspname, c.relname, c.relkind::text
		FROM pg_catalog.pg_class c
		JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
		WHERE c.oid = $1
	`, oid).Scan(&schemaName, &tableName, &relKindStr)
	if err != nil {
		return nil, err
	}
	var relKind byte
	if len(relKindStr) > 0 {
		relKind = relKindStr[0]
	}

	// Load primary key columns in exact index key order.
	pkRows, err := conn.Query(ctx, `
		SELECT a.attnum, a.attname
		FROM pg_catalog.pg_index i
		JOIN LATERAL unnest(i.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
		  ON k.ord <= i.indnkeyatts
		JOIN pg_catalog.pg_attribute a
		  ON a.attrelid = i.indrelid AND a.attnum = k.attnum
		WHERE i.indrelid = $1
		  AND i.indisprimary
		  AND NOT a.attisdropped
		ORDER BY k.ord
	`, oid)
	if err != nil {
		return nil, err
	}
	pkNames := make([]string, 0)
	pkAttNums := make([]int16, 0)
	pkSet := make(map[int16]bool)
	for pkRows.Next() {
		var attNum int16
		var attName string
		if err := pkRows.Scan(&attNum, &attName); err != nil {
			pkRows.Close()
			return nil, err
		}
		pkNames = append(pkNames, attName)
		pkAttNums = append(pkAttNums, attNum)
		pkSet[attNum] = true
	}
	if err := pkRows.Err(); err != nil {
		pkRows.Close()
		return nil, err
	}
	pkRows.Close()

	// Load column metadata including defaults/identity/generated flags.
	colRows, err := conn.Query(ctx, `
		SELECT a.attnum,
		       a.attname,
		       pg_catalog.format_type(a.atttypid, a.atttypmod) AS data_type,
		       NOT a.attnotnull AS nullable,
		       (a.atthasdef OR a.attidentity::text IN ('a', 'd') OR a.attgenerated::text <> '') AS has_default,
		       pg_catalog.pg_get_expr(ad.adbin, ad.adrelid) AS column_default
		FROM pg_catalog.pg_attribute a
		LEFT JOIN pg_catalog.pg_attrdef ad
		  ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
		WHERE a.attrelid = $1
		  AND a.attnum > 0
		  AND NOT a.attisdropped
		ORDER BY a.attnum
	`, oid)
	if err != nil {
		return nil, err
	}
	cols := make([]TableColumnMeta, 0)
	names := make(map[int16]string)
	for colRows.Next() {
		var attNum int16
		var colName, dataType string
		var nullable, hasDefault bool
		var colDefault *string
		if err := colRows.Scan(&attNum, &colName, &dataType, &nullable, &hasDefault, &colDefault); err != nil {
			colRows.Close()
			return nil, err
		}
		names[attNum] = colName
		cols = append(cols, TableColumnMeta{
			Name:         colName,
			Type:         dataType,
			Nullable:     nullable,
			HasDefault:   hasDefault,
			Default:      colDefault,
			IsPrimaryKey: pkSet[attNum],
		})
	}
	if err := colRows.Err(); err != nil {
		colRows.Close()
		return nil, err
	}
	colRows.Close()

	foreignKeys, referencedBy, err := loadRelations(ctx, conn, oid)
	if err != nil {
		return nil, err
	}

	return &tableCatalogInfo{
		OID:         oid,
		Schema:      schemaName,
		Name:        tableName,
		RelKind:     relKind,
		PrimaryKey:  pkNames,
		PKAttNums:   pkAttNums,
		Columns:     cols,
		ColumnNames: names,

		ForeignKeys:  foreignKeys,
		ReferencedBy: referencedBy,
	}, nil
}

// Cancel attempts to cancel the active query with the given queryId.
// Returns (true, nil) if an active query was found and cancellation was issued,
// or (false, nil) if the query was already finished or unknown.
func (m *Manager) Cancel(ctx context.Context, queryID string) (bool, error) {
	entry, ok := m.registry.get(queryID)
	if !ok {
		return false, nil
	}
	m.cancelEntry(ctx, entry)
	return true, nil
}

// CancelAll cancels all currently executing queries (used during graceful shutdown).
func (m *Manager) CancelAll() {
	entries := m.registry.snapshot()
	if len(entries) == 0 {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	for _, entry := range entries {
		m.cancelEntry(ctx, entry)
	}
}

func (m *Manager) cancelEntry(ctx context.Context, entry *activeQuery) {
	entry.mu.Lock()
	if entry.done {
		entry.mu.Unlock()
		return
	}
	entry.cancelled = true
	pgConn := entry.pgConn
	pid := entry.pid
	cancelFn := entry.cancel
	entry.mu.Unlock()

	cancelCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()

	sent := false
	if pgConn != nil {
		if err := pgConn.CancelRequest(cancelCtx); err == nil {
			sent = true
		}
	}
	if !sent && pid != 0 {
		if pool, err := m.getPool(); err == nil {
			_, _ = pool.Exec(cancelCtx, "SELECT pg_cancel_backend($1)", pid)
		}
	}
	if cancelFn != nil {
		if sent && entry.keepConn {
			// Ending the context closes the connection, and with it the user's transaction: only
			// for a server that does not react to the request.
			time.AfterFunc(cancelGrace, cancelFn)
			return
		}
		cancelFn()
	}
}

// cancelGrace is how long a console's query gets to end after a cancel request.
const cancelGrace = 3 * time.Second

func isCancelledError(err error, entry *activeQuery) bool {
	if entry != nil && entry.wasCancelled() {
		return true
	}
	return errors.Is(err, context.Canceled)
}

// isStatementTimeout tells whether the server ended the statement. It does that for its time limit,
// and for a cancel request; one of ours is seen by isCancelledError.
func isStatementTimeout(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == sqlStateCancelled
}

// QueryStatus tells whether a query waits for its turn, and behind how many.
func (m *Manager) QueryStatus(queryID string) QueryStatus {
	entry, ok := m.registry.get(queryID)
	if !ok {
		if o := m.registry.outcome(queryID); o != nil {
			return QueryStatus{State: "done", Export: o}
		}
		return QueryStatus{State: "unknown"}
	}
	entry.mu.Lock()
	queue, w := entry.queue, entry.waiter
	entry.mu.Unlock()
	if queue != nil {
		if pos := queue.position(w); pos > 0 {
			return QueryStatus{State: "queued", Position: pos}
		}
	}
	return QueryStatus{State: "running"}
}

// ClampLimit applies default (500) and upper bound (10000).
func ClampLimit(limit int) int {
	if limit <= 0 {
		return DefaultQueryLimit
	}
	if limit > MaxQueryLimit {
		return MaxQueryLimit
	}
	return limit
}

// GenerateUUIDv4 generates a random RFC 4122 UUIDv4 using crypto/rand.
func GenerateUUIDv4() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	b[6] = (b[6] & 0x0f) | 0x40 // version 4
	b[8] = (b[8] & 0x3f) | 0x80 // variant 10
	return fmt.Sprintf("%08x-%04x-%04x-%04x-%012x",
		b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}
