import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  buildDiagram,
  HEAD_HEIGHT,
  inArea,
  linkPath,
  ROW_HEIGHT,
  shortType,
  showsColumns,
  tableId,
  type DiagramTable,
} from '../diagram';
import type { SchemaInfo } from '../types';
import { useReturnFocus } from '../useReturnFocus';
import { saveSvg } from '../svgExport';
import { CloseIcon, DownloadIcon, MinusIcon, PlusIcon } from './Icons';

export interface DiagramTarget {
  schemas: SchemaInfo[];
  schema: string;
  /** Without a table the whole schema is drawn. */
  table?: string;
}

interface View {
  x: number;
  y: number;
  zoom: number;
}

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 2.5;
const PADDING = 24;
const clip = (text: string, chars: number) => (text.length > chars ? `${text.slice(0, Math.max(1, chars - 1))}…` : text);

export function DiagramView({
  target,
  onOpenTable,
  onClose,
}: {
  target: DiagramTarget;
  onOpenTable: (schema: string, table: string) => void;
  onClose: () => void;
}) {
  useReturnFocus();
  const [distance, setDistance] = useState(1);
  const [keysOnly, setKeysOnly] = useState(false);
  const [moved, setMoved] = useState<Record<string, { x: number; y: number }>>({});
  const [active, setActive] = useState<string | null>(null);
  const [view, setView] = useState<View>({ x: PADDING, y: PADDING, zoom: 1 });
  const [size, setSize] = useState({ width: 0, height: 0 });
  /** While the diagram is saved all of it is drawn, not only what is in sight. */
  const [saving, setSaving] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGGElement>(null);
  const dragRef = useRef<{ id: string | null; fromX: number; fromY: number; x: number; y: number } | null>(null);

  const diagram = useMemo(
    () => buildDiagram(target.schemas, { schema: target.schema, table: target.table, distance, keysOnly }),
    [target, distance, keysOnly],
  );
  const tables = useMemo(
    () => new Map(diagram.tables.map((t): [string, DiagramTable] => [t.id, { ...t, ...moved[t.id] }])),
    [diagram, moved],
  );

  const drawn = useMemo(() => {
    if (saving) return { tables: [...tables.values()], links: diagram.links };
    return inArea(tables, diagram.links, {
      left: -view.x / view.zoom,
      top: -view.y / view.zoom,
      right: (size.width - view.x) / view.zoom,
      bottom: (size.height - view.y) / view.zoom,
    });
  }, [saving, tables, diagram, view, size]);
  const withColumns = saving || showsColumns(drawn.tables, view.zoom);

  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const measure = () => setSize({ width: box.clientWidth, height: box.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

  const fit = useCallback(() => {
    const box = boxRef.current;
    if (!box || diagram.tables.length === 0) return;
    const room = (size: number, need: number) => (size - 2 * PADDING) / Math.max(1, need);
    const zoom = Math.max(MIN_ZOOM, Math.min(1, room(box.clientWidth, diagram.width), room(box.clientHeight, diagram.height)));
    setView({
      zoom,
      x: Math.max(PADDING, (box.clientWidth - diagram.width * zoom) / 2),
      y: Math.max(PADDING, (box.clientHeight - diagram.height * zoom) / 2),
    });
  }, [diagram]);

  useLayoutEffect(() => {
    setMoved({});
    fit();
  }, [fit]);

  useEffect(() => {
    boxRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const zoomAt = useCallback((factor: number, px: number, py: number) => {
    setView((v) => {
      const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, v.zoom * factor));
      const by = zoom / v.zoom;
      return { zoom, x: px - (px - v.x) * by, y: py - (py - v.y) * by };
    });
  }, []);
  const zoomBy = (factor: number) =>
    zoomAt(factor, (boxRef.current?.clientWidth ?? 0) / 2, (boxRef.current?.clientHeight ?? 0) / 2);

  // React listens to the wheel passively, so the page would zoom along with the diagram.
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = box.getBoundingClientRect();
      if (e.shiftKey) setView((v) => ({ ...v, x: v.x - (e.deltaX || e.deltaY) }));
      else zoomAt(Math.exp(-e.deltaY * 0.0012), e.clientX - rect.left, e.clientY - rect.top);
    };
    box.addEventListener('wheel', onWheel, { passive: false });
    return () => box.removeEventListener('wheel', onWheel);
  }, [zoomAt]);

  const startDrag = (e: React.PointerEvent, t: DiagramTable | null) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    boxRef.current?.focus();
    setActive(t?.id ?? null);
    dragRef.current = { id: t?.id ?? null, fromX: e.clientX, fromY: e.clientY, x: t?.x ?? view.x, y: t?.y ?? view.y };
  };
  const drag = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    const dx = e.clientX - d.fromX;
    const dy = e.clientY - d.fromY;
    const { id } = d;
    const box = boxRef.current;
    if (box && !box.hasPointerCapture(e.pointerId)) {
      if (Math.abs(dx) + Math.abs(dy) < 4) return;
      // Not before the mouse moves: a captured pointer sends its double click to the canvas.
      box.setPointerCapture(e.pointerId);
    }
    if (id === null) setView((v) => ({ ...v, x: d.x + dx, y: d.y + dy }));
    else setMoved((m) => ({ ...m, [id]: { x: d.x + dx / view.zoom, y: d.y + dy / view.zoom } }));
  };
  const stopDrag = () => {
    dragRef.current = null;
  };

  const exportSvg = () => {
    const drawing = svgRef.current;
    if (!drawing) return;
    const placed = [...tables.values()];
    const left = Math.min(...placed.map((t) => t.x)) - PADDING;
    const top = Math.min(...placed.map((t) => t.y)) - PADDING;
    const width = Math.max(...placed.map((t) => t.x + t.width)) + 2 * PADDING - left;
    const height = Math.max(...placed.map((t) => t.y + t.height)) + PADDING - top;
    const background = getComputedStyle(boxRef.current!).backgroundColor;
    flushSync(() => setSaving(true));
    saveSvg(drawing, { x: left, y: top, width, height }, background, `${target.table ?? target.schema}_diagram.svg`);
    setSaving(false);
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        className="modal-card diagram-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Diagram"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <span>
            Diagram · {target.schema}
            {target.table ? `.${target.table}` : ''}
          </span>
          <div className="diagram-tools">
            <span className="diagram-count">
              {diagram.tables.length} tables · {diagram.links.length} keys
            </span>
            {target.table && (
              <label>
                Neighbours
                <select value={distance} onChange={(e) => setDistance(Number(e.target.value))}>
                  <option value={1}>1 key away</option>
                  <option value={2}>2 keys away</option>
                  <option value={3}>3 keys away</option>
                  <option value={1000}>all</option>
                </select>
              </label>
            )}
            <label>
              <input type="checkbox" checked={keysOnly} onChange={(e) => setKeysOnly(e.target.checked)} />
              Keys only
            </label>
            <button type="button" className="btn btn-icon btn-ghost" onClick={() => zoomBy(1 / 1.25)} title="Zoom out" aria-label="Zoom out">
              <MinusIcon size={12} />
            </button>
            <span className="diagram-zoom">{Math.round(view.zoom * 100)}%</span>
            <button type="button" className="btn btn-icon btn-ghost" onClick={() => zoomBy(1.25)} title="Zoom in" aria-label="Zoom in">
              <PlusIcon size={12} />
            </button>
            <button type="button" className="btn btn-ghost" onClick={fit}>
              Fit
            </button>
            <button
              type="button"
              className="btn btn-icon btn-ghost"
              onClick={exportSvg}
              disabled={diagram.tables.length === 0}
              title="Save as SVG"
              aria-label="Save as SVG"
            >
              <DownloadIcon size={12} />
            </button>
            <button type="button" className="btn btn-icon btn-ghost" onClick={onClose} aria-label="Close">
              <CloseIcon size={12} />
            </button>
          </div>
        </div>
        <div
          ref={boxRef}
          className="diagram-canvas"
          tabIndex={-1}
          onPointerDown={(e) => startDrag(e, null)}
          onPointerMove={drag}
          onPointerUp={stopDrag}
          onPointerCancel={stopDrag}
        >
          {diagram.tables.length === 0 && <div className="diagram-empty">This schema has no tables.</div>}
          <svg width="100%" height="100%">
            <defs>
              <pattern id="erd-grid" width="22" height="22" patternUnits="userSpaceOnUse">
                <circle cx="1.2" cy="1.2" r="1.1" className="diagram-dot" />
              </pattern>
            </defs>
            <rect width="100%" height="100%" fill="url(#erd-grid)" />
            <g ref={svgRef} transform={`translate(${view.x},${view.y}) scale(${view.zoom})`}>
              {drawn.links.map((l) => {
                const lit = active !== null && (l.from === active || l.to === active);
                const to = tables.get(l.to);
                const path = linkPath(l, tables);
                const end = path.slice(path.lastIndexOf(' ') + 1).split(',').map(Number);
                return (
                  <g key={`${l.from}/${l.name}`} className={`diagram-link${lit ? ' lit' : ''}`}>
                    <title>{`${l.name}: (${l.fromColumns.join(', ')}) → ${to?.table.name} (${l.toColumns.join(', ')})`}</title>
                    <path className="hit" d={path} />
                    <path className="line" d={path} />
                    <circle cx={end[0]} cy={end[1]} r={3.5} />
                  </g>
                );
              })}
              {drawn.tables.map((t) => (
                <TableBox
                  key={t.id}
                  table={t}
                  title={t.schema === target.schema ? t.table.name : `${t.schema}.${t.table.name}`}
                  main={t.id === tableId(target.schema, target.table ?? '')}
                  active={t.id === active}
                  withColumns={withColumns}
                  onPointerDown={(e) => startDrag(e, t)}
                  onDoubleClick={() => onOpenTable(t.schema, t.table.name)}
                />
              ))}
            </g>
          </svg>
        </div>
      </div>
    </div>
  );
}

function TableBox({
  table: t,
  title,
  main,
  active,
  withColumns,
  onPointerDown,
  onDoubleClick,
}: {
  table: DiagramTable;
  title: string;
  /** The table the diagram was opened for. */
  main: boolean;
  active: boolean;
  withColumns: boolean;
  onPointerDown: (e: React.PointerEvent) => void;
  onDoubleClick: () => void;
}) {
  const chars = Math.floor((t.width - 16) / 7.3);
  return (
    <g
      className={`diagram-table${main ? ' main' : ''}${active ? ' active' : ''}`}
      transform={`translate(${t.x},${t.y})`}
      data-table={title}
      onPointerDown={onPointerDown}
      onDoubleClick={onDoubleClick}
    >
      <title>{`${title}\nDouble-click: open data · Drag: move`}</title>
      <rect className="body" width={t.width} height={t.height} rx={7} />
      <rect className="head-bg" x={1} y={1} width={Math.max(0, t.width - 2)} height={HEAD_HEIGHT - 2} rx={6} />
      <text className="name" x={11} y={HEAD_HEIGHT / 2 + 4}>
        {clip(title, chars)}
      </text>
      {t.columns.length > 0 && <line className="rule" x1={0} x2={t.width} y1={HEAD_HEIGHT - 2} y2={HEAD_HEIGHT - 2} />}
      {withColumns && t.columns.map((c, i) => {
        const y = HEAD_HEIGHT + i * ROW_HEIGHT + ROW_HEIGHT / 2 + 4;
        const type = shortType(c.type) + (c.nullable ? '?' : '');
        const room = Math.max(4, chars - 3 - c.name.length);
        return (
          <g key={c.name}>
            {(c.primary || c.foreign) && (
              <text className={c.primary ? 'mark pk' : 'mark fk'} x={9} y={y}>
                {c.primary ? 'P' : 'F'}
              </text>
            )}
            <text className="column" x={24} y={y}>
              {clip(c.name, chars - 6)}
            </text>
            <text className="type" x={t.width - 8} y={y} textAnchor="end">
              {clip(type, room)}
            </text>
          </g>
        );
      })}
    </g>
  );
}
