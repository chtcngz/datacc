import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { codeSizeOf, PALETTES, paletteOf, withLook } from '../src/palette.ts';

const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');

function blocks(css: string): Record<string, Record<string, string>> {
  const found: Record<string, Record<string, string>> = {};
  for (const [, name, body] of css.matchAll(/\[data-palette=['"]([\w-]+)['"]\] \{([^}]*)\}/g)) {
    found[name] = Object.fromEntries([...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2]]));
  }
  return found;
}

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
};

test('every palette has its colors in datacc and in the Kafka and NATS pages', () => {
  const own = blocks(read('../src/palettes.css'));
  const panels = blocks(read('../public/panels/palettes.css'));
  assert.deepEqual(Object.keys(own), [...PALETTES]);
  assert.deepEqual(Object.keys(panels), [...PALETTES]);
  const theme = read('../src/theme.css');
  for (const name of PALETTES) {
    assert.deepEqual(Object.keys(own[name]), Object.keys(own.iskele), name);
    for (const token of Object.keys(own[name])) assert.ok(theme.includes(`--${token}:`), `theme.css has no --${token}`);
    for (const [a, b] of [['bg', 'bg-canvas'], ['panel', 'bg-panel'], ['text', 'text-primary'], ['data', 'text-data'], ['accent', 'accent']]) {
      assert.equal(panels[name][a], own[name][b], `${name} --${a}`);
    }
  }
});

for (const [name, t] of Object.entries(blocks(read('../src/palettes.css')))) {
  test(`${name} is readable, and its open tab and editor are one surface`, () => {
    for (const back of ['bg-canvas', 'bg-panel', 'bg-panel-alt', 'bg-editor', 'bg-header', 'bg-row-hover', 'bg-selected']) {
      assert.ok(contrast(t['text-data'], t[back]) >= 7, `text-data on ${back}`);
      assert.ok(contrast(t['text-primary'], t[back]) > contrast(t['text-data'], t[back]), `text-primary on ${back}`);
      assert.ok(contrast(t['text-secondary'], t[back]) >= 4.5, `text-secondary on ${back}`);
    }
    for (const back of ['bg-canvas', 'bg-panel', 'bg-header']) assert.ok(contrast(t['text-muted'], t[back]) >= 4.5, `text-muted on ${back}`);
    for (const part of ['keyword', 'type', 'string', 'number', 'comment', 'ident']) {
      assert.ok(contrast(t[`syntax-${part}`], t['bg-editor']) >= 4.5, `syntax-${part}`);
    }
    for (const button of ['accent', 'accent-hover']) assert.ok(contrast(t['text-inverse'], t[button]) >= 4.5, button);
    assert.ok(luminance(t['bg-canvas']) >= 0.0065, 'a near-black background tires the eyes');
    assert.equal(t['bg-tab-active'], t['bg-editor']);
  });
}

test("the palette comes from the address, an unknown one is datacc's own", () => {
  assert.equal(paletteOf('#theme=dark&palette=yosun'), 'yosun');
  for (const hash of ['', '#palette=', '#palette=pembe']) assert.equal(paletteOf(hash), '');
});

test('a new look takes the place of the old one and leaves the rest', () => {
  const now = new URLSearchParams(withLook('#lang=tr&engines=host&palette=yosun&bg=%23000', 'theme=dark&bg=%23111&lang=en').slice(1));
  assert.deepEqual(Object.fromEntries(now), { lang: 'tr', engines: 'host', theme: 'dark', bg: '#111' });
});

test("the code editors' size comes from the address and changes with the look", () => {
  assert.equal(codeSizeOf('#theme=dark&code=14.5'), 14.5);
  for (const hash of ['', '#code=', '#code=big', '#code=2', '#code=400']) assert.equal(codeSizeOf(hash), 0, hash);
  assert.equal(codeSizeOf(withLook('#lang=tr&code=14', 'theme=dark&code=18')), 18);
  assert.equal(codeSizeOf(withLook('#lang=tr&code=14', 'theme=dark')), 0);
  for (const file of ['SqlEditor', 'DdlViewer', 'JsonEditor']) assert.match(read(`../src/components/${file}.tsx`), /fontSize: 'var\(--code-size\)'/, file);
});
