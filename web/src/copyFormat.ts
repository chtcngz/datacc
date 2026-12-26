import { useSyncExternalStore } from 'react';
import { isRowFormat, type FileFormat, type RowFormat } from './rowExport.ts';

/** How the data grids copy and export: one choice for all of them, kept with the open tabs. */
export interface CopySettings {
  /** What Ctrl+C makes of the selected cells. */
  format: RowFormat;
  /** Copied CSV and TSV begin with the names of the columns. */
  header: boolean;
  /** What the last file was. */
  file: FileFormat;
}

let settings: CopySettings = { format: 'tsv', header: false, file: 'csv' };
const listeners = new Set<() => void>();

export function setCopySettings(patch: Partial<CopySettings>): void {
  settings = { ...settings, ...patch };
  listeners.forEach((tell) => tell());
}

export function useCopySettings(): CopySettings {
  return useSyncExternalStore(
    (tell) => {
      listeners.add(tell);
      return () => listeners.delete(tell);
    },
    () => settings,
  );
}

/** Reads what was kept; what it does not know is left out. */
export function readCopySettings(raw: unknown): Partial<CopySettings> {
  if (typeof raw !== 'object' || raw === null) return {};
  const { format, header, file } = raw as Partial<CopySettings>;
  return {
    ...(isRowFormat(format) ? { format } : {}),
    ...(typeof header === 'boolean' ? { header } : {}),
    ...(file === 'xlsx' || isRowFormat(file) ? { file } : {}),
  };
}
