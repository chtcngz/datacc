import type { QueryColumn, ResultSet, ResultTableMeta, TableColumnMeta } from './types';

type Shape = Pick<ResultSet, 'columns' | 'table' | 'tables'>;

/** The tables the result's columns come from: one, several for a join, or none. */
export function sourceTables(result: Pick<ResultSet, 'table' | 'tables'>): ResultTableMeta[] {
  return result.table ? [result.table] : (result.tables ?? []);
}

/** The table a result column comes from. */
export function tableOf(result: Shape, col: QueryColumn): ResultTableMeta | undefined {
  return col.source ? sourceTables(result)[col.source.table] : undefined;
}

/** What the catalog says about the table column behind a result column. */
export function columnMetaOf(result: Shape, col: QueryColumn): TableColumnMeta | undefined {
  return tableOf(result, col)?.columns.find((c) => c.name === col.source?.column);
}

/** The result's columns under their names in one of its tables; the others have an empty name. */
export function columnsIn(columns: QueryColumn[], table: number): QueryColumn[] {
  return columns.map((c) => ({ ...c, name: c.source?.table === table ? c.source.column : '' }));
}

/**
 * Tells which cells of the existing rows can be edited. An outer join has rows without a row of one of
 * its tables: there the key is NULL, and there is nothing to update.
 */
export function editableCells(result: Pick<ResultSet, 'columns' | 'table' | 'tables' | 'rows'>) {
  const keys = sourceTables(result).map((table, i) => {
    const names = columnsIn(result.columns, i).map((c) => c.name);
    return table.editable ? table.primaryKey.map((key) => names.indexOf(key)) : null;
  });
  return (rowIndex: number, colIndex: number): boolean => {
    const col = result.columns[colIndex];
    const row = result.rows[rowIndex];
    const key = col?.editable && col.source ? keys[col.source.table] : null;
    return Boolean(row && key?.every((at) => at >= 0 && row[at] !== null && row[at] !== undefined));
  };
}

/**
 * Gives columns of the same name (`id` of two joined tables) names of their own, since the grid keeps
 * edits, filters and hidden columns by name. The name the server sent stays as the label.
 */
export function withUniqueNames<T extends Pick<ResultSet, 'columns'>>(result: T): T {
  const all = new Set(result.columns.map((c) => c.name));
  const used = new Set<string>();
  const columns = result.columns.map((c) => {
    if (!used.has(c.name)) {
      used.add(c.name);
      return c;
    }
    let n = 2;
    while (all.has(`${c.name}_${n}`) || used.has(`${c.name}_${n}`)) n++;
    const name = `${c.name}_${n}`;
    used.add(name);
    return { ...c, name, label: c.name };
  });
  return { ...result, columns };
}
