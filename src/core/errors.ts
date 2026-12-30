// Cells that hold an Excel error, such as #N/A, instead of a value.
//
// They are kept as their own text. Read as blanks, they dropped out of every total and
// every count of blanks with nothing to show for it, and the checks said all was well.
import type { Finding } from './sanity';
import type { CellValue, SheetData } from './types';

/** As the file format numbers them. Newer ones have only their text. */
const CODES: [number, string][] = [
  [0x00, '#NULL!'], [0x07, '#DIV/0!'], [0x0f, '#VALUE!'], [0x17, '#REF!'], [0x1d, '#NAME?'], [0x24, '#NUM!'], [0x2a, '#N/A'], [0x2b, '#GETTING_DATA'],
];
const ERROR = /^#(?:N\/A|REF!|VALUE!|DIV\/0!|NAME\?|NUM!|NULL!|GETTING_DATA|SPILL!|CALC!|FIELD!|BLOCKED!|CONNECT!|BUSY!|UNKNOWN!|PYTHON!|EXTERNAL!|ERROR!)$/;

export const isError = (v: CellValue | undefined): boolean => typeof v === 'string' && v.charCodeAt(0) === 35 && ERROR.test(v);

/** The text of an error cell as the spreadsheet library reads it. */
export const errorText = (cell: { v?: unknown; w?: string }): string =>
  isError(cell.w) ? cell.w! : CODES.find(([n]) => n === cell.v)?.[1] ?? '#ERROR!';

/** The number the file format gives an error, for writing one. */
export const errorCode = (text: string): number | undefined => CODES.find(([, t]) => t === text)?.[0];

/** What the sheets hold in error cells, as something to look at. Null = none. */
export function errorFinding(sheets: Pick<SheetData, 'headers' | 'rows'>[]): Finding | null {
  const by = new Map<string, number>();
  const kinds = new Set<string>();
  for (const { headers, rows } of sheets) {
    for (const r of rows) {
      for (let c = 0; c < r.length; c++) {
        const v = r[c];
        if (!isError(v)) continue;
        by.set(headers[c], (by.get(headers[c]) ?? 0) + 1);
        kinds.add(String(v));
      }
    }
  }
  if (!by.size) return null;
  const n = [...by.values()].reduce((a, b) => a + b, 0);
  const where = [...by].sort((a, b) => b[1] - a[1]);
  const shown = where.slice(0, 5).map(([h, k]) => `${h} (${k.toLocaleString()})`).join(', ');
  return {
    state: 'look',
    text:
      `${n.toLocaleString()} cell${n === 1 ? ' holds' : 's hold'} an Excel error (${[...kinds].slice(0, 3).join(', ')}) in ${shown}${where.length > 5 ? ` and ${where.length - 5} more columns` : ''}. ` +
      `${n === 1 ? 'It has' : 'They have'} no figure, so totals leave ${n === 1 ? 'it' : 'them'} out. Correct ${n === 1 ? 'it' : 'them'} in the source file.`,
  };
}
