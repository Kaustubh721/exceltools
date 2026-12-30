// The value column of a pivot, read as figures. One "1,000" stored as text made the whole
// column text, and the engine cannot add up text: it stopped with an error of its own.
import { readNumber } from './coltype';
import { isError } from './errors';
import { createSum } from './evidence';
import { figure } from './prepare';
import type { Finding } from './sanity';
import type { CellValue, SheetData } from './types';

export interface Figures {
  values: (number | null)[];
  /** Text that was read as a figure, such as "1,000". */
  fromText: number;
  /** Filled cells that are not figures, with a few examples. */
  unread: number;
  examples: string[];
  errors: number;
  figures: number;
}

export function figuresIn(sheet: SheetData, col: number): Figures {
  const out: Figures = { values: [], fromText: 0, unread: 0, examples: [], errors: 0, figures: 0 };
  for (const r of sheet.rows) {
    const v: CellValue = r[col] ?? null;
    let n: number | null = null;
    if (isError(v)) out.errors++;
    else if (v !== null && String(v).trim() !== '') {
      n = readNumber(v);
      if (n === null) {
        out.unread++;
        const text = String(v).slice(0, 40);
        if (out.examples.length < 3 && !out.examples.includes(text)) out.examples.push(text);
      } else {
        out.figures++;
        if (typeof v === 'string') out.fromText++;
      }
    }
    out.values.push(n);
  }
  return out;
}

const cells = (n: number): string => `${n.toLocaleString()} cell${n === 1 ? '' : 's'}`;

/** What was done with the cells that were not plain figures. */
export function figureNotes(name: string, f: Figures): string[] {
  return [
    ...(f.fromText ? [`${cells(f.fromText)} of ${name} ${f.fromText === 1 ? 'was stored as text and read as a figure' : 'were stored as text and read as figures'}.`] : []),
    ...(f.unread ? [`${cells(f.unread)} of ${name} ${f.unread === 1 ? 'is' : 'are'} not a figure and ${f.unread === 1 ? 'was' : 'were'} left out, such as ${f.examples.map((e) => `"${e}"`).join(', ')}.`] : []),
  ];
}

/** Every group together should come to the total of the column. */
export function sumFinding(label: string, groups: (CellValue | undefined)[], column: (number | null)[]): Finding {
  const [a, b, size] = [createSum(), createSum(), createSum()];
  for (const v of groups) if (typeof v === 'number') a.add(v);
  for (const v of column) {
    if (v === null) continue;
    b.add(v);
    size.add(Math.abs(v));
  }
  const d = a.value() - b.value();
  return Math.abs(d) <= size.value() * 1e-9
    ? { state: 'ok', text: `"${label}" comes to ${figure(a.value())} and agrees with the total of the column.` }
    : { state: 'look', text: `"${label}" comes to ${figure(a.value())}, but the column to ${figure(b.value())}. The difference is ${figure(d)}.` };
}
