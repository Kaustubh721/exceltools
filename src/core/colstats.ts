// Summary figures for each column of a table: how full it is, how many different
// values it has, its range, and its total where a total means something.
import { isMeasure } from './coltype';
import { createSum } from './evidence';
import { inferColumnKind } from './schema';
import type { CellValue, ColumnKind, SheetData } from './types';

export interface ColumnStats {
  kind: ColumnKind;
  filled: number;
  blank: number;
  unique: number;
  /** The range of figures and dates, and of references that are only digits.
   *  First and last in the alphabet says nothing about names, so not those. */
  min: CellValue;
  max: CellValue;
  /** Whether the numbers are figures, not references or years. */
  measure: boolean;
  /** Only for amounts and quantities: a sum of invoice numbers is noise. */
  total: number | null;
  /** The value seen most often, when any is seen twice. Not for figures. */
  top: { value: CellValue; count: number } | null;
}

const DIGITS = /^\d+$/;
/** Order digits as numbers without turning them into numbers, which would drop
 *  leading zeros and anything past sixteen digits. */
function before(a: string, b: string): boolean {
  const x = a.replace(/^0+/, '');
  const y = b.replace(/^0+/, '');
  return x.length !== y.length ? x.length < y.length : x < y;
}

export function columnStats(sheet: SheetData, i: number): ColumnStats {
  const kind = inferColumnKind(sheet, i);
  const seen = new Map<CellValue, number>();
  const sum = createSum();
  let filled = 0;
  for (const r of sheet.rows) {
    const v = r[i];
    if (v === null || v === undefined || v === '') continue;
    filled++;
    seen.set(v, (seen.get(v) ?? 0) + 1);
    if (typeof v === 'number') sum.add(v);
  }

  const digits = kind === 'text' && seen.size > 0 && [...seen.keys()].every((v) => DIGITS.test(String(v)));
  const less = digits ? (a: CellValue, b: CellValue) => before(String(a), String(b)) : (a: CellValue, b: CellValue) => a! < b!;
  let min: CellValue = null;
  let max: CellValue = null;
  let top: ColumnStats['top'] = null;
  for (const [value, count] of seen) {
    if (kind === 'number' || kind === 'date' || digits) {
      if (min === null || less(value, min)) min = value;
      if (max === null || less(max, value)) max = value;
    }
    if (kind !== 'number' && count > 1 && count > (top?.count ?? 0)) top = { value, count };
  }
  const measure = kind === 'number' && isMeasure(sheet.headers[i], seen.keys());
  return { kind, filled, blank: sheet.rows.length - filled, unique: seen.size, min, max, measure, total: measure && filled > 0 ? sum.value() : null, top };
}

/** Same column name, read as another type elsewhere: a join on it finds nothing
 *  or fails, and neither says why. */
export function typeClash(name: string, kind: ColumnKind, others: { name: string; sheet: SheetData }[]): string | null {
  const key = name.trim().toLowerCase();
  for (const t of others) {
    const i = t.sheet.headers.findIndex((h) => h.trim().toLowerCase() === key);
    const theirs = i === -1 ? kind : inferColumnKind(t.sheet, i);
    if (theirs !== kind) return `This is ${kind === "text" ? "text" : `a ${kind}`} here and ${theirs === "text" ? "text" : `a ${theirs}`} in ${t.name}, so matching the two tables on it will not work.`;
  }
  return null;
}

/** One line for several columns whose dates were read the same way. */
export function gatherDates(info: string[]): string[] {
  const read = /^"(.+)" is read ((?:day|month) first, as Excel does in your region): (.+)$/;
  const groups = new Map<string, { names: string[]; example: string }>();
  const rest: string[] = [];
  for (const line of info) {
    const m = read.exec(line);
    if (!m) rest.push(line);
    else if (groups.has(m[2])) groups.get(m[2])!.names.push(m[1]);
    else groups.set(m[2], { names: [m[1]], example: m[3] });
  }
  const list = (n: string[]): string => (n.length > 3 ? `${n.length} date columns are` : n.length > 1 ? `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]} are` : `${n[0]} is`);
  return [...[...groups].map(([how, g]) => `${list(g.names)} read ${how}: ${g.example}`), ...rest];
}
