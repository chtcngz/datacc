import assert from 'node:assert/strict';
import test from 'node:test';
import { panelHash } from '../src/panelAddress.ts';

const read = (hash: string) => Object.fromEntries(new URLSearchParams(hash.slice(1)));

test('a panel gets the theme, and what Rıhtım gave datacc', () => {
  assert.deepEqual(read(panelHash('', 'dark')), { theme: 'dark' });
  const given = '#lang=tr&theme=dark&palette=yosun&fs=1.2&bg=%23000&accent=%23fff&other=x';
  assert.deepEqual(read(panelHash(given, 'dark')), { theme: 'dark', lang: 'tr', fs: '1.2', palette: 'yosun', bg: '#000', accent: '#fff' });
});

test('the colors of one theme are not used for the other', () => {
  assert.deepEqual(read(panelHash('#lang=tr&theme=dark&bg=%23000', 'light')), { theme: 'light', lang: 'tr' });
});
