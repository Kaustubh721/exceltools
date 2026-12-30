// Total, balance and repeated heading rows, in the tools that pass rows on. A total that
// is stacked, split or added up as if it were data counts everything above it twice.
import { extraRows, withoutExtra } from './health';
import { mergeStack } from './transform';
import type { Run } from './evidence';
import type { SheetData } from './types';

export const hasExtra = (sheets: SheetData[]): boolean => sheets.some((s) => extraRows(s).rows.size > 0);

/** "3 rows hold totals or balances, so …", over several sheets. */
export function extraText(sheets: SheetData[]): string {
  const n = sheets.reduce((k, s) => k + extraRows(s).rows.size, 0);
  return n === 1 ? '1 row looks like a total, a balance or a repeated heading' : `${n.toLocaleString()} rows look like totals, balances or repeated headings`;
}

/** The rows a tool works on, and what its record has to say about the others. */
export function leaveOut(sheets: SheetData[], leave: boolean): { sheets: SheetData[]; removed: NonNullable<Run['removed']>; findings: NonNullable<Run['findings']> } {
  if (!hasExtra(sheets)) return { sheets, removed: [], findings: [] };
  if (!leave) {
    return { sheets, removed: [], findings: [{ label: 'Total rows', items: [{ state: 'look', text: `${extraText(sheets)}. They are in this output, so adding up a column counts them too.` }] }] };
  }
  const gone = mergeStack(
    sheets.map((s) => ({ source: '', sheet: { name: s.name, headers: s.headers, rows: s.rows.filter((_, i) => extraRows(s).rows.has(i)), totalRows: 0 } })),
    false,
  );
  return {
    sheets: sheets.map(withoutExtra),
    removed: [{ label: 'Left out as total or heading rows', count: gone.rows.length, rows: { headers: gone.headers, rows: gone.rows } }],
    findings: [],
  };
}

/** For the steps of a record. */
export const leftOutStep = (removed: { count: number }[]): string[] =>
  removed.length ? [`Left out ${removed[0].count.toLocaleString()} total, balance or repeated heading row${removed[0].count === 1 ? '' : 's'}`] : [];
