import assert from 'node:assert/strict';
import test from 'node:test';
import { jsonFold, jsonToken } from '../src/jsonEdit.ts';
import { resultLines } from '../src/redisResult.ts';

test('the editor tells names, texts, numbers and words apart', () => {
  const line = '  "a\\"" : ["b", -1.5e3, true, nope]';
  const kinds: Array<[string, string | null]> = [];
  for (let at = 0; at < line.length; ) {
    const [length, kind] = jsonToken(line, at);
    assert.ok(length > 0);
    if (kind) kinds.push([line.slice(at, at + length), kind]);
    at += length;
  }
  assert.deepEqual(kinds, [['"a\\""', 'propertyName'], ['"b"', 'string'], ['-1.5e3', 'number'], ['true', 'keyword']]);
  assert.deepEqual(jsonToken('"not closed', 0), [11, 'string']);
});

test('a line folds from the bracket it leaves open to the one that closes it', () => {
  const text = '{\n  "a": [1, 2],\n  "b}": {\n    "c": "}"\n  }\n}';
  const inside = (from: number) => {
    const fold = jsonFold(text, from);
    return fold && text.slice(fold.from, fold.to);
  };
  assert.equal(inside(0), text.slice(1, -1));
  assert.equal(inside(2), null);
  assert.equal(inside(text.indexOf('  "b}"')), '\n    "c": "}"\n  ');
  assert.equal(jsonFold('{\n"a": 1', 0), null);
});

test("a command's result opens the values that are JSON and leaves the rest as it was", () => {
  const text = '1) "id"\n2) "{\\"a\\":[1,\\"x\\\\ny\\"]}"\n3) "{no json}"\n4) (nil)\n5) "[\\x00]"';
  const lines = resultLines(text);
  assert.deepEqual(lines[1], { before: '2) ', json: '{"a":[1,"x\\ny"]}', rest: '' });
  for (const i of [0, 2, 3, 4]) assert.deepEqual(lines[i], { before: '', json: null, rest: text.split('\n')[i] });
});
