// Shared types across the shell, core, and workers.
import type { SheetPlan } from './styleplan';
import type { SheetLayout, Measure } from './evidence';
import type { Trail } from './trail';

/** A single parsed sheet: header row + data rows, all as strings/primitives. */
export interface SheetData {
  name: string;
  /** Column headers (first row if present, else generated A, B, C...). */
  headers: string[];
  /** Data rows, each aligned to `headers` length. */
  rows: CellValue[][];
  /** Total row count before any preview truncation. */
  totalRows: number;
  /** Where these rows came from, when the file's formatting can be carried over. */
  origin?: SheetOrigin;
  /** Set on a stacked sheet: what it was stacked from, and which rows remain. */
  stack?: StackOrigin;
  /** Filled rows above the header (a report's title lines), set aside. */
  titleRows?: number;
  /** What each column holds, once that has been decided (see source.ts). */
  types?: ColumnKind[];
  /** The row number in the file of each entry in `rows`, as Excel counts them. */
  fileRows?: number[];
  /** The file these rows were read from, for the checks panel. */
  source?: SourceFile;
  /** Set on a result passed on from a tool: how it was made. */
  trail?: Trail;
}

export interface SourceFile {
  fileName: string;
  fileSize: number;
  sha256?: string; // absent where the browser offers no crypto (plain http)
}

export interface StackOrigin {
  inputs: { source: string; file?: string; sheet: SheetData }[];
  addSource: boolean | 'rows';
  picks?: number[]; // indexes into the full stack, ascending; absent = all
}

/** Ties each row back to its place in the source .xlsx, so an export can copy
 *  the original cells instead of rebuilding them from bare values. */
export interface SheetOrigin {
  file?: File; // attached on the main thread; the worker reads it again on export
  sheetName: string;
  headerRow: number; // 1-based, as Excel numbers them
  /** The names come from two rows, so the cells of `headerRow` are not all of it. */
  joined?: true;
  firstCol: number; // 0-based sheet column of headers[0]
  rowNums: number[]; // 1-based source row of each entry in `rows`
  cols?: number[]; // 0-based sheet columns still present; absent = all
  /** Per row: sheet column → new value, for cells a tool has changed. */
  edits?: (Map<number, CellValue> | undefined)[];
}

export type CellValue = string | number | boolean | null;

/** Value shape inferred from a column's data — drives the schema hints. */
export type ColumnKind = 'number' | 'date' | 'boolean' | 'text';

/** A native Excel Table (ListObject), extracted with its own name + range and
 *  resolved to a raw grid (row 0 = the table's column headers). */
export interface TableDef {
  name: string; // Excel display name
  sheetName: string;
  ref: string; // A1 range, e.g. "C4:F120"
  columns: string[]; // declared table column names
  grid: CellValue[][]; // sliced values: header row + data rows
  source?: SourceFile;
}

/** A workbook = one or more sheets, any native tables, plus source provenance. */
export interface Workbook {
  fileName: string;
  fileSize: number;
  sheets: SheetData[];
  tables: TableDef[];
}

// ---- Table import setup (user-controlled column/type spec) ----------------

/** `dmy` and `mdy` are dates whose order is fixed; `date` follows the region. */
export type ColType = 'auto' | 'text' | 'number' | 'date' | 'dmy' | 'mdy' | 'boolean';

export interface SourceColumn {
  source: string; // original column name (identity within the table)
  name: string; // output name (renamable)
  include: boolean;
  type: ColType;
}

export interface SourceSpec {
  name: string; // output table name
  columns: SourceColumn[];
  skipTypeDetection: boolean; // import every column as text
}

/** Output formats the parser worker can serialize to. */
export type ExportFormat = 'xlsx' | 'csv' | 'tsv' | 'json' | 'md' | 'html';

// ---- Worker message contract (typed request/response) --------------------

export type WorkerRequest =
  | { id: number; kind: 'parse'; buffer: ArrayBuffer; fileName: string; fileSize: number; previewRows?: number }
  | { id: number; kind: 'serialize'; sheet: SheetData; format: ExportFormat }
  | { id: number; kind: 'serializeWorkbook'; sheets: SheetData[] }
  | { id: number; kind: 'serializeStyled'; books: SheetPlan[][] }
  | { id: number; kind: 'measure'; files: { name: string; blob: Blob; sheets: SheetLayout[] }[] };

export type WorkerResponse =
  | { id: number; ok: true; kind: 'parse'; workbook: Workbook }
  | { id: number; ok: true; kind: 'serialize'; blob: Blob; mime: string; ext: string }
  | { id: number; ok: true; kind: 'serializeWorkbook'; blob: Blob; mime: string; ext: string }
  | { id: number; ok: true; kind: 'serializeStyled'; blobs: Blob[]; warnings: string[] }
  | { id: number; ok: true; kind: 'measure'; measure: Measure | null }
  | { id: number; ok: false; error: string };
