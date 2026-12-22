import assert from 'node:assert/strict';
import test from 'node:test';
import { axisNumbers, buildChart, defaultSpec, niceTicks, timeTicks, type ChartSpec } from '../src/chart.ts';
import type { QueryColumn } from '../src/types.ts';

const col = (name: string, dataType: string): QueryColumn => ({ name, dataType, typeOid: 0, editable: false });
const columns = [col('id', 'int4'), col('day', 'date'), col('city', 'text'), col('total', 'numeric'), col('n', 'int8')];
const rows = [
  [1, '2026-01-03', 'Izmir', '10.50', '2'],
  [2, '2026-01-01', 'Ankara', '1', '3'],
  [3, '2026-01-03', 'Ankara', '4', null],
  [4, null, 'Izmir', '7', '1'],
];
const spec = (over: Partial<ChartSpec>): ChartSpec => ({ type: 'bar', x: 2, ys: [3], aggregate: 'none', split: null, ...over });

test('the first guess', () => {
  assert.deepEqual(defaultSpec(columns), spec({ type: 'line', x: 1 }));
  assert.deepEqual(defaultSpec([col('name', 'text'), col('user_id', 'int4'), col('count', 'int8')]), spec({ x: 0, ys: [2] }));
  assert.deepEqual(defaultSpec([col('n', 'int8')]), spec({ x: 0, ys: [0] }));
  assert.equal(defaultSpec([col('a', 'text'), col('b', 'interval')]), null);
});

test('a bar for each row, in the order of the rows', () => {
  const chart = buildChart(columns, rows, spec({ ys: [3, null, 4] }));
  assert.deepEqual(chart.labels, ['Izmir', 'Ankara', 'Ankara', 'Izmir']);
  assert.deepEqual(chart.series, [
    { name: 'total', slot: 0, values: [10.5, 1, 4, 7] },
    { name: 'n', slot: 2, values: [2, 3, null, 1] },
  ]);
});

test('rows of the same X are joined', () => {
  const of = (aggregate: ChartSpec['aggregate'], ys = [3]) => buildChart(columns, rows, spec({ aggregate, ys })).series[0].values;
  assert.deepEqual(of('sum'), [17.5, 5]);
  assert.deepEqual(of('avg'), [8.75, 2.5]);
  assert.deepEqual(of('min'), [7, 1]);
  assert.deepEqual(of('max'), [10.5, 4]);
  assert.deepEqual(of('count', [4]), [2, 1]);
});

test('times stand in order at their place', () => {
  const chart = buildChart(columns, rows, spec({ type: 'line', x: 1, aggregate: 'sum' }));
  assert.equal(chart.kind, 'time');
  assert.deepEqual(chart.labels, ['2026-01-01', '2026-01-03']);
  assert.equal(chart.positions[1] - chart.positions[0], 2 * 86400000);
  assert.deepEqual(chart.series[0].values, [1, 14.5]);
  assert.deepEqual(chart.notes, ['Rows without a value on the X axis are left out: 1.']);
  const local = buildChart([col('at', 'timestamp'), col('n', 'int4')], [['2026-01-01T10:00:00', 1]], spec({ type: 'line', x: 0, ys: [1] }));
  assert.equal(local.positions[0], Date.UTC(2026, 0, 1, 10));
});

test('a series for each value of a column', () => {
  const chart = buildChart(columns, rows, spec({ x: 1, split: 2, aggregate: 'sum' }));
  assert.deepEqual(chart.series.map((s) => [s.name, s.slot, s.values]), [['Izmir', 0, [null, 10.5]], ['Ankara', 1, [1, 4]]]);
  const many = Array.from({ length: 20 }, (_, i) => [i, '2026-01-01', `c${i}`, 1, 1]);
  const cut = buildChart(columns, many, spec({ x: 1, split: 2 }));
  assert.equal(cut.series.length, 8);
  assert.deepEqual(cut.notes, ['The first 8 of 20 series are shown.']);
});

test('what does not fit is said', () => {
  const many = Array.from({ length: 250 }, (_, i) => [i, null, `c${i}`, 1, 1]);
  const chart = buildChart(columns, many, spec({}));
  assert.equal(chart.labels.length, 100);
  assert.deepEqual(chart.notes, ['The first 100 of 250 bars are shown.']);
  assert.deepEqual(buildChart(columns, rows, spec({ type: 'scatter', x: 0, ys: [0, 3, 4, 3] })).series.map((s) => s.slot), [0, 1, 2]);
});

test('ticks are round and cover the range', () => {
  assert.deepEqual(niceTicks(0, 97), [0, 20, 40, 60, 80, 100]);
  assert.deepEqual(niceTicks(-3, 12), [-5, 0, 5, 10, 15]);
  assert.deepEqual(niceTicks(0, 0.6, 3), [0, 0.2, 0.4, 0.6]);
  assert.ok(niceTicks(5, 5).length > 1);
  assert.deepEqual(axisNumbers([0, 2500, 5000]), ['0', '2,500', '5,000']);
  assert.deepEqual(axisNumbers([0, 500000, 1500000]), ['0', '0.5M', '1.5M']);
});

test('time ticks are on whole days, months and years', () => {
  const at = (from: string, to: string) => timeTicks(Date.parse(from), Date.parse(to)).map((t) => t.label);
  assert.deepEqual(at('2026-01-01T08:10:00Z', '2026-01-01T13:00:00Z'), ['09:00', '10:00', '11:00', '12:00', '13:00']);
  assert.deepEqual(at('2026-01-01', '2026-01-06'), ['2026-01-01', '2026-01-02', '2026-01-03', '2026-01-04', '2026-01-05', '2026-01-06']);
  assert.deepEqual(at('2025-11-15', '2026-04-20'), ['2025-12', '2026-01', '2026-02', '2026-03', '2026-04']);
  assert.deepEqual(at('2001-02-01', '2026-01-01'), ['2005', '2010', '2015', '2020', '2025']);
});
