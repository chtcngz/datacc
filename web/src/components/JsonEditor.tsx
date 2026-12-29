import { useEffect, useRef } from 'react';
import { EditorState, type Text } from '@codemirror/state';
import { EditorView, keymap, lineNumbers } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { HighlightStyle, StreamLanguage, bracketMatching, codeFolding, foldGutter, foldKeymap, foldService, syntaxHighlighting } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';
import { intellijKeys } from '../editorKeys';
import { jsonFold, jsonToken } from '../jsonEdit';

const language = StreamLanguage.define<null>({
  name: 'json',
  startState: () => null,
  token: (stream) => {
    const [length, kind] = jsonToken(stream.string, stream.pos);
    stream.pos += length;
    return kind;
  },
  languageData: { closeBrackets: { brackets: ['{', '[', '"'] } },
});

// The text of a document, made once for all its lines.
const texts = new WeakMap<Text, string>();
function textOf(doc: Text): string {
  const text = texts.get(doc) ?? doc.toString();
  texts.set(doc, text);
  return text;
}

const colors = HighlightStyle.define([
  { tag: t.propertyName, color: 'var(--jv-key)' },
  { tag: t.string, color: 'var(--jv-str)' },
  { tag: t.number, color: 'var(--jv-num)' },
  { tag: t.keyword, color: 'var(--jv-word)' },
]);

const look = EditorView.theme({
  '&': { height: '100%', color: 'var(--text-data)', backgroundColor: 'transparent', fontSize: 'var(--code-size)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '1.55' },
  '.cm-content': { caretColor: 'var(--text-primary)' },
  '.cm-gutters': { backgroundColor: 'transparent', color: 'var(--text-muted)', border: 'none' },
  '&.cm-focused .cm-cursor': { borderLeftColor: 'var(--text-primary)' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-content ::selection': { backgroundColor: 'var(--bg-selected)' },
  '.cm-foldPlaceholder': { backgroundColor: 'var(--bg-badge)', border: 'none', color: 'var(--text-secondary)' },
});

interface JsonEditorProps {
  value: string;
  label: string;
  onChange: (text: string) => void;
  /** Ctrl+Enter and Ctrl+S. Without it the page around gets those keys. */
  onSubmit?: () => void;
  readOnly?: boolean;
  autoFocus?: boolean;
}

/** An editor of JSON text: colored, with parts that fold. */
export function JsonEditor({ value, label, onChange, onSubmit, readOnly = false, autoFocus = false }: JsonEditorProps) {
  const host = useRef<HTMLDivElement | null>(null);
  const view = useRef<EditorView | null>(null);
  const calls = useRef({ onChange, onSubmit });
  calls.current = { onChange, onSubmit };
  const latest = useRef(value);
  latest.current = value;

  useEffect(() => {
    const submit = () => {
      calls.current.onSubmit?.();
      return Boolean(calls.current.onSubmit);
    };
    const editor = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: latest.current,
        extensions: [
          lineNumbers(),
          foldGutter(),
          codeFolding(),
          foldService.of((state, from) => jsonFold(textOf(state.doc), from)),
          history(),
          bracketMatching(),
          closeBrackets(),
          language,
          syntaxHighlighting(colors),
          look,
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ 'aria-label': label }),
          EditorState.readOnly.of(readOnly),
          intellijKeys(),
          keymap.of([
            { key: 'Mod-Enter', run: submit },
            { key: 'Mod-s', run: submit },
            ...foldKeymap,
            ...closeBracketsKeymap,
            ...historyKeymap,
            // Without onSubmit, Ctrl+Enter is the page's and must not add a line.
            ...defaultKeymap.filter((k) => k.key !== 'Mod-Enter'),
            indentWithTab,
          ]),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) calls.current.onChange(u.state.doc.toString());
          }),
        ],
      }),
    });
    view.current = editor;
    return () => {
      view.current = null;
      editor.destroy();
    };
  }, [readOnly, label]);

  // Text set from outside: another value, or the formatted one.
  useEffect(() => {
    const editor = view.current;
    if (editor && editor.state.doc.toString() !== value) {
      editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: value } });
    }
  }, [value]);

  useEffect(() => {
    if (autoFocus) view.current?.focus();
  }, [autoFocus]);

  return <div ref={host} className="json-editor" />;
}
