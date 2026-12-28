// Finding the real header row.
//
// ERP reports print a company name, a title and a period above the columns.
// Taking the first row as the header makes "ABC Ltd" a column name and the real
// headings a row of data. So the header row is guessed, the guess is shown, and
// the user can change it.
import type { SheetData, CellValue } from './types';

/** The sheet as first read (first filled row = header), for each re-headed copy.
 *  A WeakMap, not a field, so it never travels to a worker with the sheet. */
const bases = new WeakMap<SheetData, SheetData>();
const baseOf = (s: SheetData): SheetData => bases.get(s) ?? s;

/** Whether two sheets are one sheet of one file, whatever row heads each. */
export const sameSheet = (a: SheetData, b: SheetData): boolean => baseOf(a) === baseOf(b);

const LOOK = 30; // rows examined, and offered, as possible headers

function letter(i: number): string {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}
const isBlank = (v: CellValue | undefined): boolean => v === null || v === undefined || String(v).trim() === '';

/** Header names from a row of cells; blanks get their column letter. */
export function headerNames(cells: CellValue[], width: number): string[] {
  return Array.from({ length: width }, (_, i) => (cells[i] === null || cells[i] === undefined || cells[i] === '' ? letter(i) : String(cells[i])));
}

/** The first rows as read, header included, with stand-in letters blanked. */
function topRows(base: SheetData): CellValue[][] {
  return [base.headers.map((h, i) => (h === letter(i) ? null : h)), ...base.rows.slice(0, LOOK - 1)];
}

const isHeading = (v: CellValue | undefined): boolean => typeof v === 'string' && !isBlank(v) && !/^\d{4}-\d{2}-\d{2}/.test(v);

/**
 * Whether the headings stand in two rows, of which this is the lower. GSTR-2B
 * does this: "Invoice Details" across four columns, with "Invoice number" and the
 * rest under it, and "Taxable Value" beside them in the upper row alone.
 * Only on full evidence: the two rows together fill nearly every column and one
 * alone does not, all of it is text, the next row holds a figure or a date, and a
 * column named in both is the first of a group: its neighbour is named below only.
 * A heading with a gap in it, above a row of names, fails that last test.
 */
function isLowerHalf(rows: CellValue[][], k: number): boolean {
  const [upper, lower, next] = [rows[k - 1], rows[k], rows[k + 1]];
  if (k < 1 || !upper || !lower || !next) return false;
  const width = Math.max(...rows.map((r) => r.filter((v) => !isBlank(v)).length));
  const text = (r: CellValue[]): boolean => r.every((v) => isBlank(v) || isHeading(v));
  if (width < 5 || !text(upper) || !text(lower)) return false;
  const has = (i: number): [boolean, boolean] => [!isBlank(upper[i]), !isBlank(lower[i])];
  let [up, low, either] = [0, 0, 0];
  for (let i = 0; i < Math.max(upper.length, lower.length); i++) {
    const [u, l] = has(i);
    if (u) up++;
    if (l) low++;
    if (u || l) either++;
    if (u && l) {
      const [u2, l2] = has(i + 1);
      if (u2 || !l2) return false;
    }
  }
  return up > 1 && low > 1 && either >= width * 0.9 && either > Math.max(up, low) && next.some((v) => !isBlank(v) && (typeof v !== 'string' || /^[\d.,/-]+$/.test(v.trim())));
}

/** The cells that name the columns, for headings in one row or two. */
function headingCells(rows: CellValue[][], k: number): CellValue[] {
  if (!isLowerHalf(rows, k)) return rows[k];
  const [upper, lower] = [rows[k - 1], rows[k]];
  const times = new Map<string, number>();
  for (const v of lower) if (!isBlank(v)) times.set(String(v), (times.get(String(v)) ?? 0) + 1);
  let group: CellValue = null;
  return Array.from({ length: Math.max(upper.length, lower.length) }, (_, i) => {
    if (!isBlank(upper[i])) group = upper[i];
    if (isBlank(lower[i])) return upper[i] ?? null;
    // "Value" under both "Import" and "Export" needs its group to be told apart.
    return times.get(String(lower[i]))! > 1 && group !== null ? `${String(group)} ${String(lower[i])}` : lower[i];
  });
}

/**
 * Which filled row holds the headings (0 = the first). Moves off the first row
 * only on clear evidence: it is mostly empty, and a later row is nearly full,
 * all text and without repeats. Two-column sheets are never second-guessed.
 */
export function guessHeader(sheet: SheetData): number {
  const rows = topRows(baseOf(sheet));
  const filled = rows.map((r) => r.filter((v) => !isBlank(v)).length);
  const full = Math.max(...filled);
  if (isLowerHalf(rows, 1)) return 1;
  if (full < 3 || filled[0] >= full * 0.6) return 0;
  const k = rows.findIndex((r, i) => {
    if (isLowerHalf(rows, i)) return true;
    if (i === 0 || i === rows.length - 1 || filled[i] < full * 0.8) return false;
    const cells = r.filter((v) => !isBlank(v));
    return cells.every((v) => typeof v === 'string' && !/^\d{4}-\d{2}-\d{2}/.test(v)) && new Set(cells).size === cells.length;
  });
  return Math.max(0, k);
}

/** The sheet with its k-th filled row as the header; rows above are set aside. */
export function withHeader(sheet: SheetData, k: number): SheetData {
  const base = baseOf(sheet);
  if (k <= 0 || k > base.rows.length) return base;
  const rows = base.rows.slice(k);
  const top = k < LOOK ? topRows(base) : [base.headers, ...base.rows];
  const o = base.origin;
  const next: SheetData = {
    ...base,
    headers: headerNames(headingCells(top, k), base.headers.length),
    rows,
    totalRows: base.totalRows - k,
    titleRows: k,
    ...(base.fileRows && { fileRows: base.fileRows.slice(k) }),
    ...(o && { origin: { ...o, ...(isLowerHalf(top, k) && { joined: true }), headerRow: o.rowNums[k - 1], rowNums: o.rowNums.slice(k), ...(o.edits && { edits: o.edits.slice(k) }) } }),
    // The files behind a merged table hold no such header row to copy.
    ...(base.stack && { stack: undefined }),
  };
  bases.set(next, base);
  return next;
}

export function headerIndex(sheet: SheetData): number {
  return sheet.titleRows ?? 0;
}

/** The names each candidate row would give the columns, in the same order as
 *  withHeader() counts them. */
export function headerCandidates(sheet: SheetData): string[][] {
  const base = baseOf(sheet);
  return topRows(base).map((_, i, rows) => headerNames(headingCells(rows, i), base.headers.length));
}

/** Choices for a header picker, labelled with Excel's own row numbers. */
export function headerChoices(sheet: SheetData): { value: string; label: string }[] {
  const base = baseOf(sheet);
  return topRows(base).map((_, i, rows) => {
    const at = (n: number): number => (base.origin ? (n === 0 ? base.origin.headerRow : base.origin.rowNums[n - 1]) : n + 1);
    const num = isLowerHalf(rows, i) ? `s ${at(i - 1)} and ${at(i)}` : ` ${at(i)}`;
    const text = headingCells(rows, i).filter((v) => !isBlank(v)).map(String).join(', ');
    return { value: String(i), label: `Row${num}: ${text.length > 44 ? `${text.slice(0, 43)}…` : text || '(blank)'}` };
  });
}
