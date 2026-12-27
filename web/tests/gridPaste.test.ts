import assert from 'node:assert/strict';
import test from 'node:test';
import { describePaste, planPaste, readPaste, rememberCopy, type PasteTarget } from '../src/gridPaste.ts';
import { parseRowKey } from '../src/gridSelection.ts';
import { setCellValues } from '../src/pendingEdits.ts';
import { emptyPendingChanges } from '../src/sqlPreview.ts';
import type { QueryResponse } from '../src/types.ts';

const stored = [
  [1, 'a', true, null],
  [2, 'b', false, { x: 1 }],
  [3, 'c', null, null],
  [4, 'd', null, null],
];
const column = (name: string, dataType: string, nullable = true, generated = false) => ({ name, dataType, nullable, generated });
const target = (rows: string[], cols: number[], over: Partial<PasteTarget> = {}): PasteTarget => ({
  columns: [column('id', 'int4', false, true), column('name', 'text', false), column('ok', 'bool'), column('data', 'jsonb')],
  order: { rows: ['iN1', 'iN2', 'e0', 'e1', 'e2', 'e3'], cols: [0, 1, 2, 3] },
  selected: { rows, cols },
  rowRef: parseRowKey,
  editable: () => true,
  stored: (r, c) => stored[r][c],
  canAddRows: true,
  ...over,
});
const values = (plan: ReturnType<typeof planPaste>) => plan.existing.map((e) => [e.rowIndex, e.colIndex, e.value]);

test('one value fills every selected cell', () => {
  const plan = planPaste(readPaste('x'), target(['e0', 'e1', 'e2'], [1]));
  assert.deepEqual(values(plan), [[0, 1, 'x'], [1, 1, 'x'], [2, 1, 'x']]);
  assert.equal(describePaste(plan), 'Pasted 3 cells');
});

test('a block goes from the selected cell on, and is repeated over a selection it fits into', () => {
  const block = readPaste('p\ttrue\r\nq\tf\r\n');
  assert.deepEqual(values(planPaste(block, target(['e1'], [1]))), [[1, 1, 'p'], [1, 2, true], [2, 1, 'q'], [2, 2, false]]);
  assert.deepEqual(
    values(planPaste(block, target(['e0', 'e1', 'e2', 'e3'], [1, 2]))).map(([r, c, v]) => (c === 1 ? `${r}${v}` : '')).join(''),
    '0p1q2p3q',
  );
});

test('rows without a place below become NEW rows, columns without one are left out', () => {
  const plan = planPaste(readPaste('p\t\t\t9\nq\t\t\t9'), target(['e3'], [1]));
  assert.deepEqual(values(plan), [[3, 1, 'p'], [3, 2, null], [3, 3, null]]);
  assert.deepEqual(plan.added, [{ name: 'q', ok: null, data: null }]);
  assert.equal(describePaste(plan), 'Pasted 6 cells · 1 NEW row · 2 left out');
  assert.equal(planPaste(readPaste('p\nq'), target(['e3'], [1], { canAddRows: false })).skipped, 1);
});

test('rows pasted into a NEW row do not run on into stored ones, and get their own keys', () => {
  rememberCopy('INSERT …;\nINSERT …;\n', [[1, 'a'], [2, 'b'], [3, 'c']]);
  const plan = planPaste(readPaste('INSERT …;\r\nINSERT …;\r\n'), target(['iN2'], [0]));
  assert.deepEqual(plan.existing, []);
  assert.deepEqual(plan.inserts, [{ tempId: 'N2', colName: 'name', value: 'a' }]);
  assert.deepEqual(plan.added, [{ name: 'b' }, { name: 'c' }]);
  // Keys from elsewhere were typed on purpose.
  assert.deepEqual(planPaste(readPaste('7\tz'), target(['iN1'], [0])).inserts.map((i) => i.value), ['7', 'z']);
});

test('a copied NULL is NULL, and a text of that name is a text', () => {
  rememberCopy('NULL', [[null]]);
  assert.deepEqual(values(planPaste(readPaste('NULL'), target(['e0'], [2]))), [[0, 2, null]]);
  rememberCopy('other', [['other']]);
  assert.deepEqual(values(planPaste(readPaste('NULL'), target(['e0'], [1]))), [[0, 1, 'NULL']]);
});

test('cells that were not selected when copied are left as they are', () => {
  rememberCopy('u\t\n\tv', [['u', undefined], [undefined, true]]);
  assert.deepEqual(values(planPaste(readPaste('u\t\n\tv'), target(['e0'], [1]))), [[0, 1, 'u'], [1, 2, true]]);
});

test('a value that does not fit stops the whole paste', () => {
  assert.throws(() => planPaste(readPaste('x\ttrue\ny\tmaybe'), target(['e0'], [1])), /ok, "maybe": Boolean/);
  rememberCopy('NULL', [[null]]);
  assert.throws(() => planPaste(readPaste('NULL'), target(['e0'], [1])), /name cannot be NULL/);
  // An empty cell of a spreadsheet is an empty text where there can be no NULL.
  assert.deepEqual(values(planPaste(readPaste('\ttrue'), target(['e0'], [1])))[0], [0, 1, '']);
});

test('cells that cannot be edited are left out', () => {
  const plan = planPaste(readPaste('5\tx'), target(['e0'], [0], { editable: (_r, c) => c !== 0 }));
  assert.deepEqual(values(plan), [[0, 1, 'x']]);
  assert.equal(describePaste(planPaste(readPaste('5'), target(['e0'], [0], { editable: () => false }))), 'Nothing pasted: these cells cannot be edited');
});

test('lines without a tab are a column; a JSON text can be one value', () => {
  assert.deepEqual(readPaste('a\n\nb\n').rows, [['a'], [null], ['b']]);
  assert.equal(readPaste('{\n"a": 1\n}', () => true).rows.length, 1);
});

test('pasting what is there already stages nothing', () => {
  const result = { rows: stored, columns: target([], []).columns } as unknown as QueryResponse;
  const pending = setCellValues(emptyPendingChanges(), result, planPaste(readPaste('2\tb\tfalse\t"{""x"":1}"'), target(['e1'], [0])));
  assert.deepEqual(pending.updates, {});
  const next = setCellValues(pending, result, { existing: [{ rowIndex: 1, colIndex: 1, value: 'z' }], inserts: [] }, [{ tempId: 't', values: { name: 'n' } }]);
  assert.deepEqual(next.updates, { 1: { name: 'z' } });
  assert.equal(next.inserts.length, 1);
});

const prices = (text: string, rows = ['e0'], commaDecimals = false, dataType = 'numeric') =>
  planPaste(readPaste(text), target(rows, [1], { columns: [column('id', 'int4'), column('price', dataType), column('ok', 'text'), column('data', 'text')], commaDecimals }))
    .existing.map((e) => e.value);

test('numbers of a spreadsheet are read the way it wrote them', () => {
  assert.deepEqual(prices('10,5'), ['10.5']);
  assert.deepEqual(prices('-0,125'), ['-0.125']);
  assert.deepEqual(prices('1.234,50'), ['1234.50']);
  assert.deepEqual(prices('1.234.567,8', ['e0'], false, 'float8'), ['1234567.8']);
  assert.deepEqual(prices('1,234.50'), ['1234.50']);
  assert.deepEqual(prices('1,234,567'), ['1234567']);
  assert.deepEqual(prices('10.5'), ['10.5']);
  assert.deepEqual(prices('10.500'), ['10.500']);
  assert.deepEqual(prices('1e5'), ['1e5']);
});

test('a number that could be two is settled by the others, then by this computer, else it is refused', () => {
  assert.deepEqual(prices('10,500\n3,5\n2.000'), ['10.500', '3.5', '2000']);
  assert.deepEqual(prices('10,500\n1,234.5'), ['10500', '1234.5']);
  assert.deepEqual(prices('10,500', ['e0'], true), ['10.500']);
  assert.throws(() => prices('10,500'), /price, "10,500": could be 10\.500 or 10500/);
  assert.throws(() => prices('10,500\n3,5\n1,234.5'), /could be/);
});

test('a comma stays where the column is no number with decimals, or the cell came from a grid', () => {
  assert.deepEqual(prices('10,5', ['e0'], true, 'text'), ['10,5']);
  assert.deepEqual(prices('{1,5}', ['e0'], true, 'numeric[]'), ['{1,5}']);
  rememberCopy('10,5', [['10,5']]);
  assert.deepEqual(prices('10,5'), ['10,5']);
  rememberCopy('-', [['-']]);
});
