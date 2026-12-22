import assert from 'node:assert/strict';
import test from 'node:test';
import {
  EMPTY_SELECTION,
  extendSelection,
  isRowSelected,
  moveSelection,
  parseRowKey,
  selectAll,
  selectCell,
  selectionToTSV,
  startSelection,
  tabSelection,
  summarizeSelection,
  type GridHit,
  type GridOrder,
  type GridSelection,
} from '../src/gridSelection.ts';

const order: GridOrder = { rows: ['iNEW', 'e0', 'e1', 'e2', 'e3'], cols: [0, 1, 2] };
const cell = (row: string, col: number): GridHit => ({ kind: 'cell', row, col });
const row = (r: string): GridHit => ({ kind: 'row', row: r, col: 0 });
const column = (col: number): GridHit => ({ kind: 'column', row: 'iNEW', col });
const click = (hit: GridHit, sel = EMPTY_SELECTION) => startSelection(sel, order, hit, false);
const ctrl = (sel: GridSelection, hit: GridHit) => startSelection(sel, order, hit, true);
const shift = (sel: GridSelection, hit: GridHit) => extendSelection(sel, order, hit);
const rows = (sel: GridSelection, o = order) => summarizeSelection(sel, o).rows;

test('a click on a row number selects the whole row', () => {
  const sel = click(row('e1'));
  assert.deepEqual(summarizeSelection(sel, order), { rows: ['e1'], cols: [0, 1, 2], cellCount: 3 });
  assert.equal(isRowSelected(sel, order, 'e1'), true);
  assert.deepEqual(sel.lead, { row: 'e1', col: 0 });
});

test('a plain click replaces the selection', () => {
  assert.deepEqual(rows(click(row('e2'), click(row('e1')))), ['e2']);
});

test('Ctrl+click adds rows and takes them away', () => {
  let sel = ctrl(ctrl(click(row('e3')), row('e0')), row('e1'));
  assert.deepEqual(rows(sel), ['e0', 'e1', 'e3']);
  sel = ctrl(sel, row('e0'));
  assert.deepEqual(rows(sel), ['e1', 'e3']);
  assert.deepEqual(sel.lead, { row: 'e1', col: 0 }, 'the active cell stays inside the selection');
});

test('Ctrl+click on the only selected row leaves nothing selected', () => {
  const sel = ctrl(click(row('e1')), row('e1'));
  assert.equal(sel.cells.size, 0);
  assert.equal(sel.lead, null);
});

test('Shift+click selects a range that can shrink and turn around', () => {
  let sel = shift(click(row('e1')), row('e3'));
  assert.deepEqual(rows(sel), ['e1', 'e2', 'e3']);
  sel = shift(sel, row('e2'));
  assert.deepEqual(rows(sel), ['e1', 'e2']);
  sel = shift(sel, row('iNEW'));
  assert.deepEqual(rows(sel), ['iNEW', 'e0', 'e1']);
});

test('a range after Ctrl+click keeps what was selected before', () => {
  const sel = shift(ctrl(click(row('iNEW')), row('e2')), row('e3'));
  assert.deepEqual(rows(sel), ['iNEW', 'e2', 'e3']);
});

test('cells form a rectangle, and Ctrl takes a part of a row away', () => {
  const sel = shift(click(cell('e0', 2)), cell('e1', 1));
  assert.deepEqual(summarizeSelection(sel, order), { rows: ['e0', 'e1'], cols: [1, 2], cellCount: 4 });
  const partial = ctrl(click(row('e0')), cell('e0', 1));
  assert.deepEqual([...partial.cells.get('e0')!], [0, 2]);
  assert.equal(isRowSelected(partial, order, 'e0'), false);
});

test('columns are selected and toggled', () => {
  const sel = ctrl(EMPTY_SELECTION, column(1));
  assert.deepEqual(summarizeSelection(sel, order), { rows: order.rows, cols: [1], cellCount: 5 });
  assert.equal(ctrl(sel, column(1)).cells.size, 0);
  assert.deepEqual(summarizeSelection(shift(sel, column(2)), order).cols, [1, 2]);
});

test('filtered rows and hidden columns do not count as selected', () => {
  const sel = selectAll(EMPTY_SELECTION, order);
  assert.deepEqual(summarizeSelection(sel, { rows: ['e2', 'e0'], cols: [2] }), {
    rows: ['e2', 'e0'],
    cols: [2],
    cellCount: 2,
  });
});

test('arrows move the active cell, Shift extends, the edges hold', () => {
  let sel = selectCell({ row: 'e0', col: 1 });
  sel = moveSelection(sel, order, 1, 0, false);
  assert.deepEqual(sel.lead, { row: 'e1', col: 1 });
  sel = moveSelection(sel, order, 1, 1, true);
  assert.equal(summarizeSelection(sel, order).cellCount, 4);
  sel = moveSelection(sel, order, Infinity, -Infinity, false);
  assert.deepEqual(sel.lead, { row: 'e3', col: 0 });
  assert.deepEqual(moveSelection(sel, order, 1, -1, false).lead, { row: 'e3', col: 0 });
});

test('arrows skip a hidden column', () => {
  const sel = moveSelection(selectCell({ row: 'e0', col: 0 }), { ...order, cols: [0, 2] }, 0, 1, false);
  assert.deepEqual(sel.lead, { row: 'e0', col: 2 });
});

test('Shift+arrow after a row click extends by whole rows', () => {
  const sel = moveSelection(click(row('e1')), order, 1, 0, true);
  assert.deepEqual(summarizeSelection(sel, order), { rows: ['e1', 'e2'], cols: [0, 1, 2], cellCount: 6 });
});

test('copied cells are tab-separated, with gaps for unselected ones', () => {
  const sel = ctrl(click(cell('e0', 0)), cell('e1', 1));
  const text = (r: string, c: number) => (c === 1 ? 'a\tb "c"' : `${r}${c}`);
  assert.equal(selectionToTSV(sel, summarizeSelection(sel, order), text), 'e00\t\n\t"a\tb ""c"""');
});

test('row keys', () => {
  assert.deepEqual(parseRowKey('e12'), { kind: 'existing', rowIndex: 12 });
  assert.deepEqual(parseRowKey('ie1'), { kind: 'insert', tempId: 'e1' });
});

test('selecting and extending over a full page is quick', () => {
  const big: GridOrder = {
    rows: Array.from({ length: 5000 }, (_, i) => `e${i}`),
    cols: Array.from({ length: 50 }, (_, i) => i),
  };
  const started = performance.now();
  let sel = startSelection(EMPTY_SELECTION, big, cell('e0', 0), false);
  for (let i = 1; i <= 100; i++) sel = extendSelection(sel, big, cell(`e${i * 49}`, 49));
  assert.equal(summarizeSelection(sel, big).cellCount, 4901 * 50);
  assert.ok(performance.now() - started < 2000);
});

test('Tab goes on to the next row and leaves the grid at its ends', () => {
  const order = { rows: ['e0', 'e1'], cols: [0, 2] };
  const next = (row: string, col: number, dir: 1 | -1) => tabSelection(selectCell({ row, col }), order, dir)?.lead ?? null;
  assert.deepEqual(next('e0', 0, 1), { row: 'e0', col: 2 });
  assert.deepEqual(next('e0', 2, 1), { row: 'e1', col: 0 });
  assert.deepEqual(next('e1', 0, -1), { row: 'e0', col: 2 });
  assert.equal(next('e1', 2, 1), null);
  assert.equal(next('e0', 0, -1), null);
});
