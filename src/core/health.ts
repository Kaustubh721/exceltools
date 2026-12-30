// The health check: what an auditor would look for in a table before relying on
// it. Repeated entries, gaps in a number series, rows that are not data, and
// values out of line with the rest of their column.
//
// Each check says which rows, and why each one is there. A check that found
// nothing says so, and one that could not be made says why: silence would read
// as a pass. The limits are set to stay quiet. A list of 900 rows is not read.
import { hintFromName, isMeasure } from './coltype';
import { showDate } from './dates';
import { createSum } from './evidence';
import { figure, type PrepStep } from './prepare';
import { inferColumnKind } from './schema';
import { pickRows } from './transform';
import type { CellValue, ColumnKind, SheetData } from './types';

export interface Outcome {
  id: string;
  title: string;
  /** look = something found; clear = nothing; skipped = could not be checked. */
  state: 'look' | 'clear' | 'skipped';
  /** What was found, or why there was nothing to check. */
  text: string;
  /** "4 rows", "23 numbers". */
  count: string;
  /** The rows with the reason for each, or a list such as the missing numbers. */
  detail: SheetData | null;
  /** Cleaning steps that would settle it, where there is only one sensible way. */
  steps: PrepStep[];
}

interface Hit {
  row: number;
  why: string;
}

const RARE = 0.05; // a value this uncommon in its column is worth a look
const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const list = (a: string[], most = 3): string => (a.length > most ? `${a.slice(0, most).join(', ')} and ${a.length - most} more` : a.length > 1 ? `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}` : a[0] ?? '');
const blank = (v: CellValue | undefined): boolean => v === null || v === undefined || v === '' || (typeof v === 'string' && v.trim() === '');
const same = (v: CellValue | undefined): string => String(v ?? '').trim().toLowerCase();
const words = (name: string): string[] => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/).filter(Boolean);
const has = (name: string, set: Set<string>): boolean => words(name).some((w) => set.has(w));
const setOf = (s: string): Set<string> => new Set(s.split(' '));

const FREE_TEXT = setOf('narration description desc particulars remark remarks note notes comment comments text');
const PARTY = setOf('vendor supplier customer party client');
const DOCUMENT = setOf('no nos num number voucher vch invoice inv bill challan receipt cheque check document doc ref reference grn serial sr sl');
/** Numbers that are given out by someone else, or that name a thing. */
const NOT_A_SERIES = setOf('code account acct acc gl phone mobile contact tel fax pin zip hsn sac gstin pan tan cin aadhaar vendor supplier party customer client');
const LATER = setOf('due expiry expiration expire valid validity maturity delivery end planned expected next renewal target until to');

/** A name with its spelling habits taken out: "M/s. Acme Pvt. Ltd" and "ACME
 *  PRIVATE LIMITED" are one party. Digits stay apart, so 1-23 is not 12-3. */
function spelling(v: CellValue): string {
  return String(v)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/^\s*m\/s\b/, '')
    .replace(/\bprivate\b/g, 'pvt')
    .replace(/\blimited\b/g, 'ltd')
    .replace(/&/g, ' and ')
    .replace(/(\p{N})[^\p{L}\p{N}]+(?=\p{N})/gu, '$1~')
    .replace(/[^\p{L}\p{N}\p{M}~]+/gu, '');
}
/** "INV-001", "inv 001" and "INV001" are one reference. Blank for "N/A" and "0". */
const reference = (v: CellValue): string => {
  const s = spelling(v);
  return /^(?:0*|na|nil|none|null|notapplicable|notavailable)$/.test(s) ? '' : s;
};

const showDay = (iso: string): string => showDate(iso.slice(0, 10)) ?? iso;

export interface HealthOptions {
  /** ISO day, for dates in the future. */
  today?: string;
  /** Column names as the file has them, if they were changed. */
  from?: string[];
}

/** Rows that are not data: totals, balances carried over, and the headings again. */
export interface ExtraRows {
  hits: Hit[];
  rows: Set<number>;
  /** "2 rows hold totals or balances, so adding up …" */
  text: string;
  /** Cleaning steps that would take them out. */
  steps: PrepStep[];
  /** Filled cells in each row, which the other checks go by. */
  filled: number[];
}

const extras = new WeakMap<SheetData, ExtraRows>();

/** Find them. Kept for the sheet, as the screens ask again each time they are drawn. */
export function extraRows(sheet: SheetData, from?: string[]): ExtraRows {
  let out = from ? undefined : extras.get(sheet);
  if (!out) out = findExtra(sheet, from);
  if (!from) extras.set(sheet, out);
  return out;
}

function findExtra({ headers, rows, ...sheet }: SheetData, from?: string[]): ExtraRows {
  const columns = headers.map((_, i) => i);
  const kinds = columns.map((i) => inferColumnKind({ headers, rows, ...sheet }, i));
  const filled = rows.map((r) => r.reduce<number>((n, v) => n + (blank(v) ? 0 : 1), 0));
  const usual = [...filled].sort((x, y) => x - y)[rows.length >> 1] ?? 0;
  const extra = new Set<number>();
  const hits: Hit[] = [];
  const steps: PrepStep[] = [];
  const exact = /^(?:(?:grand|sub|net|page|group)?[\s-]*totals?(?:\s+(?:amount|value))?|(?:opening|closing) balance|balance [bc]\/[fd]|(?:brought|carried) forward)\s*:?$/i;
  let totals = 0;
  for (const c of columns) {
    if (kinds[c] !== 'text') continue;
    const mine: number[] = [];
    let mention = 0;
    rows.forEach((r, i) => {
      const v = r[c];
      if (typeof v !== 'string' || v.length > 80 || !/total|balance|forward/i.test(v)) return;
      if (/total/i.test(v)) mention++;
      // A total row leaves most columns empty. An item called "Total station" does not.
      const plain = exact.test(v.trim()) && (headers.length <= 3 || filled[i] < headers.length);
      if ((plain || (/\btotals?\b/i.test(v) && filled[i] <= usual * 0.6)) && !extra.has(i)) mine.push(i);
    });
    for (const i of mine) {
      extra.add(i);
      hits.push({ row: i, why: `${headers[c]} is "${String(rows[i][c]).trim()}"` });
    }
    totals += mine.length;
    if (!mine.length) continue;
    const values = new Set(mine.map((i) => same(rows[i][c])));
    if (mention === mine.length) steps.push({ do: 'rows', keep: false, col: c, test: 'contains', value: 'total' });
    else for (const value of values) steps.push({ do: 'rows', keep: false, col: c, test: 'is', value });
  }
  // SAP and others put the total at the foot with nothing to say so: figures
  // alone, equal to what stands above them.
  const figures = columns.filter((c) => kinds[c] === 'number' && isMeasure(headers[c], rows.map((r) => r[c])));
  const above = figures.map(() => ({ all: createSum(), part: createSum() }));
  const bare: number[] = [];
  let since = 0; // rows of data since the last total
  let data = 0;
  rows.forEach((r, i) => {
    if (extra.has(i) || !filled[i]) return;
    const bareRow = filled[i] <= usual / 2 && columns.every((c) => blank(r[c]) || typeof r[c] === 'number');
    const adds = !bareRow ? [] : figures.filter((c, k) => {
      const v = r[c];
      const near = (n: number): boolean => typeof v === 'number' && v !== 0 && Math.abs(v - n) < 0.005 + Math.abs(n) * 1e-12;
      return (since > 1 && near(above[k].part.value())) || (data > 1 && near(above[k].all.value()));
    });
    if (adds.length) {
      bare.push(i);
      extra.add(i);
      hits.push({ row: i, why: `${headers[adds[0]]} is the total of the rows above` });
      for (const a of above) a.part = createSum();
      since = 0;
      return;
    }
    since++;
    data++;
    figures.forEach((c, k) => {
      if (typeof r[c] !== 'number') return;
      above[k].all.add(r[c]);
      above[k].part.add(r[c]);
    });
  });
  if (bare.length) {
    totals += bare.length;
    const only = new Set(bare);
    const col = columns.find((c) => rows.every((r, i) => (!filled[i] || (extra.has(i) && !only.has(i)) ? true : blank(r[c]) === only.has(i))));
    if (col !== undefined) steps.push({ do: 'rows', keep: false, col, test: 'blank', value: '' });
  }
  const names = headers.map((h, i) => new Set([same(h), same(from?.[i] ?? h)]));
  let headings = 0;
  rows.forEach((r, i) => {
    let match = 0;
    for (const c of columns) if (typeof r[c] === 'string' && names[c].has(same(r[c]))) match++;
    if (match < 2 || match * 2 < filled[i]) return;
    extra.add(i);
    headings++;
    hits.push({ row: i, why: 'The column headings again' });
    const col = columns.find((c) => names[c].has(same(r[c])))!;
    const value = String(r[col]).trim();
    if (!steps.some((s) => s.do === 'rows' && s.col === col && s.value === value)) steps.push({ do: 'rows', keep: false, col, test: 'is', value });
  });
  const said = [...(totals ? [`${plural(totals, 'row')} ${totals === 1 ? 'holds a total or a balance' : 'hold totals or balances'}, so adding up the column would count ${totals === 1 ? 'it' : 'them'} too`] : []), ...(headings ? [`${plural(headings, 'row')} ${headings === 1 ? 'repeats' : 'repeat'} the column headings`] : [])];
  return { hits, rows: extra, text: hits.length ? `${said.join('. ')}.` : '', steps, filled };
}

/** The sheet without them, and what was taken out. */
export function withoutExtra(sheet: SheetData): SheetData {
  const { rows } = extraRows(sheet);
  if (!rows.size) return sheet;
  let out = kept.get(sheet);
  if (!out) kept.set(sheet, (out = pickRows(sheet, sheet.rows.flatMap((_, i) => (rows.has(i) ? [] : [i])))));
  return out;
}
const kept = new WeakMap<SheetData, SheetData>();

/** Run the checks one at a time, so the page can draw between them. */
export function* healthChecks(sheet: SheetData, opts: HealthOptions = {}): Generator<Outcome> {
  const { headers, rows } = sheet;
  const kinds: ColumnKind[] = headers.map((_, i) => inferColumnKind(sheet, i));
  const hints = headers.map(hintFromName);
  const columns = headers.map((_, i) => i);
  /** Where a row is, for the reader. Without the file's numbers, its place here. */
  const at = (i: number): string => (sheet.fileRows?.[i] ?? i + 1).toLocaleString('en-US', { useGrouping: false });

  const outcome = (id: string, title: string, o: Partial<Outcome>): Outcome => ({ id, title, state: 'clear', text: '', count: '', detail: null, steps: [], ...o });

  /** The rows found, as a table: where each is, why it is here, then all of it. */
  const found = (hits: Hit[]): Pick<Outcome, 'state' | 'count' | 'detail'> => {
    const why = new Map<number, string[]>();
    for (const h of hits) why.set(h.row, [...(why.get(h.row) ?? []), h.why]);
    const picked = pickRows(sheet, [...why.keys()]);
    return {
      state: 'look',
      count: plural(why.size, 'row'),
      detail: {
        name: sheet.name,
        headers: [sheet.fileRows ? 'Row in File' : 'Row', 'Reason', ...headers],
        types: ['number', 'text', ...kinds],
        rows: [...why].map(([row, reasons], k) => [Number(at(row)), reasons.join('; '), ...picked.rows[k]]),
        totalRows: why.size,
      },
    };
  };

  if (!rows.length) return;

  // First, because the other checks leave them out.
  const { hits: extraHits, rows: extra, text: extraText, steps: extraSteps, filled } = extraRows(sheet, opts.from);
  yield outcome('extra', 'Total and heading rows', extraHits.length ? { ...found(extraHits), text: extraText, steps: extraSteps } : {});

  const live = rows.map((_, i) => i).filter((i) => !extra.has(i) && filled[i] > 0);

  // ---- The same row twice --------------------------------------------------------
  const groupsOf = (key: (i: number) => string): number[][] => {
    const groups = new Map<string, number[]>();
    for (const i of live) {
      const k = key(i);
      if (k === '') continue;
      const g = groups.get(k);
      if (g) g.push(i);
      else groups.set(k, [i]);
    }
    return [...groups.values()];
  };
  const others = (g: number[], i: number): string => {
    const rest = g.filter((x) => x !== i).map(at);
    return `row${rest.length > 1 ? 's' : ''} ${list(rest)}`;
  };
  const twin = new Map<number, number>(); // row → its group, for rows alike in full
  {
    // An entry made twice has two document numbers, so a column where nothing
    // repeats says nothing about it. Amounts are always compared.
    const own = columns.filter((c) => hints[c] === 'identifier' && live.length > 1 && live.every((i) => !blank(rows[i][c])) && new Set(live.map((i) => same(rows[i][c]))).size === live.length);
    const by = columns.filter((c) => !own.includes(c));
    const varied = by.filter((c) => live.some((i) => same(rows[i][c]) !== same(rows[live[0]][c])));
    if (own.length && varied.length < 3) {
      yield outcome('repeats', 'Repeated rows', { state: 'skipped', text: `${list(own.map((c) => headers[c]))} differs on every row, and too little else is left to compare` });
    } else {
      const groups = groupsOf((i) => by.map((c) => same(rows[i][c])).join('\u001f')).filter((g) => g.length > 1);
      const later = groups.reduce((n, g) => n + g.length - 1, 0);
      // Rows this alike throughout are how the table is, not entries made twice.
      const normal = own.length > 0 && later > live.length * 0.1;
      if (!normal) groups.forEach((g, k) => g.forEach((i) => twin.set(i, k)));
      const apart = own.length ? `every column except ${list(own.map((c) => headers[c]))}` : 'every column';
      yield outcome(
        'repeats',
        'Repeated rows',
        normal
          ? { state: 'skipped', text: `rows alike in ${apart} are common here (${later.toLocaleString()}), so they do not point to anything` }
          : later
            ? {
                ...found(groups.flatMap((g) => g.map((i) => ({ row: i, why: `Same as ${others(g, i)}` })))),
                text: `${plural(later, 'row is', 'rows are')} the same as an earlier row in ${apart}.`,
                steps: own.length ? [] : [{ do: 'dedupe', cols: [] }],
              }
            : {},
      );
    }
  }

  // ---- A reference used twice ----------------------------------------------------
  {
    const hits: Hit[] = [];
    const said: string[] = [];
    let looked = 0;
    const party = columns.find((c) => has(headers[c], PARTY) && hints[c] === 'identifier' && words(headers[c]).includes('code')) ?? columns.find((c) => has(headers[c], PARTY) && hints[c] === 'label');
    /** Groups worth showing, or null if repeats are normal in this column. */
    const repeats = (key: (i: number) => string): number[][] | null => {
      const groups = groupsOf(key);
      const used = groups.reduce((n, g) => n + g.length, 0);
      const twice = groups.filter((g) => g.length > 1);
      const inTwice = twice.reduce((n, g) => n + g.length, 0);
      if (used < 4 || inTwice > Math.max(2, used * 0.1)) return null;
      // Rows alike in full are already listed above.
      return twice.filter((g) => !g.every((i) => twin.has(i) && twin.get(i) === twin.get(g[0])));
    };
    for (const c of columns) {
      if (hints[c] !== 'identifier') continue;
      const ref = (i: number): string => reference(rows[i][c]);
      let groups = repeats(ref);
      let along = '';
      if (!groups && party !== undefined && party !== c && has(headers[c], DOCUMENT)) {
        // Two vendors may both have a bill 101. One vendor should not have two.
        groups = repeats((i) => (ref(i) && !blank(rows[i][party]) ? `${ref(i)}\u001f${spelling(rows[i][party])}` : ''));
        along = ` for the same ${headers[party]}`;
      }
      if (!groups) continue;
      looked++;
      if (!groups.length) continue;
      said.push(`${headers[c]} is different on nearly every row${along}, but ${plural(groups.length, 'value is', 'values are')} used more than once`);
      for (const g of groups) for (const i of g) hits.push({ row: i, why: `Same ${headers[c]}${along && ` and ${headers[party!]}`} as ${others(g, i)}` });
    }
    yield outcome('references', 'References used twice', hits.length ? { ...found(hits), text: `${list(said)}.` } : looked ? {} : { state: 'skipped', text: 'no column holds a reference that should appear once' });
  }

  // ---- Numbers missing from a series -----------------------------------------------
  {
    const missing: CellValue[][] = [];
    const said: string[] = [];
    const whole: string[] = [];
    let gone = 0;
    for (const c of columns) {
      if (!has(headers[c], DOCUMENT) || has(headers[c], NOT_A_SERIES) || hints[c] === 'amount' || hints[c] === 'date') continue;
      const runs = seriesIn(live.map((i) => rows[i][c]));
      let mine = 0;
      for (const run of runs) {
        for (let k = 1; k < run.numbers.length; k++) {
          const n = run.numbers[k] - run.numbers[k - 1] - 1;
          if (n <= 0) continue;
          mine += n;
          missing.push([headers[c], run.write(run.numbers[k - 1] + 1), run.write(run.numbers[k] - 1), n]);
        }
      }
      if (!runs.length) continue;
      gone += mine;
      const span = `${runs[0].write(runs[0].numbers[0])} to ${runs[0].write(runs[0].numbers[runs[0].numbers.length - 1])}`;
      const range = runs.length === 1 ? `from ${span}` : `in ${runs.length} series`;
      (mine ? said : whole).push(mine ? `${headers[c]} ${range} has ${plural(mine, 'number')} missing` : `${headers[c]} ${range}`);
    }
    yield outcome(
      'gaps',
      'Gaps in number series',
      gone
        ? {
            state: 'look',
            count: plural(gone, 'number'),
            text: `${list(said)}. A gap can be a cancelled or deleted entry, or one that this file leaves out.`,
            detail: { name: sheet.name, headers: ['Column', 'Missing From', 'Missing To', 'Numbers Missing'], types: ['text', 'text', 'text', 'number'], rows: missing, totalRows: missing.length },
          }
        : whole.length
          ? { text: list(whole) }
          : { state: 'skipped', text: 'no column holds a running number' },
    );
  }

  // ---- Blanks where there is nearly always a value ------------------------------------
  {
    const hits: Hit[] = [];
    const said: string[] = [];
    if (live.length >= 8) {
      for (const c of columns) {
        if (has(headers[c], FREE_TEXT)) continue;
        const empty = live.filter((i) => blank(rows[i][c]));
        if (!empty.length || empty.length > Math.max(1, live.length * RARE)) continue;
        said.push(`${headers[c]} (${empty.length.toLocaleString()})`);
        for (const i of empty) hits.push({ row: i, why: `${headers[c]} is blank` });
      }
    }
    hits.sort((a, b) => a.row - b.row);
    yield outcome('blanks', 'Unexpected blanks', live.length < 8 ? { state: 'skipped', text: 'too few rows to tell what is usual' } : hits.length ? { ...found(hits), text: `Filled on nearly every row, but blank on some: ${list(said, 5)}.` } : {});
  }

  /** Why there is no column to check. One that is still text is not "no column". */
  const without = (hint: string, none: string): string => {
    const held = columns.filter((c) => hints[c] === hint && kinds[c] === 'text');
    return held.length ? `${list(held.map((c) => headers[c]))} ${held.length > 1 ? 'are' : 'is'} held as text` : none;
  };

  // ---- Dates that do not belong ---------------------------------------------------------
  {
    const hits: Hit[] = [];
    const said: string[] = [];
    const cols = columns.filter((c) => kinds[c] === 'date');
    const today = opts.today ?? new Date().toISOString().slice(0, 10);
    for (const c of cols) {
      const dated = live.flatMap((i) => {
        const v = rows[i][c];
        return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? [{ i, iso: v.slice(0, 10), day: Date.parse(v.slice(0, 10)) / 86_400_000 }] : [];
      });
      const [low, high] = fence(dated.map((d) => d.day), 365);
      const inside = dated.filter((d) => d.day >= low && d.day <= high);
      const far = dated.filter((d) => d.day < low || d.day > high);
      if (far.length && far.length <= Math.max(1, dated.length * RARE)) {
        const [first, last] = inside.reduce(([a, b], d) => [d.iso < a ? d.iso : a, d.iso > b ? d.iso : b], [inside[0].iso, inside[0].iso]);
        said.push(`${headers[c]} has ${plural(far.length, 'date')} far from the rest`);
        for (const d of far) hits.push({ row: d.i, why: `${headers[c]} is ${showDay(d.iso)}, while the rest run from ${showDay(first)} to ${showDay(last)}` });
      }
      if (has(headers[c], LATER)) continue;
      const ahead = inside.filter((d) => d.iso > today);
      if (!ahead.length || ahead.length > dated.length / 2) continue;
      said.push(`${headers[c]} has ${plural(ahead.length, 'date')} after today`);
      for (const d of ahead) hits.push({ row: d.i, why: `${headers[c]} is ${showDay(d.iso)}, which is after today` });
    }
    yield outcome('dates', 'Dates out of range', !cols.length ? { state: 'skipped', text: without('date', 'no date columns') } : hits.length ? { ...found(hits), text: `${list(said)}.` } : {});
  }

  // ---- Figures that do not belong ---------------------------------------------------------
  {
    const hits: Hit[] = [];
    const said: string[] = [];
    const cols = columns.filter((c) => kinds[c] === 'number' && !['identifier', 'label', 'date'].includes(hints[c]));
    for (const c of cols) {
      const cells = live.flatMap((i) => (typeof rows[i][c] === 'number' ? [{ i, v: rows[i][c] as number }] : []));
      if (cells.length < 8) continue;
      const few = Math.max(1, cells.length * RARE);
      const notes: string[] = [];
      const say = (set: typeof cells, what: string, why: (v: number) => string): void => {
        if (!set.length || set.length > few) return;
        notes.push(`${set.length.toLocaleString()} ${what}`);
        for (const x of set) hits.push({ row: x.i, why: `${headers[c]} ${why(x.v)}` });
      };
      const below = cells.filter((x) => x.v < 0);
      const above = cells.filter((x) => x.v > 0);
      if (below.length <= above.length) say(below, 'negative', () => 'is negative');
      else say(above, 'positive', () => 'is positive, while the rest are negative');
      say(cells.filter((x) => x.v === 0), 'zero', () => 'is zero');
      // By size, not by distance: amounts run from hundreds to lakhs as a matter
      // of course, so only ten times beyond the usual spread stands out.
      const sized = cells.filter((x) => x.v !== 0);
      const [, high] = fence(sized.map((x) => Math.log10(Math.abs(x.v))), 1);
      const big = sized.filter((x) => Math.log10(Math.abs(x.v)) > high);
      const next = sized.reduce((m, x) => (Math.log10(Math.abs(x.v)) > high ? m : Math.max(m, Math.abs(x.v))), 0);
      if (big.length <= Math.max(3, cells.length * 0.01)) say(big, 'far larger than the rest', (v) => `is ${figure(v)}, while the next largest is ${figure(next)}`);
      if (notes.length) said.push(`${headers[c]} (${notes.join(', ')})`);
    }
    yield outcome('amounts', 'Figures out of line', !cols.length ? { state: 'skipped', text: without('amount', 'no amount or quantity columns') } : hits.length ? { ...found(hits), text: `Unlike the rest of the column: ${list(said, 4)}.` } : {});
  }

  // ---- One name, several spellings ----------------------------------------------------------
  {
    const out: CellValue[][] = [];
    const said: string[] = [];
    let spaces = false;
    let names = 0;
    const cols = columns.filter((c) => kinds[c] === 'text' && (hints[c] === 'label' || hints[c] === 'none') && !has(headers[c], FREE_TEXT));
    for (const c of cols) {
      const counts = new Map<string, number>();
      for (const i of live) if (!blank(rows[i][c])) counts.set(String(rows[i][c]), (counts.get(String(rows[i][c])) ?? 0) + 1);
      const groups = new Map<string, [string, number][]>();
      for (const e of counts) {
        const k = spelling(e[0]);
        if (k) groups.set(k, [...(groups.get(k) ?? []), e]);
      }
      let mine = 0;
      for (const g of groups.values()) {
        if (g.length < 2) continue;
        mine++;
        g.sort((a, b) => b[1] - a[1]);
        for (const [value, n] of g.slice(1)) {
          const how = difference(value, g[0][0]);
          if (how === 'Spaces') spaces = true;
          out.push([headers[c], g[0][0], g[0][1], value, n, how]);
        }
      }
      names += mine;
      if (mine) said.push(`${headers[c]} (${mine.toLocaleString()})`);
    }
    yield outcome(
      'spelling',
      'One name spelt differently',
      !cols.length
        ? { state: 'skipped', text: 'no name columns' }
        : names
          ? {
              state: 'look',
              count: plural(names, 'name'),
              text: `Written in more than one way: ${list(said, 4)}. A total by name would split them.`,
              detail: { name: sheet.name, headers: ['Column', 'Main Spelling', 'Rows (Main)', 'Also Written As', 'Rows (Other)', 'Difference'], types: ['text', 'text', 'number', 'text', 'number', 'text'], rows: out, totalRows: out.length },
              steps: spaces ? [{ do: 'tidy' }] : [],
            }
          : {},
    );
  }
}

function difference(a: string, b: string): string {
  const tidy = (s: string): string => s.trim().replace(/\s+/g, ' ');
  if (tidy(a) === tidy(b)) return 'Spaces';
  if (tidy(a).toLowerCase() === tidy(b).toLowerCase()) return 'Capitals';
  return 'Punctuation or short form';
}

/** The limits beyond which a value is far from the rest: three times the spread
 *  of the middle half, and never less than `least`. None for a short list. */
function fence(values: number[], least: number): [number, number] {
  if (values.length < 8) return [-Infinity, Infinity];
  const s = Float64Array.from(values).sort();
  const q1 = s[Math.floor(s.length * 0.25)];
  const q3 = s[Math.floor(s.length * 0.75)];
  const reach = Math.max(least, 3 * (q3 - q1));
  return [q1 - reach, q3 + reach];
}

export interface Series {
  /** The numbers used, in order, each once. */
  numbers: number[];
  /** A number as this series writes it: 7 → "INV/25-26/007". */
  write: (n: number) => string;
}

/**
 * The running numbers in a column. "INV/25-26/007" counts in its last part and
 * "007/25-26" in its first, so the part that varies most is taken as the counter
 * and the rest names the series. A company's documents often run in several
 * ranges (51…, 19…), so a jump longer than the series itself starts another.
 */
export function seriesIn(values: CellValue[]): Series[] {
  const shapes = new Map<string, string[][]>();
  for (const v of new Set(values)) {
    if (blank(v) || typeof v === 'boolean' || (typeof v === 'number' && !(Number.isInteger(v) && v >= 0))) continue;
    // Odd places hold the digits. Numbers past 12 digits keep their front fixed.
    const parts = String(v).trim().toUpperCase().split(/(\d{1,12})(?!\d)/);
    if (parts.length < 3) continue;
    const shape = parts.filter((_, i) => i % 2 === 0).join('#');
    const seen = shapes.get(shape);
    if (seen) seen.push(parts);
    else shapes.set(shape, [parts]);
  }
  const out: Series[] = [];
  for (const all of shapes.values()) {
    let counter = 1;
    let most = 0;
    for (let p = 1; p < all[0].length; p += 2) {
      const n = new Set(all.map((x) => x[p])).size;
      if (n >= most) [counter, most] = [p, n];
    }
    const series = new Map<string, string[][]>();
    for (const parts of all) {
      const k = parts.filter((_, i) => i !== counter).join('\u001f');
      const s = series.get(k);
      if (s) s.push(parts);
      else series.set(k, [parts]);
    }
    for (const s of series.values()) {
      const numbers = [...new Set(s.map((x) => Number(x[counter])))].sort((a, b) => a - b);
      const padded = s.some((x) => x[counter].length > 1 && x[counter][0] === '0');
      const width = padded ? Math.min(...s.map((x) => x[counter].length)) : 0;
      const write = (n: number): string => s[0].map((x, i) => (i === counter ? String(n).padStart(width, '0') : x)).join('');
      let run: number[] = [];
      const close = (): void => {
        const span = run.length ? run[run.length - 1] - run[0] + 1 : 0;
        // Fewer than half the numbers in use is not a series with gaps in it.
        if (run.length >= 10 && run.length * 2 >= span) out.push({ numbers: run, write });
        run = [];
      };
      for (const n of numbers) {
        if (run.length && n - run[run.length - 1] - 1 > numbers.length) close();
        run.push(n);
      }
      close();
    }
  }
  return out;
}
