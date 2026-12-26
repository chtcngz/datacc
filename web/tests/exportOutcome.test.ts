import assert from 'node:assert/strict';
import test from 'node:test';
import { cutExportMessage, truncatedExportNotice } from '../src/exportOutcome.ts';

test('a cut-off export says why and how far it came', () => {
  assert.match(cutExportMessage({ rows: 11691, truncated: false, error: 'terminated' }), /after 11,691 rows.*no file was saved: terminated/);
  assert.match(cutExportMessage(undefined), /cut off, so no file.*connection was lost/);
});

test('an export with fewer rows than there are says so', () => {
  assert.match(truncatedExportNotice({ rows: 100000, truncated: true }) ?? '', /first 100,000 rows/);
  assert.equal(truncatedExportNotice({ rows: 5, truncated: false }), null);
  assert.equal(truncatedExportNotice(undefined), null);
});

test('texts cut for Excel are told, with the missing rows', () => {
  assert.match(truncatedExportNotice({ rows: 5, truncated: false, cutCells: 1 })!, /^1 text was cut to 32,767/);
  assert.match(truncatedExportNotice({ rows: 100000, truncated: true, cutCells: 2 })!, /first 100,000 rows.*2 texts were cut/);
});
