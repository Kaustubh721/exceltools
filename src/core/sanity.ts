// Sanity checks on a result: do its figures still tie to the tables it came from?
//
// The checks on a download prove that the file holds what the screen showed. They
// say nothing about whether the screen was right. The two mistakes that matter
// here give no error at all: a join that repeats rows, so the total grows, and a
// filter or an unmatched join that drops them, so it shrinks.
import { hintFromName } from './coltype';
import { measure, type Measure } from './evidence';
import { numberFromText } from './numtext';
import { figure } from './prepare';
import type { CellValue, SheetData } from './types';

export interface Finding {
  /** ok: agrees. look: probably wrong until explained. info: worth knowing. */
  state: 'ok' | 'look' | 'info';
  text: string;
}

/** A check the user added: this column should come to that figure. */
export interface Control {
  column: string;
  against: { table: string; column: string } | { figure: number };
  /** Which of a step's results it belongs to; the first if not said. */
  out?: number;
}

/** Checks from a file or from storage, less any that are damaged. */
export function readControls(v: unknown): Control[] {
  if (!Array.isArray(v)) return [];
  return v.filter((k): k is Control => {
    const a = k?.against;
    return typeof k?.column === 'string' && (Number.isFinite(a?.figure) || (typeof a?.table === 'string' && typeof a?.column === 'string')) && (k.out === undefined || Number.isInteger(k.out));
  });
}

export interface Base {
  name: string;
  sheet: SheetData;
}

type Result = Pick<SheetData, 'headers' | 'rows'>;

const blank = (v: CellValue | undefined): boolean => v === null || v === undefined || v === '';
const rowsOf = (n: number): string => `${n.toLocaleString()} row${n === 1 ? '' : 's'}`;

const measured = new WeakMap<SheetData, Measure>();
const totalsOf = (s: SheetData): Measure => {
  let m = measured.get(s);
  if (!m) measured.set(s, (m = measure(s.rows, s.headers)));
  return m;
};

const SUMMARY = /\b(?:avg|average|mean|median|min|max|minimum|maximum|std|stddev|rate|percent|pct|share|ratio|rank|margin|cumulative|cumsum|running)\b|%/i;
const words = (name: string): string[] => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9%]+/).filter(Boolean);
/** "sum(Amount)", "Total Amount", "amount_sum" → "amount". */
const plainName = (name: string): string => words(name).filter((w) => !['sum', 'total', 'of', 'grand'].includes(w)).join(' ');

/** Columns of a table whose total means something. */
export const isAmount = (name: string): boolean => !['identifier', 'label', 'date'].includes(hintFromName(name));

/** The last row, when it is a total of the ones above it. */
function totalRow(r: Result): string | null {
  if (r.rows.length < 3) return null;
  const last = r.rows[r.rows.length - 1];
  const label = last.find((v): v is string => typeof v === 'string' && /^(?:(?:grand |sub ?)?total|all)$/i.test(v.trim()));
  return label ?? null;
}

type Fit = 'exact' | 'rounded' | null;
function fit(a: number, b: number, size: number, rows: number): Fit {
  const d = Math.abs(a - b);
  if (d <= size * 1e-9) return 'exact';
  return d <= 0.005 * rows && d <= size * 1e-4 ? 'rounded' : null;
}

/**
 * @param bases the tables this result was made from
 * @param limit the row limit in the query, if it had one
 */
export function checkResult(result: Result, bases: Base[], controls: Control[] = [], limit?: number): Finding[] {
  const out: Finding[] = [];
  if (!result.headers.length) return out;
  const cut = limit !== undefined && result.rows.length === limit;
  if (cut) out.push({ state: 'look', text: `The query stops at ${rowsOf(limit)} (LIMIT ${limit}), so this may be only part of the answer. Take the LIMIT out for a final result.` });

  const label = totalRow(result);
  const rows = label ? result.rows.slice(0, -1) : result.rows;
  if (label) out.push({ state: 'info', text: `The last row is a total ("${label}"). It is left out of these checks. Adding up the whole column would count it twice.` });

  const m = measure(rows, result.headers);
  const sumOf = (c: number): number => m.columns[c].sum;

  for (const k of controls) {
    const c = result.headers.indexOf(k.column);
    if (c < 0) {
      out.push({ state: 'look', text: `Your check could not run: the result has no column "${k.column}" now.` });
      continue;
    }
    let target: number;
    let what: string;
    if ('figure' in k.against) {
      target = k.against.figure;
      what = `the figure you gave, ${figure(target)}`;
    } else {
      const { table, column } = k.against;
      const b = bases.find((x) => x.name === table);
      const i = b ? b.sheet.headers.indexOf(column) : -1;
      if (!b || i < 0) {
        out.push({ state: 'look', text: `Your check could not run: there is no "${column}" in ${table} now.` });
        continue;
      }
      target = totalsOf(b.sheet).columns[i].sum;
      what = `${table} "${column}", ${figure(target)}`;
    }
    const agrees = fit(sumOf(c), target, Math.max(m.columns[c].size, Math.abs(target)), rows.length);
    out.push(
      agrees
        ? { state: 'ok', text: `Your check: "${k.column}" comes to ${figure(sumOf(c))} and agrees with ${what}${agrees === 'rounded' ? ', apart from rounding' : ''}.` }
        : { state: 'look', text: `Your check: "${k.column}" comes to ${figure(sumOf(c))}, not ${what}. The difference is ${figure(sumOf(c) - target)}.` },
    );
  }

  const amounts = bases.flatMap((b) =>
    totalsOf(b.sheet).columns.flatMap((t, i) => (b.sheet.types?.[i] === 'number' && isAmount(b.sheet.headers[i]) ? [{ base: b, name: b.sheet.headers[i], total: t }] : [])),
  );
  result.headers.forEach((h, c) => {
    const r = m.columns[c];
    if (!r.figures || r.asText || SUMMARY.test(words(h).join(' ')) || !isAmount(plainName(h) || h)) return;
    const near = (a: (typeof amounts)[number]): Fit => fit(r.sum, a.total.sum, Math.max(r.size, a.total.size), rows.length);
    const named = amounts.filter((a) => plainName(a.name) === plainName(h));
    const hit = named.find(near) ?? (r.sum !== 0 && !named.length ? amounts.find((a) => near(a) === 'exact') : undefined);
    if (hit) {
      out.push({ state: 'ok', text: `"${h}" comes to ${figure(r.sum)} and agrees with ${hit.base.name} "${hit.name}"${near(hit) === 'rounded' ? ', apart from rounding' : ''}.` });
    } else if (named.length && !cut) {
      const a = named.reduce((x, y) => (Math.abs(y.total.sum - r.sum) < Math.abs(x.total.sum - r.sum) ? y : x));
      const d = r.sum - a.total.sum;
      const more = Math.abs(r.sum) > Math.abs(a.total.sum);
      out.push({
        state: more ? 'look' : 'info',
        text:
          `"${h}" comes to ${figure(r.sum)}. ${a.base.name} has ${figure(a.total.sum)}, a difference of ${figure(d)}. ` +
          (more ? 'A total that grows usually means a join repeated some rows.' : 'That is right if you left rows out on purpose. If not, a filter or a join has dropped some.'),
      });
    }
  });

  const largest = bases.reduce<Base | null>((a, b) => (!a || b.sheet.rows.length > a.sheet.rows.length ? b : a), null);
  if (largest && rows.length > largest.sheet.rows.length) {
    out.push({ state: 'look', text: `The result has ${rowsOf(rows.length)}, more than any table it uses (${largest.name} has ${largest.sheet.rows.length.toLocaleString()}). Unless you stacked tables, a join has matched some rows more than once.` });
  }

  const blanksIn = (r: Result, c: number): number => r.rows.reduce((n, row) => n + (blank(row[c]) ? 1 : 0), 0);
  result.headers.forEach((h, c) => {
    const n = blanksIn({ headers: result.headers, rows }, c);
    if (!n || n === rows.length) {
      if (n && rows.length > 1) out.push({ state: 'look', text: `"${h}" is blank in every row.` });
      return;
    }
    const before = bases.flatMap((b) => {
      const i = b.sheet.headers.indexOf(h);
      return i < 0 ? [] : [blanksIn(b.sheet, i)];
    });
    if (before.length && n > Math.max(...before)) {
      out.push({ state: 'look', text: `"${h}" is blank in ${rowsOf(n)} here, but in ${Math.max(...before).toLocaleString()} of the table. After a join, this means no match was found.` });
    }
  });

  result.headers.forEach((h, c) => {
    if (!isAmount(h)) return;
    const seen = rows.map((r) => r[c]).filter((v) => !blank(v));
    const odd = seen.filter((v) => typeof v === 'string' && /^-?inf$/i.test(v)).length;
    if (odd) out.push({ state: 'look', text: `"${h}" has ${odd.toLocaleString()} value${odd === 1 ? '' : 's'} that came from dividing by zero ("inf").` });
    const figures = seen.filter((v) => typeof v === 'string' && !/^0\d/.test(v) && numberFromText(v)).length;
    if (figures && figures * 2 > seen.length) out.push({ state: 'look', text: `"${h}" holds figures stored as text. Excel's SUM will skip them.` });
  });

  if (rows.length <= 200_000 && result.headers.length > 1) {
    const seen = new Set<string>();
    let repeats = 0;
    for (const r of rows) {
      const k = JSON.stringify(r);
      if (seen.has(k)) repeats++;
      else seen.add(k);
    }
    if (repeats) out.push({ state: 'info', text: `${rowsOf(repeats)} ${repeats === 1 ? 'repeats' : 'repeat'} another row exactly.` });
  }
  return out;
}

/** Tables a query names. Text in quotes and comments does not count. */
export function tablesInSql(sql: string, names: string[]): string[] {
  const code = sql.replace(/--.*$/gm, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/'(?:[^']|'')*'/g, ' ').toLowerCase();
  return names.filter((n) => new RegExp(`(?<![a-z0-9_])${n.toLowerCase().replace(/[^a-z0-9_]/g, '\\$&')}(?![a-z0-9_])`).test(code));
}

/** The LIMIT on the whole query, not one inside it. */
export function limitOf(sql: string): number | undefined {
  const m = /\blimit\s+(\d+)(?:\s+offset\s+\d+)?\s*;?\s*$/i.exec(sql.replace(/--.*$/gm, '').trim());
  return m ? Number(m[1]) : undefined;
}
