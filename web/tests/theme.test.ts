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
