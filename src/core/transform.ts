// Pure data transforms shared by the Merge, Split, and Compare tools. No
// SheetJS here — these operate on already-parsed SheetData, so they stay fast,
// testable, and free of the heavy parser bundle.
import { isError } from './errors';
import { numberFromText, looksNumericButUnparsed } from './numtext';
import type { SheetData, CellValue } from './types';

export interface NamedSheet {
  source: string; // file or sheet label, used for provenance
  /** The file alone, where the label also names the sheet. */
  file?: string;
  sheet: SheetData;
}

/** Some of a sheet's rows, by index, still knowing where each came from. */
export function pickRows(sheet: SheetData, kept: number[], name = sheet.name): SheetData {
  const { origin: o, stack } = sheet;
  return {
    ...sheet,
    name,
    rows: kept.map((i) => sheet.rows[i]),
    totalRows: kept.length,
    ...(sheet.fileRows && { fileRows: kept.map((i) => sheet.fileRows![i]) }),
    ...(o && { origin: { ...o, rowNums: kept.map((i) => o.rowNums[i]), ...(o.edits && { edits: kept.map((i) => o.edits![i]) }) } }),
    ...(stack && { stack: { ...stack, picks: stack.picks ? kept.map((i) => stack.picks![i]) : kept } }),
  };
}

/** Header names made distinct for display and lookup: Amount, Amount (2). */
export function columnLabels(headers: string[]): string[] {
  const seen = new Map<string, number>();
  return headers.map((h) => {
    const n = (seen.get(h) ?? 0) + 1;
    seen.set(h, n);
    return n > 1 ? `${h} (${n})` : h;
  });
}

// ---- Merge -----------------------------------------------------------------

/**
 * Stack multiple sheets into one, aligning columns by header NAME (not
 * position). Columns absent from a given sheet are filled with null, and repeated
 * names are kept apart (see stackColumns). Optionally prepends columns
 * recording where each row came from.
 */
export function mergeStack(inputs: NamedSheet[], addSource: SourceColumns): SheetData {
  const { headers: headerOrder, colIndex } = stackColumns(inputs);
  const headers = [...sourceHeaders(addSource, headerOrder), ...headerOrder];
  const rows: CellValue[][] = [];

  inputs.forEach((input, i) => {
    const { sheet } = input;
    const lead = sourceValues(addSource, input);
    sheet.rows.forEach((r, n) => {
      const out: CellValue[] = [...lead];
      if (addSource === 'rows') out.push(sheet.fileRows?.[n] ?? null);
      for (const ci of colIndex[i]) out.push(ci === -1 ? null : r[ci] ?? null);
      rows.push(out);
    });
  });

  return { name: 'Merged', headers, rows, totalRows: rows.length, stack: { inputs, addSource } };
}

/** One "Source" column, or with 'rows' three: the file, the sheet and the row in it. */
export type SourceColumns = boolean | 'rows';

/** Their names, clear of any the files use themselves, as a merged file does. */
export function sourceHeaders(add: SourceColumns, taken: string[]): string[] {
  if (add !== 'rows') return add ? ['Source'] : [];
  return ['Source', 'Source Sheet', 'Source Row'].map((name) => {
    let free = name;
    for (let n = 2; taken.includes(free); n++) free = `${name} (${n})`;
    return free;
  });
}

/** What they say of every row of one input. The row number comes after these. */
export const sourceValues = (add: SourceColumns, { source, file, sheet }: NamedSheet): string[] =>
  add === 'rows' ? [file ?? source, sheet.name] : add ? [source] : [];

/**
 * The union of the inputs' headers, and where each input keeps each of them
 * (-1 = it has no such column).
 *
 * A name that repeats within a sheet is matched by occurrence: the first
 * "Amount" lines up with the first "Amount" elsewhere, the second with the
 * second. Matching on the name alone would drop every repeat without a word.
 */
export function stackColumns(inputs: NamedSheet[]): { headers: string[]; colIndex: number[][] } {
  const headers: string[] = [];
  const slots = new Map<string, number[]>(); // name → output column of each occurrence
  const placed = inputs.map(({ sheet }) => {
    const seen = new Map<string, number>();
    const at = new Map<number, number>(); // output column → this sheet's column
    sheet.headers.forEach((h, c) => {
      const nth = seen.get(h) ?? 0;
      seen.set(h, nth + 1);
      let cols = slots.get(h);
      if (!cols) slots.set(h, (cols = []));
      if (nth === cols.length) cols.push(headers.push(h) - 1);
      at.set(cols[nth], c);
    });
    return at;
  });
  return { headers, colIndex: placed.map((at) => headers.map((_, i) => at.get(i) ?? -1)) };
}

// ---- Split -----------------------------------------------------------------

export interface SplitPart {
  key: string; // group label, used in the output file name
  sheet: SheetData;
}

// Catch-all keys. Every row lands in some group — a value the rule cannot key
// is visible in the output under one of these, never quietly dropped.
export const BLANK_KEY = '(blank)';
export const UNMATCHED_KEY = '(unmatched)';
export const OTHER_KEY = '(other)';

/** How a group key is derived from a cell's text. */
export type KeyRule =
  | { kind: 'whole' }
  | { kind: 'separator'; sep: string; piece: number } // piece is 1-based
  | { kind: 'prefix'; length: number }
  | { kind: 'pattern'; source: string }; // first capture group, else whole match

/** Excel rejects these characters in a sheet name and caps it at 31 chars. */
function toSheetName(key: string): string {
  return key.replace(/[\\/:?*[\]]/g, '_').slice(0, 31) || 'Sheet';
}

function cellText(v: CellValue): string {
  return v === null || v === undefined || v === '' ? '' : String(v);
}

/** Bucket rows by a caller-supplied key, preserving first-seen group order. */
function groupRows(sheet: SheetData, keyOf: (row: CellValue[]) => string): SplitPart[] {
  const groups = new Map<string, number[]>();
  sheet.rows.forEach((r, i) => {
    const key = keyOf(r);
    let bucket = groups.get(key);
    if (!bucket) groups.set(key, (bucket = []));
    bucket.push(i);
  });
  return [...groups.entries()].map(([key, kept]) => ({
    key,
    sheet: pickRows(sheet, kept, toSheetName(key)),
  }));
}

/** Split a sheet into groups, one per distinct value in `colIndex`. */
export function splitByColumn(sheet: SheetData, colIndex: number): SplitPart[] {
  return groupRows(sheet, (r) => cellText(r[colIndex]) || BLANK_KEY);
}

/**
 * Compile a rule into a key function. A bad pattern throws here — once, at
 * build time — rather than on every row. Returns null when the rule cannot key
 * the value, which the callers turn into the (unmatched) bucket.
 */
export function keyDeriver(rule: KeyRule): (value: string) => string | null {
  switch (rule.kind) {
    case 'whole':
      return (v) => v;
    case 'separator': {
      const piece = Math.max(1, Math.floor(rule.piece));
      return (v) => {
        if (!rule.sep) return v;
        const parts = v.split(rule.sep);
        return parts.length >= piece ? parts[piece - 1].trim() : null;
      };
    }
    case 'prefix': {
      const n = Math.max(1, Math.floor(rule.length));
      return (v) => v.slice(0, n).trim() || null;
    }
    case 'pattern': {
      const re = new RegExp(rule.source);
      return (v) => {
        const m = re.exec(v);
        return m ? m[1] ?? m[0] : null;
      };
    }
  }
}

/** Split on a key derived from part of a column's value, not the whole cell. */
export function splitByDerived(sheet: SheetData, colIndex: number, rule: KeyRule): SplitPart[] {
  const derive = keyDeriver(rule);
  return groupRows(sheet, (r) => {
    const text = cellText(r[colIndex]);
    if (!text) return BLANK_KEY;
    return derive(text) || UNMATCHED_KEY;
  });
}

/**
 * Split on a caller-supplied value → file-name assignment, so many distinct
 * values can collapse into a few files. Values with no assignment either keep
 * their own file or collect under (other).
 */
export function splitByGroups(
  sheet: SheetData,
  colIndex: number,
  assign: Map<string, string>,
  unassigned: 'own' | 'other',
): SplitPart[] {
  return groupRows(sheet, (r) => {
    const text = cellText(r[colIndex]) || BLANK_KEY;
    return assign.get(text) ?? (unassigned === 'own' ? text : OTHER_KEY);
  });
}

/** One part per sheet — the inverse of Merge's "separate sheets" mode. */
export function splitBySheet(sheets: SheetData[]): SplitPart[] {
  return sheets.map((s) => ({ key: s.name, sheet: s }));
}

/** A split, by column name rather than position, so it can be kept and reused. */
export type SplitRule =
  | { kind: 'column'; column: string }
  | { kind: 'rows'; size: number }
  | { kind: 'derived'; column: string; key: KeyRule }
  | { kind: 'group'; column: string; assign: [value: string, file: string][]; rest: 'own' | 'other' };

/** Where the named columns are, or an error naming the ones that are not there. */
export function resolveColumns(sheet: SheetData, names: string[]): number[] {
  const labels = columnLabels(sheet.headers);
  const missing = names.filter((n) => !labels.includes(n));
  if (missing.length) throw new Error(`These files have no column called ${missing.map((m) => `"${m}"`).join(', ')}.`);
  return names.map((n) => labels.indexOf(n));
}

export function applySplit(sheet: SheetData, rule: SplitRule): SplitPart[] {
  if (rule.kind === 'rows') return splitByRows(sheet, rule.size);
  const [col] = resolveColumns(sheet, [rule.column]);
  if (rule.kind === 'column') return splitByColumn(sheet, col);
  if (rule.kind === 'derived') return splitByDerived(sheet, col, rule.key);
  return splitByGroups(sheet, col, new Map(rule.assign), rule.rest);
}

export function describeSplit(rule: SplitRule): string {
  if (rule.kind === 'rows') return `Split every ${rule.size.toLocaleString()} rows`;
  return `Split by ${rule.kind === 'derived' ? 'part of ' : ''}${rule.column}${rule.kind === 'group' ? ', custom grouping' : ''}`;
}

/** Distinct values of a column with their row counts, commonest first. */
export function distinctValues(sheet: SheetData, colIndex: number): { value: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const r of sheet.rows) {
    const v = cellText(r[colIndex]) || BLANK_KEY;
    counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

/** Split a sheet into fixed-size chunks of `size` data rows each. */
export function splitByRows(sheet: SheetData, size: number): SplitPart[] {
  const parts: SplitPart[] = [];
  const n = Math.max(1, Math.floor(size));
  for (let start = 0; start < sheet.rows.length; start += n) {
    const count = Math.min(n, sheet.rows.length - start);
    const range = `${start + 1}-${start + count}`;
    parts.push({ key: `rows_${range}`, sheet: pickRows(sheet, Array.from({ length: count }, (_, i) => start + i), range) });
  }
  return parts;
}

// ---- Compare ---------------------------------------------------------------

export type DiffStatus = 'Only in A' | 'Only in B' | 'Changed' | 'Same';

export interface DiffOptions {
  /** Figures this close count as equal. Float noise is always ignored. */
  tolerance?: number;
  /** Match keys despite capitals and stray spaces. */
  looseKeys?: boolean;
  /** The same, for the text being compared. */
  looseText?: boolean;
}

export interface DiffResult {
  summary: {
    onlyA: number;
    onlyB: number;
    changed: number;
    same: number;
    /** Rows beyond the first for their key. */
    dupKeysA: number;
    dupKeysB: number;
    /** Rows whose key is entirely blank. */
    blankKeysA: number;
    blankKeysB: number;
    /** Unmatched rows of A that would match if capitals and spaces were ignored. */
    nearKeys: number;
  };
  /** A grid: leading "Status" + "Changed fields" columns, then the union of columns. */
  sheet: SheetData;
}

const looseText = (s: string): string => s.trim().replace(/\s+/g, ' ').toLowerCase();

/** A cell as a figure, if it is one. "007" is not: it is a code. */
export function figure(v: CellValue): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  return typeof v === 'string' && /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(v.trim()) ? Number(v) : null;
}

export function sameValue(x: CellValue, y: CellValue, opts: DiffOptions): boolean {
  const a = String(x ?? '');
  const b = String(y ?? '');
  if (a === b) return true;
  const n = figure(x);
  const m = figure(y);
  // 0.1 + 0.2 is not 0.3 to a computer. The allowance scales with the figure and
  // is far below a paisa at any amount a spreadsheet can hold exactly.
  if (n !== null && m !== null) return Math.abs(n - m) <= (opts.tolerance ?? 0) + Math.max(Math.abs(n), Math.abs(m)) * 1e-14;
  return Boolean(opts.looseText) && looseText(a) === looseText(b);
}

/** Beyond this many combinations a key's rows are paired in order, not by fit. */
const MAX_FIT = 40_000;

/**
 * Pair up the rows that share a key, closest first.
 * An invoice with several lines is the normal case, and comparing only one line
 * of it would call the others fine without looking.
 */
function pairRows(as: number[], bs: number[], differences: (a: number, b: number) => number): [number, number][] {
  if (as.length * bs.length > MAX_FIT) return as.slice(0, bs.length).map((a, i) => [a, bs[i]]);
  const fits: { a: number; b: number; d: number; shift: number }[] = [];
  as.forEach((a, i) => bs.forEach((b, j) => fits.push({ a, b, d: differences(a, b), shift: Math.abs(i - j) })));
  fits.sort((x, y) => x.d - y.d || x.shift - y.shift);
  const usedA = new Set<number>();
  const usedB = new Set<number>();
  return fits.flatMap(({ a, b }): [number, number][] => {
    if (usedA.has(a) || usedB.has(b)) return [];
    usedA.add(a);
    usedB.add(b);
    return [[a, b]];
  });
}

/**
 * Compare two sheets, matching rows on one or more key columns. Every row of
 * both sheets lands in exactly one line of the result: only in A, only in B,
 * changed, or the same.
 */
export function diffSheets(
  a: SheetData,
  b: SheetData,
  keyA: number | number[],
  keyB: number | number[],
  opts: DiffOptions = {},
): DiffResult {
  const keysA = [keyA].flat();
  const keysB = [keyB].flat();
  const keyText = (v: CellValue): string => (opts.looseKeys ? looseText(String(v ?? '')) : String(v ?? ''));

  const indexRows = (sheet: SheetData, cols: number[]) => {
    const map = new Map<string, number[]>();
    let blanks = 0;
    sheet.rows.forEach((r, i) => {
      const parts = cols.map((c) => keyText(r[c]));
      if (parts.every((p) => p.trim() === '')) blanks++;
      const k = parts.join(KEY_SEP);
      const hit = map.get(k);
      if (hit) hit.push(i);
      else map.set(k, [i]);
    });
    return { map, blanks, dups: sheet.rows.length - map.size };
  };
  const A = indexRows(a, keysA);
  const B = indexRows(b, keysB);

  // Paired key columns are one column whatever each file calls them, so they are
  // lined up by hand; everything else is matched by header name, repeats included
  // (see stackColumns). A's columns come first in the union, in A's order, which
  // is why each key slots back in at A's own position.
  const others = (sheet: SheetData, keys: number[]): number[] => sheet.headers.map((_, i) => i).filter((i) => !keys.includes(i));
  const [restA, restB] = [others(a, keysA), others(b, keysB)];
  const named = (sheet: SheetData, cols: number[]): NamedSheet => ({ source: '', sheet: { ...sheet, headers: cols.map((c) => sheet.headers[c]) } });
  const { headers, colIndex } = stackColumns([named(a, restA), named(b, restB)]);
  const cols = headers.map((h, i) => ({ h, a: restA[colIndex[0][i]] ?? -1, b: restB[colIndex[1][i]] ?? -1, key: false }));
  keysA
    .map((c, i) => ({ h: a.headers[c], a: c, b: keysB[i], key: true }))
    .sort((x, y) => x.a - y.a)
    .forEach((k) => cols.splice(k.a, 0, k));
  const labels = columnLabels(cols.map((c) => c.h));

  const cell = (r: CellValue[], c: number): CellValue => (c === -1 ? null : r[c] ?? null);
  const changes = (ra: CellValue[], rb: CellValue[]): number[] =>
    cols.flatMap((c, i) => (c.key || sameValue(cell(ra, c.a), cell(rb, c.b), opts) ? [] : [i]));

  // Pair up, key by key, then report in A's order so the result reads like A.
  const partner = new Map<number, number>();
  for (const [k, as] of A.map) {
    const bs = B.map.get(k);
    if (!bs) continue;
    if (as.length === 1 && bs.length === 1) {
      partner.set(as[0], bs[0]);
      continue;
    }
    // Lines that agree in full go first: cheap, and most of a big group.
    const waiting = new Map<string, number[]>();
    const text = (r: CellValue[], side: 'a' | 'b'): string => cols.map((c) => String(cell(r, c[side]) ?? '')).join(KEY_SEP);
    for (const j of [...bs].reverse()) {
      const t = text(b.rows[j], 'b');
      const list = waiting.get(t);
      if (list) list.push(j);
      else waiting.set(t, [j]);
    }
    const restA = as.filter((i) => {
      const j = waiting.get(text(a.rows[i], 'a'))?.pop();
      if (j !== undefined) partner.set(i, j);
      return j === undefined;
    });
    const restB = [...waiting.values()].flat().sort((x, y) => x - y);
    for (const [i, j] of pairRows(restA, restB, (x, y) => changes(a.rows[x], b.rows[y]).length)) partner.set(i, j);
  }

  const rows: CellValue[][] = [];
  const summary = { onlyA: 0, onlyB: 0, changed: 0, same: 0, dupKeysA: A.dups, dupKeysB: B.dups, blankKeysA: A.blanks, blankKeysB: B.blanks, nearKeys: 0 };
  a.rows.forEach((ra, i) => {
    const j = partner.get(i);
    if (j === undefined) {
      summary.onlyA++;
      rows.push(['Only in A', '', ...cols.map((c) => cell(ra, c.a))]);
      return;
    }
    const rb = b.rows[j];
    const diff = changes(ra, rb);
    const what = diff.map((n) => `${labels[n]}: ${fmt(cell(ra, cols[n].a))}→${fmt(cell(rb, cols[n].b))}`).join('; ');
    summary[diff.length ? 'changed' : 'same']++;
    // A changed cell shows B's value; the change list has both.
    rows.push([diff.length ? 'Changed' : 'Same', what, ...cols.map((c, n) => (diff.includes(n) ? cell(rb, c.b) : cell(rb, c.b) ?? cell(ra, c.a)))]);
  });
  const matchedB = new Set(partner.values());
  if (!opts.looseKeys && summary.onlyA) {
    const loose = (r: CellValue[], keys: number[]): string => keys.map((c) => looseText(String(r[c] ?? ''))).join(KEY_SEP);
    const left = new Set(b.rows.filter((_, j) => !matchedB.has(j)).map((r) => loose(r, keysB)));
    summary.nearKeys = a.rows.filter((r, i) => !partner.has(i) && left.has(loose(r, keysA))).length;
  }
  b.rows.forEach((rb, j) => {
    if (matchedB.has(j)) return;
    summary.onlyB++;
    rows.push(['Only in B', '', ...cols.map((c) => cell(rb, c.b))]);
  });

  return { summary, sheet: { name: 'Diff', headers: ['Status', 'Changed fields', ...cols.map((c) => c.h)], rows, totalRows: rows.length } };
}

function fmt(v: CellValue): string {
  if (v === null || v === undefined || v === '') return '∅';
  return String(v);
}

// ---- Dedupe ----------------------------------------------------------------

export interface DedupeResult {
  sheet: SheetData;
  kept: number;
  removed: number;
  removedRows: CellValue[][];
  duplicateGroups: number; // distinct keys that had more than one row
}

/**
 * Remove duplicate rows. Identity is defined by the values in `keyIndices`
 * (empty = use every column, i.e. exact whole-row match). `keep` chooses which
 * row of each duplicate group survives; original row order is preserved.
 */
/** Field separator for composite keys — cannot occur in cell text. */
const KEY_SEP = '\u0001';

export function dedupeByKeys(
  sheet: SheetData,
  keyIndices: number[],
  keep: 'first' | 'last',
): DedupeResult {
  const cols = keyIndices.length ? keyIndices : sheet.headers.map((_, i) => i);
  // Joined on a separator no spreadsheet cell can contain, written as an escape
  // rather than a raw control byte so it survives review and editing. Joining on
  // '' would make the key ambiguous across column boundaries: ("INV-1", "2ACME")
  // and ("INV-12", "ACME") would both flatten to the same signature.
  const sig = (r: CellValue[]) => cols.map((c) => normKey(r[c])).join(KEY_SEP);

  const counts = new Map<string, number>();
  for (const r of sheet.rows) {
    const k = sig(r);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const duplicateGroups = [...counts.values()].filter((n) => n > 1).length;

  let kept: number[];
  const all = sheet.rows.map((_, i) => i);
  if (keep === 'first') {
    const seen = new Set<string>();
    kept = all.filter((i) => {
      const k = sig(sheet.rows[i]);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  } else {
    // keep === 'last': the surviving row of each group is its final occurrence.
    const lastIndex = new Map<string, number>();
    sheet.rows.forEach((r, i) => lastIndex.set(sig(r), i));
    const keepIdx = new Set(lastIndex.values());
    kept = all.filter((i) => keepIdx.has(i));
  }

  const staying = new Set(kept);
  const dropped = sheet.rows.filter((_, i) => !staying.has(i));
  return {
    sheet: pickRows(sheet, kept),
    kept: kept.length,
    removed: sheet.rows.length - kept.length,
    removedRows: dropped,
    duplicateGroups,
  };
}

function normKey(v: CellValue): string {
  // Case- and whitespace-insensitive so " Apple" and "apple" collide, matching
  // what users mean by "the same value".
  return String(v ?? '').trim().toLowerCase();
}

// ---- Clean -----------------------------------------------------------------

export type CaseMode = 'none' | 'lower' | 'upper' | 'title';

export interface CleanOptions {
  trim: boolean; // strip leading/trailing whitespace
  collapseSpaces: boolean; // collapse internal whitespace runs to one space
  caseMode: CaseMode; // normalise text case
  numbersFromText: boolean; // "1,000" / "42" text → real numbers
  removeBlankRows: boolean; // drop rows where every cell is empty
  removeBlankCols: boolean; // drop columns with an empty header and no data
}

export interface CleanResult {
  sheet: SheetData;
  cellsChanged: number;
  rowsRemoved: number;
  colsRemoved: number;
  numbersConverted: number;
  /** Cells that look like numbers but were left as text, with a few examples.
   *  Silence here would mean a total that is quietly short. */
  numbersUnconverted: number;
  unconvertedSamples: string[];
}

const UNCONVERTED_SAMPLES = 5;

/** Apply the selected cleaning operations, returning the new sheet + a tally. */
export function cleanSheet(sheet: SheetData, opts: CleanOptions): CleanResult {
  let cellsChanged = 0;
  let numbersConverted = 0;
  let numbersUnconverted = 0;
  const unconvertedSamples: string[] = [];

  const transformCell = (v: CellValue): CellValue => {
    if (typeof v !== 'string' || isError(v)) return v;
    let s = v;
    if (opts.trim) s = s.trim();
    if (opts.collapseSpaces) s = s.replace(/\s+/g, ' ');
    if (opts.caseMode !== 'none') s = applyCase(s, opts.caseMode);
    if (opts.numbersFromText) {
      const parsed = numberFromText(s);
      if (parsed) {
        numbersConverted++;
        cellsChanged++;
        return parsed.value;
      }
      // Not parseable, but shaped like a figure — report rather than swallow.
      if (looksNumericButUnparsed(s)) {
        numbersUnconverted++;
        if (unconvertedSamples.length < UNCONVERTED_SAMPLES && !unconvertedSamples.includes(s)) {
          unconvertedSamples.push(s);
        }
      }
    }
    if (s !== v) cellsChanged++;
    return s;
  };

  let headers = [...sheet.headers];
  let rows = sheet.rows.map((r) => r.map(transformCell));

  let kept = rows.map((_, i) => i);
  let rowsRemoved = 0;
  if (opts.removeBlankRows) {
    const before = rows.length;
    kept = kept.filter((i) => rows[i].some((c) => c !== null && c !== undefined && String(c).trim() !== ''));
    rows = kept.map((i) => rows[i]);
    rowsRemoved = before - rows.length;
  }

  let origin = sheet.origin;
  if (origin) {
    const { firstCol, rowNums, cols, edits: earlier } = origin;
    const edits = rows.map((r, n) => {
      const before = sheet.rows[kept[n]];
      // On top of what an earlier round of cleaning changed in this row.
      const was = earlier?.[kept[n]];
      let changed = was && new Map(was);
      r.forEach((v, c) => {
        if (v !== before[c]) (changed ??= new Map()).set(cols ? cols[c] : c + firstCol, v);
      });
      return changed;
    });
    origin = { ...origin, rowNums: kept.map((i) => rowNums[i]), edits };
  }

  let colsRemoved = 0;
  if (opts.removeBlankCols) {
    const keepCol: number[] = [];
    headers.forEach((h, i) => {
      const headerEmpty = String(h ?? '').trim() === '' || /^[A-Z]+$/.test(h); // generated col name counts as "no header"
      const dataEmpty = rows.every((r) => r[i] === null || r[i] === undefined || String(r[i]).trim() === '');
      if (!(headerEmpty && dataEmpty)) keepCol.push(i);
    });
    colsRemoved = headers.length - keepCol.length;
    if (colsRemoved > 0) {
      headers = keepCol.map((i) => headers[i]);
      rows = rows.map((r) => keepCol.map((i) => r[i] ?? null));
      if (origin) origin = { ...origin, cols: keepCol.map((i) => origin!.cols?.[i] ?? i + origin!.firstCol) };
    }
  }

  return {
    // A stack's cells live in several files, so edits on top of one cannot be
    // traced back; clean the inputs first (as recipes do) to keep formatting.
    sheet: { ...sheet, headers, rows, totalRows: rows.length, stack: undefined, ...(origin && { origin }), ...(sheet.fileRows && { fileRows: kept.map((i) => sheet.fileRows![i]) }) },
    cellsChanged,
    rowsRemoved,
    colsRemoved,
    numbersConverted,
    numbersUnconverted,
    unconvertedSamples,
  };
}

function applyCase(s: string, mode: CaseMode): string {
  switch (mode) {
    case 'lower':
      return s.toLowerCase();
    case 'upper':
      return s.toUpperCase();
    case 'title':
      return s.toLowerCase().replace(/\b\p{L}/gu, (c) => c.toUpperCase());
    default:
      return s;
  }
}
