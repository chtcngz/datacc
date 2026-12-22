import assert from 'node:assert/strict';
import test from 'node:test';
import { readableDate, typedCharacter } from '../src/cellText.ts';

test('timestamps are shown without the T and empty fractions', () => {
  const cases: Record<string, string> = {
    '2026-12-22T08:08:51.430237+00:00': '2026-12-22 08:08:51.430237 +00:00',
    '2026-12-22T08:08:51.430000+05:30': '2026-12-22 08:08:51.43 +05:30',
    '2026-12-22T08:08:50.000000Z': '2026-12-22 08:08:50 +00:00',
    '2026-12-22 08:08:50': '2026-12-22 08:08:50',
    infinity: 'infinity',
    '0044-03-15 12:00:00 BC': '0044-03-15 12:00:00 BC',
  };
  for (const [raw, shown] of Object.entries(cases)) assert.equal(readableDate(raw), shown);
});

test('only keys that type a character start an edit', () => {
  const press = (key: string, mods: { ctrlKey?: boolean; altKey?: boolean } = {}, altGr = false) =>
    typedCharacter({ key, ctrlKey: false, altKey: false, metaKey: false, ...mods, getModifierState: () => altGr });
  assert.equal(press('ş'), 'ş');
  assert.equal(press('5'), '5');
  assert.equal(press('c', { ctrlKey: true }), null);
  assert.equal(press('Tab'), null);
  assert.equal(press('F4'), null);
  assert.equal(press('@', { ctrlKey: true, altKey: true }, true), '@');
});
