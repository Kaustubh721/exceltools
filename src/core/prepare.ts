// Base tables: what the file held, what was done to it, and what came out.
//
// The notebook and the SQL tool both work on these. The rows from the file are
// kept untouched and the cleaning steps are run on them from the start each
// time, so a step can be changed or taken out later, and the effect of each one
// can be stated. Cleaning inside code or SQL leaves no such record.
import { detectColumn, hintFromName } from './coltype';
import { isError } from './errors';
import { measure, type Tally } from './evidence';
import { applyTypes } from './source';
import { cleanSheet, dedupeByKeys, pickRows } from './transform';
import type { CellValue, ColType, SheetData } from './types';

export type RowTest = 'blank' | 'is' | 'contains';

/** Columns are held by position, so renaming one does not break a step. */
export type PrepStep =
  | { do: 'tidy' }
  | { do: 'blankRows' }
  | { do: 'rows'; keep: boolean; col: number; test: RowTest; value: string }
  | { do: 'fill'; col: number }
  | { do: 'replace'; col: number; from: string; to: string }
  | { do: 'capitals'; col: number }
  | { do: 'dedupe'; cols: number[] }; // none = every column

export interface StepLog {
  /** What was done, with its effect: "Removed 2 rows where …". */
  text: string;
  removed: number;
  changed: number;
}

export interface BaseTable {
  name: string;
  /** The file's own values, under the current column names. */
  raw: SheetData;
  /** The column names as they were read, to recognise the same file again. */
  from: string[];
  steps: PrepStep[];
  types: ColType[];
  /** The types the values call for, whatever was chosen. */
  found: ColType[];
  /** What code and SQL see. */
  sheet: SheetData;
  log: StepLog[];
  /** Worth a look before relying on the table. */
  notes: string[];
  /** Decisions that were made and are probably right. */
  info: string[];
}

const text = (v: CellValue | undefined): string => (v === null || v === undefined ? '' : String(v).trim());
const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString()} ${n === 1 ? one : many}`;
export const figure = (n: number): string => n.toLocaleString(undefined, { maximumFractionDigits: 2 });

/** The amounts in some rows, so that a removal can say what it took with it. */
function amountsIn(rows: CellValue[][], headers: string[]): string {
  if (!rows.length) return '';
  const found = measure(rows, headers).columns.filter(
    (c) => (c.figures + c.unread) * 2 > c.filled && !['identifier', 'label', 'date'].includes(hintFromName(c.label)),
  );
  const shown = found.slice(0, 3).map((c) => `${c.label} ${figure(c.sum + c.unreadSum)}`);
  return shown.length ? `, with ${shown.join(', ')}${found.length > 3 ? ` and ${found.length - 3} more` : ''}` : '';
}

/** Run the steps in order. The input is not changed. */
export function runSteps(raw: SheetData, steps: PrepStep[]): { sheet: SheetData; log: StepLog[] } {
  let sheet = raw;
  const log: StepLog[] = [];
  const name = (c: number): string => `"${raw.headers[c]}"`;

  const keepRows = (kept: number[], what: (n: string) => string): void => {
    const staying = new Set(kept);
    const gone = sheet.rows.filter((_, i) => !staying.has(i));
    log.push({ text: `${what(plural(gone.length, 'row'))}${amountsIn(gone, sheet.headers)}`, removed: gone.length, changed: 0 });
    if (gone.length) sheet = pickRows(sheet, kept);
  };
  const setCells = (col: number, fn: (v: CellValue) => CellValue, what: (n: string) => string): void => {
    let changed = 0;
    const rows = sheet.rows.map((r) => {
      const v = r[col] ?? null;
      const next = fn(v);
      if (next === v) return r;
      changed++;
      const copy = [...r];
      copy[col] = next;
      return copy;
    });
    sheet = { ...sheet, rows };
    log.push({ text: what(plural(changed, 'cell')), removed: 0, changed });
  };
  const all = (): number[] => sheet.rows.map((_, i) => i);

  for (const s of steps) {
    switch (s.do) {
      case 'tidy': {
        const out = cleanSheet(sheet, { trim: true, collapseSpaces: true, caseMode: 'none', numbersFromText: false, removeBlankRows: false, removeBlankCols: false });
        sheet = out.sheet;
        log.push({ text: `Took extra spaces out of ${plural(out.cellsChanged, 'cell')}`, removed: 0, changed: out.cellsChanged });
        break;
      }
      case 'blankRows':
        keepRows(all().filter((i) => sheet.rows[i].some((v) => text(v) !== '')), (n) => `Removed ${n} that ${n.startsWith('1 ') ? 'was' : 'were'} blank`);
        break;
      case 'rows': {
        const want = s.value.trim().toLowerCase();
        const hit = (v: string): boolean => (s.test === 'blank' ? v === '' : s.test === 'is' ? v.toLowerCase() === want : want !== '' && v.toLowerCase().includes(want));
        const rule = `${name(s.col)} ${s.test === 'blank' ? 'is blank' : `${s.test} "${s.value.trim()}"`}`;
        keepRows(
          all().filter((i) => hit(text(sheet.rows[i][s.col])) === s.keep),
          (n) => (s.keep ? `Kept only rows where ${rule}; removed ${n}` : `Removed ${n} where ${rule}`),
        );
        break;
      }
      case 'fill': {
        let last: CellValue = null;
        setCells(s.col, (v) => (text(v) === '' ? last : (last = v)), (n) => `Filled ${n} in ${name(s.col)} from the row above`);
        break;
      }
      case 'replace': {
        const from = s.from.trim().toLowerCase();
        const to = s.to.trim() === '' ? null : s.to.trim();
        setCells(s.col, (v) => (text(v).toLowerCase() === from ? to : v), (n) => `Replaced "${s.from.trim()}" with ${to === null ? 'a blank' : `"${to}"`} in ${n} of ${name(s.col)}`);
        break;
      }
      case 'capitals':
        setCells(s.col, (v) => (typeof v === 'string' ? v.toUpperCase() : v), (n) => `Changed ${n} of ${name(s.col)} to capitals`);
        break;
      case 'dedupe': {
        const kept = dedupeByKeys({ ...sheet, headers: sheet.headers, rows: sheet.rows.map((r, i) => [...r, i]) }, s.cols.length ? s.cols : sheet.headers.map((_, i) => i), 'first');
        keepRows(
          kept.sheet.rows.map((r) => r[r.length - 1] as number),
          (n) => `Removed ${n} repeating an earlier one ${s.cols.length ? `by ${s.cols.map(name).join(' + ')}` : 'in every column'}`,
        );
        break;
      }
    }
  }
  return { sheet, log };
}

export interface BaseOptions {
  steps?: PrepStep[];
  /** Chosen types. Left out, or 'auto' = decided from the cleaned values. */
  types?: ColType[];
  from?: string[];
  /** Keep real numbers as numbers even under a name like "Invoice No". */
  keepNumbers?: boolean;
  /** Say nothing about columns left as text: the user asked for that. */
  quiet?: boolean;
}

/** The types the values themselves call for, after the steps. */
export function detectTypes(sheet: SheetData, keepNumbers = false) {
  return sheet.headers.map((h, i) => {
    const values = sheet.rows.map((r) => r[i] ?? null);
    const found = detectColumn(h, values);
    const allNumbers = keepNumbers && found.type === 'text' && values.some((v) => typeof v === 'number') && values.every((v) => typeof v === 'number' || text(v) === '' || isError(v));
    return allNumbers ? { type: 'number' as ColType } : found;
  });
}

export function buildBase(name: string, raw: SheetData, opts: BaseOptions = {}): BaseTable {
  const steps = opts.steps ?? [];
  const { sheet: cleaned, log } = runSteps(raw, steps);
  const found = detectTypes(cleaned, opts.keepNumbers);
  const types = found.map((f, i): ColType => {
    const asked = opts.types?.[i] ?? 'auto';
    return asked === 'auto' ? f.type : asked;
  });
  const { sheet, losses } = applyTypes({ ...cleaned, name }, types);
  return {
    name,
    raw,
    from: opts.from ?? raw.headers,
    steps,
    types,
    found: found.map((f) => f.type),
    sheet,
    log,
    notes: [...losses, ...found.flatMap((f, i) => (!opts.quiet && types[i] === 'text' && f.doubt ? [f.doubt] : []))],
    info: found.flatMap((f, i) => (types[i] === f.type && f.note ? [f.note] : [])),
  };
}

// ---- For the checks panel ----------------------------------------------------

/** Rows in the file, less what each step removed, against the rows in use. */
export function tableTallies(tables: BaseTable[]): Tally[] {
  return tables.map((t) => ({
    title: `Table ${t.name}`,
    lines: [
      { label: 'In the file', rows: t.raw.rows.length },
      ...t.log.filter((l) => l.removed).map((l) => ({ label: `Cleaning step ${t.log.indexOf(l) + 1}`, rows: -l.removed })),
      { label: 'Used', rows: t.sheet.rows.length },
    ],
    ok: t.raw.rows.length - t.log.reduce((n, l) => n + l.removed, 0) === t.sheet.rows.length,
  }));
}

export const tableSteps = (tables: BaseTable[]): string[] =>
  tables.flatMap((t) => [
    ...t.log.map((l, i) => `Table ${t.name}, cleaning step ${i + 1}: ${l.text}`),
    ...[...t.notes, ...t.info].map((n) => `Table ${t.name}: ${n}`),
  ]);

// ---- Kept with a notebook -----------------------------------------------------

/** How a table was set up, without its data: enough to do the same again. */
export interface TableSetup {
  name: string;
  from: string[];
  names: string[];
  types: ColType[];
  steps: PrepStep[];
}

export const setupOf = (t: BaseTable): TableSetup => ({ name: t.name, from: t.from, names: t.raw.headers, types: t.types, steps: t.steps });

/** Setups from a file. It may have been written by hand, so check every part. */
export function readSetups(v: unknown): TableSetup[] {
  const strings = (x: unknown): x is string[] => Array.isArray(x) && x.every((s) => typeof s === 'string');
  if (!Array.isArray(v)) return [];
  return v.filter((t): t is TableSetup => {
    if (!t || typeof t !== 'object') return false;
    const n = strings(t.from) ? t.from.length : -1;
    return typeof t.name === 'string' && strings(t.names) && t.names.length === n && strings(t.types) && t.types.length === n && t.types.every((x: string) => TYPES.has(x)) && Array.isArray(t.steps) && t.steps.every((s: unknown) => validStep(s, n));
  });
}

const TYPES = new Set(['auto', 'text', 'number', 'date', 'dmy', 'mdy', 'boolean']);

function validStep(v: unknown, columns: number): v is PrepStep {
  if (!v || typeof v !== 'object') return false;
  const s = v as Record<string, unknown>;
  const col = (c: unknown): boolean => Number.isInteger(c) && (c as number) >= 0 && (c as number) < columns;
  switch (s.do) {
    case 'tidy':
    case 'blankRows':
      return true;
    case 'rows':
      return typeof s.keep === 'boolean' && col(s.col) && ['blank', 'is', 'contains'].includes(s.test as string) && typeof s.value === 'string';
    case 'fill':
    case 'capitals':
      return col(s.col);
    case 'replace':
      return col(s.col) && typeof s.from === 'string' && typeof s.to === 'string';
    case 'dedupe':
      return Array.isArray(s.cols) && s.cols.every(col);
    default:
      return false;
  }
}

