// The checks behind every result: did each row and each rupee that went in come
// out again?
//
// The output side is measured by opening the finished file and reading it back,
// not from the rows the tool believes it wrote. A control that reads its own
// intentions proves nothing.
import { errorFinding } from './errors';
import { columnLabels } from './transform';
import { hintFromName } from './coltype';
import { numberFromText } from './numtext';
import type { Finding } from './sanity';
import { joinTrails, type Stage, type TrailFile } from './trail';
import type { SheetData, CellValue } from './types';

/** Where one sheet's data sits in an output file, and what its columns are. */
export interface SheetLayout {
  headerRow: number; // 1-based
  firstCol: number; // 0-based
  headers: string[];
}

export interface OutputFile {
  name: string;
  blob: Blob;
  sheets: SheetLayout[];
}

export interface ColumnTotal {
  label: string;
  sum: number;
  /** Sum of sizes, the scale against which rounding is judged. */
  size: number;
  figures: number;
  /** Of those, how many are stored as text. Excel's SUM skips them. */
  asText: number;
  filled: number;
  /** Figures written in a way no program adds up, like "1,00,000" as text: how
   *  many, and what they would come to. Not part of `sum`. */
  unread: number;
  unreadSum: number;
}

export interface Measure {
  rows: number;
  columns: ColumnTotal[];
}

const FIGURE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i;

function figureOf(v: CellValue): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  return typeof v === 'string' && FIGURE.test(v.trim()) ? Number(v) : null;
}

const isBlank = (v: CellValue | undefined): boolean => v === null || v === undefined || v === '';

/** Neumaier's summation: thousands of paise add up without drifting. */
export function createSum(): { add: (n: number) => void; value: () => number } {
  let sum = 0;
  let lost = 0;
  return {
    add(n) {
      const t = sum + n;
      lost += Math.abs(sum) >= Math.abs(n) ? sum - t + n : n - t + sum;
      sum = t;
    },
    value: () => sum + lost,
  };
}

/** Count the filled rows and total every column. */
export function measure(rows: CellValue[][], headers: string[]): Measure {
  const columns = columnLabels(headers).map((label, c): ColumnTotal => {
    const sum = createSum();
    const out = { label, sum: 0, size: 0, figures: 0, asText: 0, filled: 0, unread: 0, unreadSum: 0 };
    for (const r of rows) {
      const v = r[c];
      if (isBlank(v)) continue;
      out.filled++;
      const n = figureOf(v);
      if (n === null) {
        const hidden = typeof v === 'string' && /\d/.test(v) ? numberFromText(v) : null;
        if (hidden) {
          out.unread++;
          out.unreadSum += hidden.value;
          out.size += Math.abs(hidden.value);
        }
        continue;
      }
      out.figures++;
      if (typeof v === 'string') out.asText++;
      out.size += Math.abs(n);
      sum.add(n);
    }
    out.sum = sum.value();
    return out;
  });
  return { rows: rows.filter((r) => r.some((v) => !isBlank(v))).length, columns };
}

/** Several sheets measured as one, matching columns by name. */
export function combine(parts: Measure[]): Measure {
  const by = new Map<string, ColumnTotal>();
  for (const { columns } of parts) {
    for (const c of columns) {
      const t = by.get(c.label);
      if (!t) by.set(c.label, { ...c });
      else for (const k of ['sum', 'size', 'figures', 'asText', 'filled', 'unread', 'unreadSum'] as const) t[k] += c[k];
    }
  }
  return { rows: parts.reduce((n, p) => n + p.rows, 0), columns: [...by.values()] };
}

// ---- Drawing the conclusion --------------------------------------------------

/** Rows a tool took out on purpose. */
export interface Removal {
  label: string; // "Removed as duplicates"
  count: number;
  rows?: { headers: string[]; rows: CellValue[][] };
}

export interface Tally {
  title: string;
  lines: { label: string; rows: number }[];
  ok: boolean;
}

/** What a tool did, stated in terms that can be checked. */
export interface Run {
  inputs: SheetData[];
  results: SheetData[];
  removed?: Removal[];
  /** Figures stored as text were turned into numbers, so totals rightly grow. */
  readText?: boolean;
  /** For tools whose output is a report on the rows, not the rows themselves. */
  tallies?: Tally[];
  /** With `tallies`: compare column totals as well. Off for a report whose
   *  columns are not those of its inputs. */
  totals?: boolean;
  /** The files behind the inputs, where the inputs are not themselves files. */
  sources?: SheetData[];
  /** What the sanity checks said about each result handed over. */
  findings?: { label: string; items: Finding[] }[];
  /** Columns of the result that the tool made itself, such as Source Row. */
  added?: string[];
  steps: string[];
}

export interface TotalLine {
  label: string;
  input: number;
  /** Added by turning text into numbers. */
  fromText: number;
  removed: number;
  output: number;
  difference: number;
  asText: number;
  /** Cells in the output that look like figures but are in no total. */
  unread: number;
  state: 'ok' | 'explained' | 'bad';
}

export interface Evidence {
  ok: boolean;
  sources: TrailFile[];
  /** What was done to the inputs before this tool had them. */
  earlier: Stage[];
  tallies: Tally[];
  totals: TotalLine[];
  /** Every column compared, including the ones not worth listing. */
  columnsChecked: number;
  findings: { label: string; items: Finding[] }[];
  steps: string[];
}

/** Do two totals agree, allowing only for the rounding of adding in another order? */
const agree = (a: number, b: number, size: number): boolean => Math.abs(a - b) <= size * 1e-12;

/** @param written what reopening the output files found, or null if they were not. */
export function buildEvidence(run: Run, written: Measure | null): Evidence {
  const removed = run.removed ?? [];
  const total = (sheets: { headers: string[]; rows: CellValue[][] }[]): Measure => combine(sheets.map((s) => measure(s.rows, s.headers)));
  const before = total(run.inputs);
  const taken = total(removed.flatMap((r) => (r.rows ? [r.rows] : [])));
  const after = total(run.results);

  const rowsIn = run.inputs.reduce((n, s) => n + s.rows.length, 0);
  const rowsOut = run.results.reduce((n, s) => n + s.rows.length, 0);
  const out = removed.filter((r) => r.count);
  const blank = rowsOut - after.rows;
  const rows: Tally = {
    title: 'Rows',
    lines: [
      { label: 'Read', rows: rowsIn },
      ...out.map((r) => ({ label: r.label, rows: -r.count })),
      { label: 'Written', rows: rowsOut },
      ...(written && blank ? [{ label: 'Of these, blank', rows: blank }] : []),
      ...(written ? [{ label: 'Found on reopening the output', rows: written.rows }] : []),
    ],
    ok: rowsIn - out.reduce((n, r) => n + r.count, 0) === rowsOut && (!written || written.rows === after.rows),
  };
  // A report holds its own rows, so only its reopened count can be checked here.
  const reopened: Tally = {
    title: 'Report',
    lines: [{ label: 'Rows written', rows: rowsOut }, ...(written ? [{ label: 'Found on reopening the output', rows: written.rows }] : [])],
    ok: !written || written.rows === after.rows,
  };

  const lines: TotalLine[] = [];
  let columnsChecked = 0;
  const find = (m: Measure, label: string) => m.columns.find((c) => c.label === label);
  const labels = [...new Set([...before.columns, ...after.columns].map((c) => c.label))].filter((l) => !run.added?.includes(l));
  for (const label of run.tallies && !run.totals ? [] : labels) {
    const [i, r, o] = [find(before, label), find(taken, label), find(after, label)];
    if (!i?.figures && !i?.unread && !o?.figures) continue;
    columnsChecked++;
    const size = Math.max(i?.size ?? 0, o?.size ?? 0);
    const fromText = run.readText ? (i?.unreadSum ?? 0) - (o?.unreadSum ?? 0) - (r?.unreadSum ?? 0) : 0;
    const expected = (i?.sum ?? 0) + fromText - (r?.sum ?? 0);
    const result = o?.sum ?? 0;
    const final = written ? find(written, label)?.sum ?? 0 : result;
    const moved = !agree(expected, result, size);
    const state = !agree(result, final, size) || (moved && !run.readText) ? 'bad' : moved ? 'explained' : 'ok';
    const seen = o ?? i!;
    // An invoice number can be added up, but the total means nothing.
    const isAmount = !['identifier', 'label', 'date'].includes(hintFromName(label)) && (seen.figures + seen.unread) * 2 >= seen.filled;
    if (isAmount || state === 'bad') {
      lines.push({ label, input: i?.sum ?? 0, fromText, removed: r?.sum ?? 0, output: final, difference: final - expected, asText: o?.asText ?? 0, unread: o?.unread ?? 0, state });
    }
  }

  const tallies = run.tallies ? [...run.tallies, reopened] : [rows];
  const { files, stages } = joinTrails(run.sources ?? run.inputs);
  const errors = errorFinding(run.sources ?? run.inputs);
  return {
    ok: tallies.every((t) => t.ok) && lines.every((l) => l.state !== 'bad') && stages.every((s) => s.agrees !== false),
    sources: files,
    earlier: stages,
    tallies,
    totals: lines,
    columnsChecked,
    findings: [...(errors ? [{ label: 'Error cells', items: [errors] }] : []), ...(run.findings ?? [])].filter((f) => f.items.length),
    steps: run.steps,
  };
}
