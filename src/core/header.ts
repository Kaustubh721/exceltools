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

/**
 * Which filled row holds the headings (0 = the first). Moves off the first row
 * only on clear evidence: it is mostly empty, and a later row is nearly full,
 * all text and without repeats. Two-column sheets are never second-guessed.
 */
export function guessHeader(sheet: SheetData): number {
  const rows = topRows(baseOf(sheet));
  const filled = rows.map((r) => r.filter((v) => !isBlank(v)).length);
  const full = Math.max(...filled);
  if (full < 3 || filled[0] >= full * 0.6) return 0;
  const k = rows.findIndex((r, i) => {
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
  const o = base.origin;
  const next: SheetData = {
    ...base,
    headers: headerNames(base.rows[k - 1], base.headers.length),
    rows,
    totalRows: base.totalRows - k,
    titleRows: k,
    ...(base.fileRows && { fileRows: base.fileRows.slice(k) }),
    ...(o && { origin: { ...o, headerRow: o.rowNums[k - 1], rowNums: o.rowNums.slice(k) } }),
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
  return topRows(base).map((r) => headerNames(r, base.headers.length));
}

/** Choices for a header picker, labelled with Excel's own row numbers. */
export function headerChoices(sheet: SheetData): { value: string; label: string }[] {
  const base = baseOf(sheet);
  return topRows(base).map((r, i) => {
    const num = base.origin ? (i === 0 ? base.origin.headerRow : base.origin.rowNums[i - 1]) : i + 1;
    const text = r.filter((v) => !isBlank(v)).map(String).join(', ');
    return { value: String(i), label: `Row ${num}: ${text.length > 44 ? `${text.slice(0, 43)}…` : text || '(blank)'}` };
  });
}
