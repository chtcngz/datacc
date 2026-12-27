/**
 * IntelliJ's selection and editing keys for the code editors, the same as in Rıhtım's own editors:
 * column selection (Alt+drag, Alt+Shift+Insert), several carets, growing and shrinking the selection,
 * and the line edits. On a Mac, IntelliJ's own Mac keys.
 */
import { EditorSelection, EditorState, type Extension, Prec, type SelectionRange, StateEffect, StateField, type TransactionSpec, countColumn, findColumn } from '@codemirror/state';
import { type Command, EditorView, type KeyBinding, ViewPlugin, type ViewUpdate, drawSelection, keymap } from '@codemirror/view';
import { cursorMatchingBracket, deleteLine, insertBlankLine, moveLineDown, moveLineUp, redo, simplifySelection, toggleBlockComment, toggleBlockCommentByLine, toggleLineComment } from '@codemirror/commands';
import { foldAll, foldCode, syntaxTree, unfoldAll, unfoldCode } from '@codemirror/language';
import { gotoLine } from '@codemirror/search';

// --- grow and shrink the selection -----------------------------------------------------------------------

const setGrownFrom = StateEffect.define<EditorSelection[]>();

/** The selections that Ctrl+W grew from, until the text or selection changes in another way. */
const grownFrom = StateField.define<EditorSelection[]>({
  create: () => [],
  update(stack, tr) {
    for (const effect of tr.effects) if (effect.is(setGrownFrom)) return effect.value;
    return tr.docChanged || tr.selection ? [] : stack;
  },
});

/** The bracket pairs of a text; those in quotes on one line do not count. */
function bracketPairs(text: string): [number, number][] {
  const open: number[] = [];
  const pairs: [number, number][] = [];
  for (const m of text.matchAll(/"(?:[^"\\\n]|\\.)*"|'[^'\n]*'|[()[\]{}]/g)) {
    if (m[0].length > 1) continue;
    if ('([{'.includes(m[0])) open.push(m.index);
    else if (open.length) pairs.push([open.pop()!, m.index]);
  }
  return pairs;
}

/** The next larger range around a selection: word, quoted text, brackets, line, statement, everything. */
function largerRange(state: EditorState, range: SelectionRange, pairs: [number, number][]): SelectionRange {
  let best: [number, number] | null = null;
  const offer = (from: number, to: number) => {
    if (from > range.from || to < range.to || to - from <= range.to - range.from) return;
    if (!best || to - from < best[1] - best[0]) best = [from, to];
  };
  const word = state.wordAt(range.head);
  if (word) offer(word.from, word.to);
  const line = state.doc.lineAt(range.from);
  for (const m of line.text.matchAll(/"(?:[^"\\]|\\.)*"|'[^']*'/g)) {
    offer(line.from + m.index + 1, line.from + m.index + m[0].length - 1);
    offer(line.from + m.index, line.from + m.index + m[0].length);
  }
  offer(line.from + line.text.search(/\S|$/), line.from + line.text.trimEnd().length);
  for (const [from, to] of pairs) {
    offer(from + 1, to);
    offer(from, to + 1);
  }
  for (let node = syntaxTree(state).resolveInner(range.head, 1); ; node = node.parent) {
    offer(node.from, node.to);
    if (!node.parent) break;
  }
  offer(0, state.doc.length);
  return best ? EditorSelection.range(best[0], best[1]) : range;
}

export const growSelection: Command = (view) => {
  const { state } = view;
  const pairs = bracketPairs(state.doc.toString());
  const next = EditorSelection.create(state.selection.ranges.map((r) => largerRange(state, r, pairs)), state.selection.mainIndex);
  if (!next.eq(state.selection)) {
    view.dispatch({ selection: next, effects: setGrownFrom.of([...state.field(grownFrom), state.selection]), userEvent: 'select' });
  }
  return true;
};

export const shrinkSelection: Command = (view) => {
  const stack = view.state.field(grownFrom);
  const last = stack.at(-1);
  if (last) {
    view.dispatch({ selection: last, effects: setGrownFrom.of(stack.slice(0, -1)), scrollIntoView: true, userEvent: 'select' });
  }
  return true;
};

// --- columns ------------------------------------------------------------------------------------------------

/** A rectangle of the text: from a line and column to another. */
interface Column {
  anchorLine: number;
  anchorCol: number;
  headLine: number;
  headCol: number;
}

/** As in IntelliJ, a line too short for the column is left out, unless nothing is selected in any. */
function columnRanges(state: EditorState, c: Column): SelectionRange[] {
  const ranges: SelectionRange[] = [];
  const step = c.headLine < c.anchorLine ? -1 : 1;
  for (let n = c.anchorLine; ; n += step) {
    const line = state.doc.line(n);
    const at = (col: number) => line.from + findColumn(line.text, col, state.tabSize);
    ranges.push(EditorSelection.range(at(c.anchorCol), at(c.headCol)));
    if (n === c.headLine) break;
  }
  const some = ranges.filter((r) => !r.empty);
  return some.length ? some : ranges;
}

const setColumnMode = StateEffect.define<boolean>();
const columnMode = StateField.define<boolean>({
  create: () => false,
  update: (on, tr) => tr.effects.reduce((was, e) => (e.is(setColumnMode) ? e.value : was), on),
});

const setColumn = StateEffect.define<Column>();
/** The column selected last, for Shift+arrows to go on from. */
const lastColumn = StateField.define<Column | null>({
  create: () => null,
  update(column, tr) {
    for (const e of tr.effects) if (e.is(setColumn)) return e.value;
    return tr.docChanged || tr.selection ? null : column;
  },
});

function columnAt(state: EditorState, pos: number): [line: number, col: number] {
  const line = state.doc.lineAt(pos);
  return [line.number, countColumn(line.text, state.tabSize, pos - line.from)];
}

const extendColumn = (lines: number, cols: number): Command => (view) => {
  const { state } = view;
  if (!state.field(columnMode)) return false;
  const { anchor, head } = state.selection.main;
  const [anchorLine, anchorCol] = columnAt(state, anchor);
  const [headLine, headCol] = columnAt(state, head);
  const c = { ...(state.field(lastColumn) ?? { anchorLine, anchorCol, headLine, headCol }) };
  c.headLine = Math.max(1, Math.min(state.doc.lines, c.headLine + lines));
  if (cols) {
    // No further than the longest of its lines.
    let longest = 0;
    for (let n = Math.min(c.anchorLine, c.headLine); n <= Math.max(c.anchorLine, c.headLine); n++) {
      longest = Math.max(longest, countColumn(state.doc.line(n).text, state.tabSize));
    }
    c.headCol = Math.max(0, Math.min(longest, Math.min(longest, c.headCol) + cols));
  }
  const ranges = columnRanges(state, c);
  view.dispatch({ selection: EditorSelection.create(ranges, ranges.length - 1), effects: setColumn.of(c), scrollIntoView: true, userEvent: 'select' });
  return true;
};

/** The line and column under the mouse; past a line's end the column goes on. */
function mouseAt(view: EditorView, event: MouseEvent): [line: number, col: number] {
  const pos = view.posAtCoords({ x: event.clientX, y: event.clientY }, false);
  const [line, col] = columnAt(view.state, pos);
  if (pos < view.state.doc.line(line).to) return [line, col];
  const end = view.coordsAtPos(pos);
  return [line, col + (end ? Math.max(0, Math.round((event.clientX - end.left) / view.defaultCharacterWidth)) : 0)];
}

/** Alt+drag and the middle button select a column; in column selection mode dragging alone does. */
const columnDrag = EditorView.mouseSelectionStyle.of((view, event) => {
  const alone = !event.altKey && !event.shiftKey && !event.ctrlKey && !event.metaKey;
  const wanted =
    event.button === 1 ||
    (event.button === 0 && event.altKey && (!event.shiftKey || event.ctrlKey)) ||
    (event.button === 0 && alone && event.detail < 2 && view.state.field(columnMode));
  if (!wanted) return null;
  let [anchorLine, anchorCol] = mouseAt(view, event);
  let before = view.state.selection;
  return {
    update(update) {
      if (!update.docChanged) return;
      const line = update.startState.doc.line(Math.min(anchorLine, update.startState.doc.lines));
      anchorLine = update.state.doc.lineAt(update.changes.mapPos(line.from)).number;
      before = before.map(update.changes);
    },
    get(now, _extend, multiple) {
      const [headLine, headCol] = mouseAt(view, now);
      const ranges = columnRanges(view.state, { anchorLine, anchorCol, headLine, headCol });
      const all = multiple ? [...before.ranges, ...ranges] : ranges;
      return EditorSelection.create(all, all.length - 1);
    },
  };
});

/** Says that column selection mode is on; a click turns it off. */
const columnBadge = ViewPlugin.fromClass(
  class {
    badge: HTMLButtonElement | null = null;
    view: EditorView;
    constructor(view: EditorView) {
      this.view = view;
    }
    update(update: ViewUpdate) {
      const on = update.state.field(columnMode);
      if (on === Boolean(this.badge)) return;
      this.badge?.remove();
      this.badge = null;
      if (!on) return;
      this.badge = document.createElement('button');
      this.badge.type = 'button';
      this.badge.tabIndex = -1;
      this.badge.className = 'editor-column-badge';
      this.badge.textContent = 'Column';
      this.badge.title = 'Column selection mode is on. Click to turn it off.';
      this.badge.addEventListener('mousedown', (e) => e.preventDefault());
      this.badge.addEventListener('click', () => this.view.dispatch({ effects: setColumnMode.of(false) }));
      this.view.dom.appendChild(this.badge);
    }
    destroy() {
      this.badge?.remove();
    }
  },
);

/** In column selection mode, lines pasted at one caret go under each other at its column. */
const pasteColumn = EditorView.domEventHandlers({
  paste(event, view) {
    const { state } = view;
    const { main, ranges } = state.selection;
    const parts = (event.clipboardData?.getData('text/plain') ?? '').replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n');
    if (state.readOnly || !state.field(columnMode) || ranges.length > 1 || parts.length < 2) return false;
    const [first, col] = columnAt(state, main.from);
    if (state.doc.lineAt(main.to).number !== first) return false;
    const changes = parts.map((part, i) => {
      if (first + i > state.doc.lines) return { from: state.doc.length, insert: state.lineBreak + ' '.repeat(col) + part };
      const line = state.doc.line(first + i);
      const pad = part ? Math.max(0, col - countColumn(line.text, state.tabSize)) : 0;
      const from = i ? line.from + findColumn(line.text, col, state.tabSize) : main.from;
      return { from, to: i ? from : main.to, insert: ' '.repeat(pad) + part };
    });
    const set = state.changes(changes);
    view.dispatch({ changes: set, selection: { anchor: set.mapPos(changes.at(-1)!.from, 1) }, scrollIntoView: true, userEvent: 'input.paste' });
    return true;
  },
});

// --- carets ----------------------------------------------------------------------------------------------------

function addRange(view: EditorView, range: SelectionRange) {
  const ranges = [...view.state.selection.ranges, range];
  view.dispatch({ selection: EditorSelection.create(ranges, ranges.length - 1), scrollIntoView: true, userEvent: 'select' });
}

function dropMain(view: EditorView) {
  const { ranges, mainIndex } = view.state.selection;
  if (ranges.length < 2) return;
  const rest = ranges.filter((_, i) => i !== mainIndex);
  // The one before it in the text (round the start) was added before it.
  const before = mainIndex ? mainIndex - 1 : rest.length - 1;
  view.dispatch({ selection: EditorSelection.create(rest, before), scrollIntoView: true, userEvent: 'select' });
}

const cloned = new WeakMap<EditorView, { selection: EditorSelection; forward: boolean }>();

/** One more caret on the line above or below; the other direction takes the last one back. */
const cloneCaret = (forward: boolean): Command => (view) => {
  const { selection } = view.state;
  const last = cloned.get(view);
  if (last && last.forward !== forward && last.selection.eq(selection) && selection.ranges.length > 1) dropMain(view);
  else {
    const next = view.moveVertically(selection.main, forward);
    if (next.head === selection.main.head || view.state.doc.lineAt(next.head).number === view.state.doc.lineAt(selection.main.head).number) return true;
    addRange(view, EditorSelection.cursor(next.head, next.assoc, undefined, next.goalColumn));
    cloned.set(view, { selection: view.state.selection, forward });
    return true;
  }
  cloned.set(view, { selection: view.state.selection, forward: last.forward });
  return true;
};

/** Ctrl (⌥ on a Mac) pressed twice and held: the up and down arrows add carets. */
const cloneByHolding = ViewPlugin.define(
  () => ({ at: 0, held: false }),
  {
    eventHandlers: {
      keydown(event, view) {
        const key = /Mac/.test(navigator.platform) ? 'Alt' : 'Control';
        if (event.key === key) {
          if (event.repeat) return false;
          this.held = event.timeStamp - this.at < 350;
          this.at = event.timeStamp;
          return false;
        }
        this.at = 0;
        if (!this.held || event.shiftKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return false;
        event.preventDefault();
        return cloneCaret(event.key === 'ArrowDown')(view);
      },
      keyup(event) {
        if (event.key === 'Control' || event.key === 'Alt') this.held = false;
      },
      blur() {
        this.held = false;
      },
    },
  },
);

/** The word that Alt+J selected by itself: then only whole words are looked for. */
const wholeWord = new WeakMap<EditorView, string>();

const selectSame = (all: boolean): Command => (view) => {
  const { state } = view;
  let { selection } = state;
  if (selection.ranges.some((r) => r.empty)) {
    const words = selection.ranges.map((r) => (r.empty ? state.wordAt(r.head) : r)).filter((r) => r !== null);
    if (!words.length) return true;
    selection = EditorSelection.create(words, Math.min(selection.mainIndex, words.length - 1));
    wholeWord.set(view, state.sliceDoc(selection.main.from, selection.main.to));
    if (!all) {
      view.dispatch({ selection, scrollIntoView: true, userEvent: 'select' });
      return true;
    }
  }
  const { main } = selection;
  const text = state.doc.toString();
  const wanted = text.slice(main.from, main.to);
  const whole = wholeWord.get(view) === wanted;
  if (!whole) wholeWord.delete(view);
  const found: number[] = [];
  for (let at = text.indexOf(wanted); at >= 0; at = text.indexOf(wanted, at + wanted.length)) {
    const word = whole ? state.wordAt(at) : null;
    if (!whole || (word?.from === at && word.to === at + wanted.length)) found.push(at);
  }
  const range = (at: number) => EditorSelection.range(at, at + wanted.length);
  if (all) {
    const ranges = [...found.filter((at) => at + wanted.length <= main.from || at >= main.to).map(range), main];
    view.dispatch({ selection: EditorSelection.create(ranges, ranges.length - 1), userEvent: 'select' });
    return true;
  }
  const free = found.filter((at) => !selection.ranges.some((r) => r.from < at + wanted.length && r.to > at));
  const next = free.find((at) => at >= main.to) ?? free[0];
  if (next !== undefined) addRange(view, range(next));
  return true;
};

const caretsAtLineEnds: Command = (view) => {
  const { state } = view;
  const ends = new Set<number>();
  for (const r of state.selection.ranges) {
    const last = state.doc.lineAt(r.to);
    const to = r.empty || last.from < r.to ? last.number : last.number - 1;
    for (let n = state.doc.lineAt(r.from).number; n <= to; n++) ends.add(state.doc.line(n).to);
  }
  const ranges = [...ends].map((at) => EditorSelection.cursor(at));
  view.dispatch({ selection: EditorSelection.create(ranges, ranges.length - 1), scrollIntoView: true, userEvent: 'select' });
  return true;
};

// --- editing ---------------------------------------------------------------------------------------------------

/** An edit of each range; it does nothing in a read-only editor. */
const edit = (make: (state: EditorState) => TransactionSpec | null): Command => (view) => {
  if (view.state.readOnly) return false;
  const spec = make(view.state);
  if (spec) view.dispatch(spec, { scrollIntoView: true });
  return true;
};

const duplicate = edit((state) => ({
  ...state.changeByRange((r) => {
    if (!r.empty) {
      const size = r.to - r.from;
      return { changes: { from: r.to, insert: state.doc.slice(r.from, r.to) }, range: EditorSelection.range(r.anchor + size, r.head + size) };
    }
    const line = state.doc.lineAt(r.head);
    return { changes: { from: line.to, insert: state.lineBreak + line.text }, range: EditorSelection.cursor(r.head + line.length + 1) };
  }),
  userEvent: 'input.copyline',
}));

const toggleCase = edit((state) => ({
  ...state.changeByRange((r) => {
    const word = r.empty ? state.wordAt(r.head) : r;
    if (!word) return { range: r };
    const text = state.sliceDoc(word.from, word.to);
    const upper = text.toUpperCase();
    const insert = text === upper ? text.toLowerCase() : upper;
    const within = (at: number) => Math.min(at, word.from + insert.length);
    return {
      changes: { from: word.from, to: word.to, insert },
      range: r.empty ? EditorSelection.cursor(within(r.head)) : EditorSelection.range(r.anchor === r.from ? r.from : r.from + insert.length, r.head === r.from ? r.from : r.from + insert.length),
    };
  }),
  userEvent: 'input',
}));

const joinLines = edit((state) => {
  const breaks = new Set<number>();
  for (const r of state.selection.ranges) {
    const first = state.doc.lineAt(r.from).number;
    const last = Math.min(state.doc.lines, Math.max(first + 1, state.doc.lineAt(r.to).number));
    for (let n = first; n < last; n++) breaks.add(n);
  }
  if (!breaks.size) return null;
  const changes = [...breaks].sort((a, b) => a - b).map((n) => {
    const line = state.doc.line(n);
    const next = state.doc.line(n + 1);
    const from = line.from + line.text.trimEnd().length;
    const to = next.from + next.text.search(/\S|$/);
    return { from: Math.max(from, line.from), to, insert: line.text.trim() && next.text.trim() ? ' ' : '' };
  });
  const set = state.changes(changes);
  const main = changes.at(-1)!;
  return { changes: set, selection: { anchor: set.mapPos(main.from, -1) }, userEvent: 'delete' };
});

const newLineAbove = edit((state) => ({
  ...state.changeByRange((r) => {
    const line = state.doc.lineAt(r.head);
    const indent = /^\s*/.exec(line.text)![0];
    return { changes: { from: line.from, insert: indent + state.lineBreak }, range: EditorSelection.cursor(line.from + indent.length) };
  }),
  userEvent: 'input',
}));

/** Comments the line; as in IntelliJ the caret goes on to the next line. */
const lineComment: Command = (view) => {
  const before = view.state;
  if (!toggleLineComment(view)) return false;
  const { selection, doc } = view.state;
  if (selection.ranges.length === 1 && selection.main.empty && doc !== before.doc) {
    const line = doc.lineAt(selection.main.head);
    if (line.number < doc.lines) {
      const next = doc.line(line.number + 1);
      view.dispatch({ selection: { anchor: Math.min(next.to, next.from + selection.main.head - line.from) }, scrollIntoView: true });
    }
  }
  return true;
};

/** Puts the selection in a block comment, or the line when nothing is selected. */
const blockComment: Command = (view) => (view.state.selection.ranges.every((r) => r.empty) ? toggleBlockCommentByLine : toggleBlockComment)(view);

const scrollLine = (dir: number): Command => (view) => {
  view.scrollDOM.scrollTop += dir * view.defaultLineHeight;
  return true;
};
const always = (command: Command): Command => (view) => {
  command(view);
  return true;
};

const keys: KeyBinding[] = [
  // In a browser tab Ctrl+W closes the tab before the page sees it, hence the second keys.
  { key: 'Ctrl-w', mac: 'Alt-ArrowUp', run: growSelection },
  { key: 'Ctrl-Shift-w', mac: 'Alt-ArrowDown', run: shrinkSelection },
  { win: 'Shift-Alt-ArrowRight', linux: 'Shift-Alt-ArrowRight', mac: 'Mod-w', run: growSelection },
  { win: 'Shift-Alt-ArrowLeft', linux: 'Shift-Alt-ArrowLeft', run: shrinkSelection },
  { key: 'Alt-j', mac: 'Ctrl-g', run: selectSame(false) },
  { key: 'Shift-Alt-j', mac: 'Ctrl-Shift-g', run: (view) => (dropMain(view), true) },
  { key: 'Ctrl-Alt-Shift-j', mac: 'Ctrl-Cmd-g', run: selectSame(true) },
  // On Windows, CodeMirror takes Ctrl+Alt for AltGr and only knows the key by its capital letter.
  { win: 'Ctrl-Alt-J', run: selectSame(true) },
  { key: 'Shift-Alt-g', run: caretsAtLineEnds },
  { key: 'Shift-Alt-Insert', mac: 'Cmd-Shift-8', run: (view) => (view.dispatch({ effects: setColumnMode.of(!view.state.field(columnMode)) }), true) },
  { key: 'Shift-ArrowUp', run: extendColumn(-1, 0) },
  { key: 'Shift-ArrowDown', run: extendColumn(1, 0) },
  { key: 'Shift-ArrowLeft', run: extendColumn(0, -1) },
  { key: 'Shift-ArrowRight', run: extendColumn(0, 1) },
  // The window around must not take the same Escape for its own.
  { key: 'Escape', run: (view) => view.state.selection.ranges.length > 1 && simplifySelection(view), stopPropagation: true },
  { key: 'Ctrl-Shift-m', mac: 'Ctrl-m', run: always(cursorMatchingBracket) },
  { key: 'Ctrl-g', mac: 'Cmd-l', run: gotoLine },
  { key: 'Mod-d', run: duplicate },
  { key: 'Ctrl-y', mac: 'Cmd-Backspace', run: deleteLine },
  { key: 'Mod-Shift-z', run: redo },
  { key: 'Mod-Shift-u', run: toggleCase },
  { key: 'Mod-/', run: lineComment },
  { key: 'Ctrl-Shift-/', mac: 'Cmd-Alt-/', run: blockComment },
  { key: 'Shift-Alt-ArrowUp', run: moveLineUp },
  { key: 'Shift-Alt-ArrowDown', run: moveLineDown },
  { key: 'Mod-Shift-ArrowUp', run: moveLineUp },
  { key: 'Mod-Shift-ArrowDown', run: moveLineDown },
  { key: 'Ctrl-Shift-j', run: joinLines },
  { key: 'Shift-Enter', run: insertBlankLine },
  { key: 'Mod-Alt-Enter', run: newLineAbove },
  { win: 'Ctrl-ArrowUp', linux: 'Ctrl-ArrowUp', run: scrollLine(-1) },
  { win: 'Ctrl-ArrowDown', linux: 'Ctrl-ArrowDown', run: scrollLine(1) },
  { key: 'Mod--', run: always(foldCode) },
  { key: 'Mod-=', run: always(unfoldCode) },
  { key: 'Mod-+', run: always(unfoldCode) },
  { key: 'Mod-Shift--', run: always(foldAll) },
  { key: 'Mod-Shift-=', run: always(unfoldAll) },
];

/** On a Turkish keyboard the key at the place of / types another character: Ctrl with it comments too. */
const commentByPlace = EditorView.domEventHandlers({
  keydown(event, view) {
    if (event.code !== 'Slash' || event.key === '/' || event.key === '?' || event.key === '-' || event.altKey || !(event.ctrlKey || event.metaKey)) return false;
    return (event.shiftKey ? blockComment : lineComment)(view);
  },
});

/** The keys and the mouse of IntelliJ. Goes before the editor's own keymaps. */
export function intellijKeys(): Extension {
  return [
    grownFrom,
    columnMode,
    lastColumn,
    columnBadge,
    columnDrag,
    pasteColumn,
    Prec.high(cloneByHolding),
    commentByPlace,
    drawSelection(),
    EditorState.allowMultipleSelections.of(true),
    EditorView.clickAddsSelectionRange.of((event) => event.altKey && event.shiftKey),
    keymap.of(keys),
  ];
}
