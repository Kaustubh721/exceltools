// What the notebook knows about the tables you registered: column kinds, and
// the plain-text schema an AI assistant needs to write code against them.
// Lifted out of the tool UI so both are testable and reusable.
import { isError } from './errors';
import type { SheetData, ColumnKind, CellValue } from './types';

const SAMPLE_ROWS = 200;

/** A column's kind: as decided when the table was loaded, else from a sample. */
export function inferColumnKind(sheet: SheetData, index: number): ColumnKind {
  const decided = sheet.types?.[index];
  if (decided) return decided;
  const vals = sheet.rows.slice(0, SAMPLE_ROWS).map((r) => r[index]).filter((v) => v !== null && v !== undefined && v !== '' && !isError(v));
  if (!vals.length) return 'text';
  if (vals.every((v) => typeof v === 'number')) return 'number';
  if (vals.every((v) => typeof v === 'boolean')) return 'boolean';
  return 'text';
}

export interface ColumnProfile {
  kind: ColumnKind;
  /** Blank cells across the whole column — the number that decides whether a
   *  total can be trusted, so it is counted in full rather than sampled. */
  blanks: number;
  /** Distinct non-blank values, or `null` once the count stops being useful as
   *  a summary (a reference column with a distinct value per row). */
  distinct: number | null;
  rows: number;
}

/** Blanks, distinct values and kind for one column — what an auditor checks
 *  before trusting a column: is anything missing, and is it a category or a
 *  reference. Distinct counting stops at a cap so a 500k-row ledger is cheap. */
export function profileColumn(sheet: SheetData, index: number): ColumnProfile {
  const DISTINCT_CAP = 50;
  const seen = new Set<string>();
  let blanks = 0;
  let capped = false;
  for (const row of sheet.rows) {
    const v = row[index];
    if (v === null || v === undefined || v === '') {
      blanks++;
      continue;
    }
    if (!capped) {
      // Typed key: a column holding both 1 and "1" has two distinct values, and
      // the difference between them is what makes a SUM come out short.
      seen.add(`${typeof v}:${String(v)}`);
      if (seen.size > DISTINCT_CAP) capped = true;
    }
  }
  return {
    kind: inferColumnKind(sheet, index),
    blanks,
    distinct: capped ? null : seen.size,
    rows: sheet.rows.length,
  };
}

/** One line of column metadata for the data panel, e.g. "text · 3 distinct" or
 *  "number · 4 blank". Says nothing when there is nothing worth saying. */
export function describeColumn(p: ColumnProfile): string {
  const parts = [p.kind as string];
  if (p.blanks > 0) parts.push(`${p.blanks.toLocaleString()} blank`);
  else if (p.distinct !== null && p.distinct > 0 && p.distinct < p.rows) parts.push(`${p.distinct} unique`);
  return parts.join(' · ');
}

export interface SchemaTable {
  name: string;
  sheet: SheetData;
}

/** A column's kind in the terms of the code that will be written against it. */
function kindForAI(sheet: SheetData, i: number, pandas: boolean): string {
  const kind = inferColumnKind(sheet, i);
  if (kind !== 'date') return kind;
  return pandas ? 'date (already datetime64, do not parse it again)' : 'date (text, as YYYY-MM-DD)';
}

/** How a single cell is written into the sample block. Long free text is cut:
 *  an assistant needs the shape of a value, not a paragraph of it. */
function sampleCell(v: CellValue): string {
  if (v === null || v === undefined || v === '') return '';
  const s = String(v);
  return s.length > 60 ? `${s.slice(0, 57)}…` : s;
}

/**
 * The first few rows of a table, pipe-separated with the header row on top.
 * Types alone do not say that "Status" holds Filed/Late, that dates arrive as
 * "31-03-2025", or that amounts carry a currency prefix — the rows do.
 *
 * These are real cell values from the user's file, so this is only ever
 * produced on an explicit request, never folded into the default copy.
 */
export function sampleRowsText(sheet: SheetData, limit: number): string[] {
  const rows = sheet.rows.slice(0, limit);
  if (!rows.length) return [];
  const lines = [`  First ${rows.length} row${rows.length === 1 ? '' : 's'}:`, `    ${sheet.headers.join(' | ')}`];
  for (const r of rows) lines.push(`    ${sheet.headers.map((_, i) => sampleCell(r[i])).join(' | ')}`);
  return lines;
}

/**
 * The preamble users copy into an AI assistant. It states the exact variable
 * names, the columns and their kinds, and the notebook's display rules — so the
 * code that comes back runs here without editing.
 *
 * `sampleRows` adds the first N rows of each table. Off by default: the schema
 * is a description of the file, the rows are the file.
 */
export function schemaTextForAI(
  tables: SchemaTable[],
  engine: { pandas: boolean; charts: boolean },
  sampleRows = 0,
): string {
  const lines = [
    engine.pandas
      ? 'I am working in an offline Python notebook in my browser (Pyodide) with pandas' +
        (engine.charts ? ' and matplotlib' : '') +
        '. Each table below is already loaded as a pandas DataFrame named df_<table> — do not read any files, and do not install anything. The last expression in a cell is displayed as a table, display(x) shows more than one' +
        (engine.charts ? ', and matplotlib figures are shown automatically' : '') +
        '. Please write notebook Python for my request using exactly these names.'
      : 'I am working in an offline Python notebook in my browser. There is no pandas — each table below is a list of dicts at tables["<name>"]. Please write plain Python (standard library only) for my request; the last expression in a cell is displayed.',
    engine.pandas ? 'Blank cells are already missing values (NaN, or NaT in dates).' : 'Blank cells are None.',
    '',
  ];
  if (sampleRows > 0) {
    lines.push(
      'Sample rows are shown under each table so you can see how the values are actually written. They are a preview only — write code against the whole table, not these rows.',
      '',
    );
  }
  for (const t of tables) {
    lines.push(`Table "${t.name}"${engine.pandas ? ` (DataFrame df_${t.name})` : ''} — ${t.sheet.totalRows.toLocaleString()} rows:`);
    t.sheet.headers.forEach((h, i) => lines.push(`  - "${h}" ${kindForAI(t.sheet, i, engine.pandas)}`));
    if (sampleRows > 0) lines.push(...sampleRowsText(t.sheet, sampleRows));
    lines.push('');
  }
  lines.push('My request: ');
  return lines.join('\n');
}
