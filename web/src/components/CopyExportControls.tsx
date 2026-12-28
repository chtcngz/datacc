import { useEffect, useRef, useState } from 'react';
import { setCopySettings, useCopySettings } from '../copyFormat';
import { formatInfo, ROW_FORMATS, type FileFormat } from '../rowExport';
import { CheckIcon, ChevronDownIcon, DownloadIcon } from './Icons';
import { keyHint } from '../keyHint';

/** Which rows go into a file. */
export type ExportScope = 'selected' | 'shown' | 'all';

const count = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'row' : 'rows'}`;

/** Open until a click elsewhere or Esc. */
function usePopover() {
  const ref = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return { ref, open, setOpen };
}

/** What Ctrl+C makes of the selected cells. The choice stays, for every grid. */
export function CopyFormatPicker({ onPicked }: { onPicked: () => void }) {
  const { ref, open, setOpen } = usePopover();
  const { format, header } = useCopySettings();
  return (
    <div className="export-dropdown" ref={ref}>
      <button
        type="button"
        className="btn btn-ghost dg-text-btn"
        onClick={() => setOpen(!open)}
        aria-haspopup="menu"
        aria-expanded={open}
        title={keyHint(`Ctrl+C copies the selected cells as ${formatInfo(format).label}`)}
      >
        <span>
          <span className="copy-word">Copy as </span>
          {formatInfo(format).short}
        </span>
        <ChevronDownIcon size={10} />
      </button>
      {open && (
        <div className="export-menu" role="menu">
          <div className="context-menu-header">{keyHint('Ctrl+C copies as')}</div>
          {ROW_FORMATS.map((f) => (
            <div key={f.id} role="none">
              {f.id === 'csv' && <div className="export-menu-divider" />}
              <button
                type="button"
                role="menuitemradio"
                aria-checked={f.id === format}
                className={`export-menu-item format-item${f.id === format ? ' active-opt' : ''}`}
                onClick={() => {
                  setCopySettings({ format: f.id });
                  setOpen(false);
                  onPicked();
                }}
              >
                <span className="format-check">{f.id === format && <CheckIcon size={11} />}</span>
                {f.label}
              </button>
            </div>
          ))}
          <div className="export-menu-divider" />
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={header}
            className="export-menu-item format-item"
            onClick={() => setCopySettings({ header: !header })}
          >
            <span className="format-check">{header && <CheckIcon size={11} />}</span>
            Column names above CSV and TSV
          </button>
        </div>
      )}
    </div>
  );
}

/** Saves the selected rows, the rows in view or all of them as a file. */
export function ExportButton({
  exporting,
  selectedRows,
  shownRows,
  canExportAll,
  allLabel,
  onExport,
}: {
  exporting: boolean;
  selectedRows: number;
  shownRows: number;
  canExportAll: boolean;
  allLabel: string;
  onExport: (format: FileFormat, scope: ExportScope) => void;
}) {
  const { ref, open, setOpen } = usePopover();
  const { file } = useCopySettings();
  const [wanted, setWanted] = useState<ExportScope>('shown');
  // The other formats are written in the browser, from the rows it has.
  const allFits = canExportAll && (file === 'csv' || file === 'json' || file === 'xlsx');
  const scope = (wanted === 'all' && !allFits) || (wanted === 'selected' && selectedRows === 0) ? 'shown' : wanted;
  const scopes: { id: ExportScope; label: string; note: string; off: boolean }[] = [
    { id: 'selected', label: 'Selected', note: count(selectedRows), off: selectedRows === 0 },
    { id: 'shown', label: 'In view', note: count(shownRows), off: false },
    { id: 'all', label: allLabel, note: allFits || !canExportAll ? 'up to 100,000' : 'Excel, CSV, JSON only', off: !allFits },
  ];
  return (
    <div className="export-dropdown" ref={ref}>
      <button
        type="button"
        className="btn btn-ghost dg-text-btn"
        disabled={exporting}
        onClick={() => {
          // More than one row selected: most likely those are meant.
          if (!open) setWanted(selectedRows > 1 ? 'selected' : 'shown');
          setOpen(!open);
        }}
        title="Export to a file (Excel, CSV, JSON, SQL…)"
        aria-label="Export to a file"
        aria-expanded={open}
      >
        {exporting ? <span className="spinner" /> : <DownloadIcon size={14} />}
        <span className="export-word">Export</span>
      </button>
      {open && (
        <form
          className="export-menu export-panel"
          aria-label="Export to a file"
          onSubmit={(e) => {
            e.preventDefault();
            setOpen(false);
            onExport(file, scope);
          }}
        >
          <label className="export-format">
            <span>Format</span>
            <select
              className="limit-select"
              value={file}
              onChange={(e) => setCopySettings({ file: e.target.value as FileFormat })}
            >
              <option value="xlsx">Excel (.xlsx)</option>
              {['csv', 'tsv', 'json', 'md', 'insert', 'multiInsert', 'update', 'delete'].map((id) => {
                const f = ROW_FORMATS.find((x) => x.id === id)!;
                return (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                );
              })}
            </select>
          </label>
          <div role="radiogroup" aria-label="Rows">
            {scopes.map((s) => (
              <label key={s.id} className={`export-scope${s.off ? ' off' : ''}`}>
                <input type="radio" name="scope" checked={scope === s.id} disabled={s.off} onChange={() => setWanted(s.id)} />
                <span>{s.label}</span>
                <span className="export-note">{s.note}</span>
              </label>
            ))}
          </div>
          <button type="submit" className="btn btn-execute">
            <DownloadIcon size={12} />
            <span>Save File</span>
          </button>
        </form>
      )}
    </div>
  );
}
