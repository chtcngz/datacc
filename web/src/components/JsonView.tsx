import { memo, useEffect, useMemo, useRef, useState } from 'react';
import type { JsonNode } from '../httpAnswer';

declare global {
  /** public/panels/json-view.js, which the Kafka and NATS panels and Rıhtım use too. */
  const JsonView: {
    /** Whether the text is a JSON object or list. */
    is(text: string): boolean;
    /** The text formatted, its values as they were written; null if it is no JSON object or list. */
    pretty(text: string): string | null;
    /** The text as a tree of its values as they were written; null if it is no JSON object or list, or too long. */
    parse(text: string): JsonNode | null;
    format(node: JsonNode): string;
    parts(text: string): Array<['' | 'key' | 'str' | 'num' | 'word', string]>;
    create(text: string, options?: { bar?: boolean }): HTMLElement | null;
  };
}

/** Whether JsonTree can show the value. */
export const isJsonText = (text: string): boolean => JsonView.is(text);

/** JSON that opens and closes by depth. Text that is too much for a tree is shown as it is. */
export const JsonTree = memo(function JsonTree({ text, bar = true, barIn, className = '' }: { text: string; bar?: boolean; barIn?: HTMLElement | null; className?: string }) {
  const box = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const view = JsonView.create(text, { bar });
    if (view) box.current?.replaceChildren(view);
    else if (box.current) box.current.textContent = text;
    const head = barIn && view?.querySelector('.jv-bar');
    if (!head) return;
    // The line with the depths goes into another one of the page; its buttons still belong to the tree.
    barIn.replaceChildren(head);
    return () => head.remove();
  }, [text, bar, barIn]);
  return <div ref={box} className={`json-tree ${className}`} />;
});

/** JSON on one line, colored. Only the beginning of a long one. */
export function JsonLine({ text, max = 400 }: { text: string; max?: number }) {
  return (
    <span className="jv-inline">
      {JsonView.parts(text.slice(0, max)).map(([kind, part], i) =>
        kind ? (
          <span key={i} className={`jv-${kind}`}>
            {part}
          </span>
        ) : (
          part
        ),
      )}
      {text.length > max && '…'}
    </span>
  );
}

/** A value in a table: JSON is colored and opens under its line, other text stays as it is. */
export const JsonValue = memo(function JsonValue({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const json = useMemo(() => isJsonText(text), [text]);
  if (!json) return <>{text}</>;
  return (
    <span className="json-value">
      <button
        type="button"
        className="json-value-toggle"
        aria-expanded={open}
        title={open ? 'Close' : 'Open as JSON'}
        aria-label={open ? 'Close the JSON' : 'Open as JSON'}
        onClick={() => setOpen((o) => !o)}
      />
      {open ? <JsonTree text={text} /> : <JsonLine text={text} />}
    </span>
  );
});
