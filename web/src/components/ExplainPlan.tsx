import type { QueryResponse } from '../types';

export interface ExplainNode {
  'Node Type': string;
  'Relation Name'?: string;
  'Index Name'?: string;
  Alias?: string;
  'Join Type'?: string;
  'Startup Cost'?: number;
  'Total Cost'?: number;
  'Plan Rows'?: number;
  'Actual Startup Time'?: number;
  'Actual Total Time'?: number;
  'Actual Rows'?: number;
  'Actual Loops'?: number;
  'Shared Hit Blocks'?: number;
  'Shared Read Blocks'?: number;
  Filter?: string;
  'Index Cond'?: string;
  'Sort Key'?: string[];
  Plans?: ExplainNode[];
}

export interface ExplainPlanRoot {
  Plan: ExplainNode;
  'Planning Time'?: number;
  'Execution Time'?: number;
}

export function detectExplainPlan(result: QueryResponse | null): ExplainPlanRoot | null {
  if (!result || result.columns.length !== 1 || result.rows.length !== 1) return null;
  if (result.columns[0].name.toUpperCase() !== 'QUERY PLAN') return null;
  let raw: unknown = result.rows[0][0];
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const first = raw[0] as ExplainPlanRoot;
  if (!first || typeof first !== 'object' || !first.Plan || !first.Plan['Node Type']) {
    return null;
  }
  return first;
}

function renderNode(node: ExplainNode, totalTime: number, depth: number, keyPath: string) {
  const hasActual = typeof node['Actual Total Time'] === 'number';
  const actTime = hasActual ? (node['Actual Total Time'] as number) : 0;
  const rawPct = totalTime > 0 ? Math.min(100, Math.max(0, (actTime / totalTime) * 100)) : 0;
  const barPct = hasActual ? Math.max(2, rawPct) : 0;
  const isSeqHeavy = node['Node Type'] === 'Seq Scan' && (node['Actual Rows'] ?? 0) > 1000;
  const tier = !hasActual
    ? ''
    : (depth > 0 && rawPct >= 50) || isSeqHeavy
      ? 'hotspot-high'
      : rawPct >= 20
        ? 'hotspot-mid'
        : 'hotspot-low';
  const target = node['Relation Name'] || node['Index Name'] || '';
  const hit = node['Shared Hit Blocks'] ?? 0;
  const read = node['Shared Read Blocks'] ?? 0;
  const loops = node['Actual Loops'] ?? 1;

  return (
    <div key={keyPath} className="explain-node-wrap">
      <div className={`explain-node${tier ? ` ${tier}` : ''}`} style={{ marginLeft: depth * 18 }}>
        <div className="explain-node-head">
          <div className="explain-node-title">
            <span className="explain-node-type">{node['Node Type']}</span>
            {node['Join Type'] && <span className="explain-chip">{node['Join Type']}</span>}
            {(isSeqHeavy || (depth > 0 && rawPct >= 60)) && (
              <span className="explain-hotspot-badge">
                {isSeqHeavy ? 'HOTSPOT · SEQ SCAN' : 'HOTSPOT'}
              </span>
            )}
            {target && <span className="explain-node-rel">{target}</span>}
            {node.Alias && node.Alias !== target && (
              <span className="explain-node-alias">as {node.Alias}</span>
            )}
          </div>
          <div className="explain-node-metrics status-mono">
            {hasActual && (
              <>
                <span className={`explain-pct-pill${tier ? ` ${tier}` : ''}`}>{rawPct.toFixed(0)}%</span>
                <span>
                  {actTime.toFixed(3)} ms{loops > 1 ? ` ×${loops}` : ''}
                </span>
              </>
            )}
            {typeof node['Actual Rows'] === 'number' && (
              <span title={`Planned: ${node['Plan Rows'] ?? 0}`}>
                rows: {node['Actual Rows'].toLocaleString('en-US')}
                {typeof node['Plan Rows'] === 'number' ? ` (est ${node['Plan Rows'].toLocaleString('en-US')})` : ''}
              </span>
            )}
            {(hit > 0 || read > 0) && (
              <span title="Shared buffer blocks hit / read">
                buf: {hit} hit{read > 0 ? ` / ${read} read` : ''}
              </span>
            )}
          </div>
        </div>
        {hasActual && (
          <div className="explain-bar-track">
            <div className={`explain-bar-fill${tier ? ` ${tier}` : ''}`} style={{ width: `${barPct}%` }} />
          </div>
        )}
        {(node.Filter || node['Index Cond'] || node['Sort Key']) && (
          <div className="explain-node-detail status-mono">
            {node['Index Cond'] && <div>Index Cond: {node['Index Cond']}</div>}
            {node.Filter && <div>Filter: {node.Filter}</div>}
            {node['Sort Key'] && <div>Sort Key: {node['Sort Key'].join(', ')}</div>}
          </div>
        )}
      </div>
      {(node.Plans ?? []).map((child, idx) => renderNode(child, totalTime, depth + 1, `${keyPath}.${idx}`))}
    </div>
  );
}

export function ExplainPlanView({ plan }: { plan: ExplainPlanRoot }) {
  const execTime = plan['Execution Time'] ?? plan.Plan['Actual Total Time'] ?? 0;
  const planTime = plan['Planning Time'] ?? 0;

  return (
    <div className="explain-plan">
      <div className="explain-summary">
        <span className="explain-stat">
          <strong>Execution</strong>
          <span className="status-mono">{execTime.toFixed(3)} ms</span>
        </span>
        <span className="explain-stat">
          <strong>Planning</strong>
          <span className="status-mono">{planTime.toFixed(3)} ms</span>
        </span>
        {typeof plan.Plan['Total Cost'] === 'number' && (
          <span className="explain-stat">
            <strong>Cost</strong>
            <span className="status-mono">{plan.Plan['Total Cost'].toFixed(2)}</span>
          </span>
        )}
        <span className="explain-legend">
          <i className="hotspot-low" /> &lt;20%
          <i className="hotspot-mid" /> 20–50%
          <i className="hotspot-high" /> Hotspot
        </span>
      </div>
      <div className="explain-tree">{renderNode(plan.Plan, Math.max(execTime, 0.001), 0, 'root')}</div>
    </div>
  );
}
