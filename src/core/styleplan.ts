// What a formatted export should contain, described by reference to the original
// file rather than by value. The tools decide *which* rows go where using plain
// SheetData; these plans carry that decision to the worker, which copies the
// matching cells, styles and layout out of the source .xlsx (core/styled.ts).
import { stackColumns, sourceHeaders, sourceValues, pickRows, type NamedSheet, type SourceColumns } from './transform';
import type { SheetData, CellValue, SheetOrigin, StackOrigin } from './types';

/** One sheet of a formatted output workbook. */
export type SheetPlan =
  /** No formatted source (CSV, .xls…): values only. */
  | { kind: 'plain'; name: string; headers: string[]; rows: CellValue[][] }
  /** A source sheet, whole (`rowNums: null`) or filtered to some of its rows. */
  | {
      kind: 'sheet';
      name: string;
      file: File;
      sheetName: string;
      headerRow: number;
      rowNums: number[] | null;
      firstCol: number;
      cols?: number[];
      edits?: SheetOrigin['edits'];
    }
  /** Rows of several sheets under one header row. */
  | { kind: 'stack'; name: string; headers: string[]; lead: string[]; blocks: StackBlock[] };

export interface StackBlock {
  /** Values for the columns that say where the rows came from. */
  lead: string[];
  /** The last of those columns: the row of the file each row was. */
  fileRows?: (number | null)[];
  /** Source column (0-based, absolute) behind each output column; -1 = none. */
  cols: number[];
  from: { file: File; sheetName: string; headerRow: number; joined?: true; rowNums: number[]; edits?: SheetOrigin['edits'] } | null;
  /** Values, only when there is no formatted source to copy from. */
  rows: CellValue[][] | null;
}

/** The sheet's origin, if it is usable: known file, and one row number per row. */
function usableOrigin(sheet: SheetData): (SheetOrigin & { file: File }) | null {
  const o = sheet.origin;
  return o?.file && o.rowNums.length === sheet.rows.length ? (o as SheetOrigin & { file: File }) : null;
}

export function hasFormatting(sheet: SheetData): boolean {
  return sheet.stack ? sheet.stack.inputs.some((i) => hasFormatting(i.sheet)) : usableOrigin(sheet) !== null;
}

/** The rows this sheet currently holds, in the source sheet's own clothes. */
export function planRows(sheet: SheetData, name = sheet.name): SheetPlan {
  if (sheet.stack && hasFormatting(sheet)) return { ...planStack(stackedInputs(sheet.stack), sheet.stack.addSource), name };
  const o = usableOrigin(sheet);
  if (!o) return { kind: 'plain', name, headers: sheet.headers, rows: sheet.rows };
  const { file, sheetName, headerRow, rowNums, firstCol, cols, edits } = o;
  return { kind: 'sheet', name, file, sheetName, headerRow, rowNums, firstCol, cols, edits };
}

/** The inputs of a stack, each cut down to the rows that are still in it. */
function stackedInputs({ inputs, picks }: StackOrigin): NamedSheet[] {
  if (!picks) return inputs;
  let start = 0;
  let p = 0;
  return inputs.map(({ sheet, ...name }) => {
    const end = start + sheet.rows.length;
    const kept: number[] = [];
    while (p < picks.length && picks[p] < end) kept.push(picks[p++] - start);
    start = end;
    return { ...name, sheet: pickRows(sheet, kept) };
  });
}

/** The whole source sheet, blank rows and all. Not for a tool's result: the rows it
 *  removed are still in that sheet. */
export function planWhole(sheet: SheetData, name = sheet.name): SheetPlan {
  const plan = planRows(sheet, name);
  return plan.kind === 'sheet' && !sheet.trail ? { ...plan, rowNums: null } : plan;
}

/** The formatted counterpart of mergeStack(): same rows, same column order. */
export function planStack(inputs: NamedSheet[], addSource: SourceColumns): SheetPlan {
  const { headers, colIndex } = stackColumns(inputs);
  return {
    kind: 'stack',
    name: 'Merged',
    headers,
    lead: sourceHeaders(addSource, headers),
    blocks: inputs.map((input, i): StackBlock => {
      const { sheet } = input;
      const from = { lead: sourceValues(addSource, input), ...(addSource === 'rows' && { fileRows: sheet.rows.map((_, n) => sheet.fileRows?.[n] ?? null) }) };
      const o = usableOrigin(sheet);
      if (!o) return { ...from, cols: colIndex[i], from: null, rows: sheet.rows };
      const { file, sheetName, headerRow, joined, rowNums, firstCol, cols, edits } = o;
      return {
        ...from,
        cols: colIndex[i].map((c) => (c === -1 ? -1 : cols ? cols[c] : c + firstCol)),
        from: { file, sheetName, headerRow, joined, rowNums, edits },
        rows: null,
      };
    }),
  };
}
