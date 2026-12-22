import { useEffect, useMemo, useRef, useState } from 'react';
import {
  axisNumbers,
  buildChart,
  isNumberType,
  MAX_SERIES,
  niceTicks,
  timeTicks,
  type Aggregate,
  type ChartData,
  type ChartSpec,
  type ChartType,
} from '../chart';
import { readableDate } from '../cellText';
import { saveSvg } from '../svgExport';
import type { QueryColumn } from '../types';
import { DownloadIcon } from './Icons';

const TOP = 14;
const BOTTOM = 34;
const RIGHT = 18;
const AGGREGATES: [Aggregate, string][] = [
  ['none', 'Each row'],
  ['sum', 'Sum'],
  ['avg', 'Average'],
  ['min', 'Lowest'],
  ['max', 'Highest'],
  ['count', 'Count'],
];

/** A chart of the rows the grid shows. The grid itself is the table behind it. */
export function ChartView({
  columns,
  rows,
  spec,
  onChange,
  name,
}: {
  columns: QueryColumn[];
  rows: unknown[][];
  spec: ChartSpec;
  onChange: (spec: ChartSpec) => void;
  name: string;
}) {
  const plotRef = useRef<HTMLDivElement>(null);
  const drawnRef = useRef<SVGGElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const box = plotRef.current;
    if (!box) return;
    const observer = new ResizeObserver(() => setSize({ width: box.clientWidth, height: box.clientHeight }));
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

  const data = useMemo(() => buildChart(columns, rows, spec), [columns, rows, spec]);
  const title = (i: number) => columns[i].label ?? columns[i].name;
  const numbers = columns.flatMap((c, i) => (isNumberType(c.dataType) ? [i] : []));
  // Anything can be counted.
  const choices = spec.aggregate === 'count' ? columns.map((_, i) => i) : numbers;

  const toggle = (column: number) => {
    const ys = [...spec.ys];
    const at = ys.indexOf(column);
    if (at >= 0) ys[at] = null;
    else {
      const free = ys.indexOf(null);
      if (free >= 0) ys[free] = column;
      else ys.push(column);
    }
    onChange({ ...spec, ys });
  };
  const chosen = spec.ys.filter((y): y is number => y !== null);

  return (
    <div className="chart-view" onKeyDown={(e) => e.stopPropagation()}>
      <div className="chart-options">
        <label>
          Type
          <select className="limit-select" value={spec.type} onChange={(e) => onChange({ ...spec, type: e.target.value as ChartType })}>
            <option value="bar">Bars</option>
            <option value="line">Lines</option>
            <option value="scatter">Dots</option>
          </select>
        </label>
        <label>
          X
          <select className="limit-select" value={spec.x} onChange={(e) => onChange({ ...spec, x: Number(e.target.value) })}>
            {columns.map((c, i) => (
              <option key={c.name} value={i}>
                {title(i)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Values
          <select
            className="limit-select"
            value={spec.aggregate}
            onChange={(e) => {
              const aggregate = e.target.value as Aggregate;
              // Text can only be counted.
              const ys = aggregate === 'count' ? spec.ys : spec.ys.map((y) => (y !== null && numbers.includes(y) ? y : null));
              onChange({ ...spec, aggregate, ys });
            }}
          >
            {AGGREGATES.map(([value, text]) => (
              <option key={value} value={value}>
                {text}
              </option>
            ))}
          </select>
        </label>
        <label>
          Split by
          <select
            className="limit-select"
            value={spec.split ?? ''}
            onChange={(e) => onChange({ ...spec, split: e.target.value === '' ? null : Number(e.target.value) })}
          >
            <option value="">(nothing)</option>
            {columns.map((c, i) => (
              <option key={c.name} value={i}>
                {title(i)}
              </option>
            ))}
          </select>
        </label>
        <div className="chart-ys" role="group" aria-label="Y columns">
          <span>Y</span>
          {spec.split !== null ? (
            <select
              className="limit-select"
              aria-label="Y column"
              value={chosen[0] ?? ''}
              onChange={(e) => onChange({ ...spec, ys: [Number(e.target.value)] })}
            >
              {chosen.length === 0 && <option value="">Column…</option>}
              {choices.map((i) => (
                <option key={i} value={i}>
                  {title(i)}
                </option>
              ))}
            </select>
          ) : (
            choices.map((i) => (
              <label key={i}>
                <input
                  type="checkbox"
                  checked={chosen.includes(i)}
                  disabled={!chosen.includes(i) && chosen.length >= MAX_SERIES}
                  onChange={() => toggle(i)}
                />
                {title(i)}
              </label>
            ))
          )}
        </div>
        <button
          type="button"
          className="btn btn-icon btn-ghost"
          title="Save as SVG"
          aria-label="Save chart as SVG"
          disabled={data.series.length === 0}
          onClick={() => {
            const box = plotRef.current;
            if (drawnRef.current && box) {
              saveSvg(drawnRef.current, { x: 0, y: 0, ...size }, getComputedStyle(box).backgroundColor, `${name}_chart.svg`);
            }
          }}
        >
          <DownloadIcon size={12} />
        </button>
      </div>
      {(data.series.length > 1 || data.notes.length > 0) && (
        <div className="chart-legend">
          {data.series.length > 1 &&
            data.series.map((s) => (
              <span key={s.slot}>
                <i className={spec.type === 'line' ? 'line' : ''} style={{ background: `var(--chart-${s.slot + 1})` }} />
                {s.name}
              </span>
            ))}
          {data.notes.length > 0 && <span className="chart-notes">{data.notes.join(' ')}</span>}
        </div>
      )}
      <div className="chart-plot" ref={plotRef}>
        {data.series.length === 0 || data.labels.length === 0 ? (
          <div className="compare-empty">{data.series.length === 0 ? 'Choose a Y column.' : 'There are no rows to draw.'}</div>
        ) : (
          size.width > 0 && <Plot data={data} type={spec.type} size={size} drawnRef={drawnRef} />
        )}
      </div>
    </div>
  );
}

function Plot({
  data,
  type,
  size,
  drawnRef,
}: {
  data: ChartData;
  type: ChartType;
  size: { width: number; height: number };
  drawnRef: React.RefObject<SVGGElement>;
}) {
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => setHover(null), [data, type]);

  const { labels, positions, series } = data;
  const all = series.flatMap((s) => s.values).filter((v): v is number => v !== null);
  const low = all.reduce((a, b) => Math.min(a, b), all[0] ?? 0);
  const high = all.reduce((a, b) => Math.max(a, b), all[0] ?? 1);
  // The length of a bar is its value, so bars start at zero.
  const ticks = type === 'bar' ? niceTicks(Math.min(0, low), Math.max(0, high) || (low < 0 ? 0 : 1)) : niceTicks(low, high);
  const tickText = axisNumbers(ticks);
  const left = Math.max(...tickText.map((t) => t.length)) * 7 + 18;
  const width = Math.max(40, size.width - left - RIGHT);
  const height = Math.max(40, size.height - TOP - BOTTOM);
  const bottom = TOP + height;
  const y = (v: number) => bottom - ((v - ticks[0]) / (ticks[ticks.length - 1] - ticks[0])) * height;

  const scaled = data.kind !== 'category' && type !== 'bar';
  const first = positions[0];
  const span = positions[positions.length - 1] - first;
  const band = width / labels.length;
  const x = (i: number) => left + (!scaled ? band * (i + 0.5) : span === 0 ? width / 2 : ((positions[i] - first) / span) * width);

  const xTicks = useMemo((): { at: number; label: string }[] => {
    const at = (p: number) => left + ((p - first) / span) * width;
    if (scaled && span > 0) {
      if (data.kind === 'time') {
        const times = timeTicks(first, first + span, Math.max(2, Math.floor(width / 110)));
        return times.map((t) => ({ at: at(t.at), label: t.label }));
      }
      const values = niceTicks(first, first + span, Math.max(2, Math.floor(width / 90))).filter((v) => v >= first && v <= first + span);
      const text = axisNumbers(values);
      return values.map((v, i) => ({ at: at(v), label: text[i] }));
    }
    const short = (s: string) => {
      const text = readableDate(s);
      return text.length > 18 ? `${text.slice(0, 17)}…` : text;
    };
    const longest = Math.min(18, Math.max(...labels.map((l) => readableDate(l).length)));
    const every = Math.max(1, Math.ceil((longest * 6.6 + 14) / band));
    return labels.flatMap((l, i) => (i % every === 0 ? [{ at: left + band * (i + 0.5), label: short(l) }] : []));
  }, [data, scaled, first, span, width, left, band, labels]);

  const barWidth = Math.max(1, Math.min(24, (band * 0.8 - 2 * (series.length - 1)) / series.length));
  const barX = (i: number, s: number) => x(i) + (s - series.length / 2) * (barWidth + 2) + 1;
  const color = (slot: number) => `var(--chart-${slot + 1})`;

  const nearest = (px: number): number => {
    if (!scaled) return Math.min(labels.length - 1, Math.max(0, Math.floor((px - left) / band)));
    let from = 0;
    let to = labels.length - 1;
    while (to - from > 1) {
      const middle = (from + to) >> 1;
      if (x(middle) < px) from = middle;
      else to = middle;
    }
    return px - x(from) < x(to) - px ? from : to;
  };
  const nearestDot = (px: number, py: number): number => {
    let best = 0;
    let distance = Infinity;
    for (let i = 0; i < labels.length; i++) {
      for (const s of series) {
        const v = s.values[i];
        if (v === null) continue;
        const d = (x(i) - px) ** 2 + (y(v) - py) ** 2;
        if (d < distance) {
          distance = d;
          best = i;
        }
      }
    }
    return best;
  };

  const linePath = (values: (number | null)[]) => {
    let pen = 'M';
    return values
      .map((v, i) => {
        if (v === null) {
          pen = 'M';
          return '';
        }
        const step = `${pen}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
        pen = 'L';
        return step;
      })
      .join('');
  };
  const barPath = (v: number, i: number, s: number) => {
    const zero = y(0);
    const end = y(v);
    const r = Math.min(4, barWidth / 2, Math.abs(end - zero));
    const inward = end < zero ? r : -r;
    const x0 = barX(i, s);
    const x1 = x0 + barWidth;
    return `M${x0},${zero}V${end + inward}Q${x0},${end} ${x0 + r},${end}H${x1 - r}Q${x1},${end} ${x1},${end + inward}V${zero}Z`;
  };
  const dots = type === 'scatter' || (type === 'line' && labels.length <= 40);

  return (
    <>
      <svg
        width={size.width}
        height={size.height}
        role="img"
        aria-label={`Chart of ${series.map((s) => s.name).join(', ')}. Left and right arrows read the values.`}
        tabIndex={0}
        onPointerMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const px = e.clientX - rect.left;
          const py = e.clientY - rect.top;
          setHover(type === 'scatter' ? nearestDot(px, py) : nearest(px));
        }}
        onPointerLeave={() => setHover(null)}
        onBlur={() => setHover(null)}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
          e.preventDefault();
          const by = e.key === 'ArrowLeft' ? -1 : 1;
          setHover((h) => (h === null ? (by > 0 ? 0 : labels.length - 1) : Math.min(labels.length - 1, Math.max(0, h + by))));
        }}
      >
        <g ref={drawnRef}>
          {ticks.map((t, i) => (
            <g key={t}>
              <line className={t === 0 ? 'chart-zero' : 'chart-grid'} x1={left} x2={left + width} y1={y(t)} y2={y(t)} />
              <text className="chart-tick" x={left - 8} y={y(t) + 4} textAnchor="end">
                {tickText[i]}
              </text>
            </g>
          ))}
          {xTicks.map((t) => (
            <text key={`${t.at}`} className="chart-tick" x={t.at} y={bottom + 20} textAnchor="middle">
              {t.label}
            </text>
          ))}
          {series.map((s, si) => (
            <g key={s.slot}>
              {type === 'line' && <path className="chart-line" d={linePath(s.values)} style={{ stroke: color(s.slot) }} />}
              {type === 'bar' &&
                s.values.map((v, i) =>
                  v === null ? null : (
                    <path key={i} d={barPath(v, i, si)} style={{ fill: color(s.slot), fillOpacity: hover === null || hover === i ? 1 : 0.55 }} />
                  ),
                )}
              {dots &&
                s.values.map((v, i) =>
                  v === null ? null : <circle key={i} className="chart-dot" cx={x(i)} cy={y(v)} r={4} style={{ fill: color(s.slot) }} />,
                )}
            </g>
          ))}
        </g>
        {hover !== null && type !== 'bar' && (
          <g pointerEvents="none">
            {type === 'line' && <line className="chart-cross" x1={x(hover)} x2={x(hover)} y1={TOP} y2={bottom} />}
            {series.map((s) => {
              const v = s.values[hover];
              return v === null || v === undefined ? null : (
                <circle key={s.slot} className="chart-dot" cx={x(hover)} cy={y(v)} r={5.5} style={{ fill: color(s.slot) }} />
              );
            })}
          </g>
        )}
      </svg>
      {hover !== null && hover < labels.length && (
        <div
          className="chart-tip"
          role="status"
          style={x(hover) > size.width / 2 ? { right: size.width - x(hover) + 14 } : { left: x(hover) + 14 }}
        >
          <div className="chart-tip-title">{readableDate(labels[hover])}</div>
          {series.map((s) => {
            const v = s.values[hover];
            return (
              <div key={s.slot} className="chart-tip-row">
                <i style={{ background: color(s.slot) }} />
                <b>{v === null ? 'NULL' : v.toLocaleString('en-US', { maximumFractionDigits: 6 })}</b>
                <span>{s.name}</span>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
