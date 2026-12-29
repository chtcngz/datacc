import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const css = readFileSync(new URL('../src/theme.css', import.meta.url), 'utf8');

/** The color tokens of a theme, from every block with its selector. */
function tokens(theme: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const block of css.matchAll(new RegExp(`:root\\[data-theme='${theme}'\\] \\{([^}]*)\\}`, 'g'))) {
    for (const [, name, value] of block[1].matchAll(/--([\w-]+):\s*(#[0-9a-f]{3,6});/g)) found[name] = value;
  }
  return found;
}

function luminance(hex: string): number {
  const full = hex.length === 4 ? [...hex.slice(1)].map((c) => c + c).join('') : hex.slice(1);
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(full.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

for (const theme of ['dark', 'light']) {
  test(`text is readable in the ${theme} theme`, () => {
    const t = tokens(theme);
    for (const back of ['bg-canvas', 'bg-panel', 'bg-panel-alt', 'bg-editor', 'bg-selected', 'bg-tab-active']) {
      assert.ok(contrast(t['text-primary'], t[back]) >= 7, `text-primary on ${back}`);
      assert.ok(contrast(t['text-secondary'], t[back]) >= 4.5, `text-secondary on ${back}`);
    }
    for (const back of ['bg-canvas', 'bg-panel', 'bg-panel-alt']) assert.ok(contrast(t.delete, t[back]) >= 4.5, `delete on ${back}`);
    // Values are softer than names, and still easy to read.
    for (const back of ['bg-canvas', 'bg-panel', 'bg-editor', 'bg-row-hover', 'bg-selected']) {
      const value = contrast(t['text-data'], t[back]);
      assert.ok(value >= 7 && value < contrast(t['text-primary'], t[back]), `text-data on ${back}`);
    }
    for (const button of ['accent', 'accent-hover', 'execute', 'execute-hover', 'danger']) {
      assert.ok(contrast(t['text-inverse'], t[button]) >= 4, `text-inverse on ${button}`);
    }
  });
}

test('the dark theme has one accent, the softer lime Rıhtım has too', () => {
  const t = tokens('dark');
  for (const name of ['accent', 'execute', 'border-focus', 'dg-match-blue']) assert.equal(t[name], '#a3d65c', name);
  for (const name of ['accent-soft', 'execute-soft', 'dg-stmt-border']) {
    assert.match(css, new RegExp(`--${name}: #a3d65c[0-9a-f]{2};`), name);
  }
});

test('the dark surfaces are apart without their borders, and none is near-black', () => {
  const t = tokens('dark');
  const order = ['bg-canvas', 'bg-panel', 'bg-editor', 'bg-header', 'bg-button', 'bg-button-hover'];
  for (let i = 1; i < order.length; i++) {
    assert.ok(luminance(t[order[i]]) > luminance(t[order[i - 1]]), `${order[i]} is lighter than ${order[i - 1]}`);
  }
  assert.ok(luminance(t['bg-canvas']) >= 0.007, 'a near-black background tires the eyes');
  assert.ok(contrast(t['text-primary'], t['bg-editor']) <= 14, 'text on the editor does not glare');
});

test('the open tab, its toolbar and the editor are one surface, the strip of tabs lies back', () => {
  const t = tokens('dark');
  assert.equal(t['bg-tab-active'], t['bg-editor']);
  assert.equal(t['surface-toolbar'], t['bg-editor']);
  assert.ok(luminance(t['bg-tab-inactive']) < luminance(t['bg-editor']));
});

test('the Kafka and NATS screens stand on the same dark colors', () => {
  const t = tokens('dark');
  for (const [file, names] of [
    ['kafka/ui.css', { bg: 'bg-canvas', panel: 'bg-panel', card: 'bg-header', line: 'border', text: 'text-primary', data: 'text-data', dim: 'text-secondary', raised: 'bg-button' }],
    ['nats/nats.css', { bg: 'bg-canvas', panel: 'bg-panel', 'panel-2': 'bg-header', border: 'border', text: 'text-primary', data: 'text-data', muted: 'text-secondary', raised: 'bg-button' }],
  ] as const) {
    const root = /:root\s*\{([^}]*)\}/.exec(readFileSync(new URL(`../public/panels/${file}`, import.meta.url), 'utf8'))![1];
    for (const [own, token] of Object.entries(names)) {
      assert.equal(new RegExp(`--${own}:\\s*(#[0-9a-f]{6})`).exec(root)?.[1], t[token], `${file} --${own}`);
    }
  }
});

test('no text is smaller than 11 pixels or of a broken size', () => {
  const files = ['../src/theme.css', '../public/panels/nats/nats.css', '../public/panels/json-view.css'];
  for (const file of files) {
    const text = readFileSync(new URL(file, import.meta.url), 'utf8');
    for (const [rule, size] of text.matchAll(/font(?:-size)?:[^;}]*?(\d*\.?\d+)px/g)) {
      assert.ok(Number(size) >= 11 && Number.isInteger(Number(size)), `${file}: ${rule}`);
    }
  }
});

test("tabs, buttons and menus have DataGrip's size", () => {
  for (const name of ['.btn', '.tab-item', '.context-menu-item', '.engine-tab', '.dg-text-btn', '.view-switch button']) {
    const sizes = [...css.matchAll(new RegExp(`(?:^|,)\\s*${name.replace('.', '\\.')} \\{([^}]*)\\}`, 'gm'))].flatMap(([, body]) => [...body.matchAll(/font(?:-size)?:[^;]*?(\d+)px/g)].map((m) => m[1]));
    assert.ok(sizes.length > 0 && sizes.every((s) => s === '13'), `${name}: ${sizes}`);
  }
});

test('the fonts are inside datacc, and every page has them', () => {
  const dir = new URL('../public/panels/fonts/', import.meta.url);
  const faces = [...readFileSync(new URL('fonts.css', dir), 'utf8').matchAll(/font-family: "([^"]+)"[^}]*url\("\.\/([^"]+)"\)/g)];
  assert.deepEqual([...new Set(faces.map((f) => f[1]))], ['Inter', 'JetBrains Mono']);
  for (const [, , file] of faces) assert.equal(readFileSync(new URL(file, dir)).subarray(0, 4).toString(), 'wOF2', file);
  for (const page of ['../index.html', '../public/panels/kafka/index.html', '../public/panels/nats/index.html']) {
    assert.match(readFileSync(new URL(page, import.meta.url), 'utf8'), /fonts\/fonts\.css/, page);
  }
});
