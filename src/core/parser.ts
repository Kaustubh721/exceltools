// Public parse/serialize API used by tools. Wraps the worker harness so tools
// never touch message plumbing — they just await a workbook or a blob.
import { WorkerHarness } from './worker-harness';
import { hasFormatting, planRows, type SheetPlan } from './styleplan';
import type { Workbook, SheetData, ExportFormat } from './types';

// One shared worker for the whole app. Parsing is serialized through it, which
// is fine — the point is keeping the *main thread* free, not parallelism.
let harness: WorkerHarness | null = null;
function getHarness(): WorkerHarness {
  if (!harness) harness = new WorkerHarness();
  return harness;
}

/**
 * Parse a spreadsheet file into a Workbook, off the main thread.
 * @param previewRows optional cap on data rows per sheet (for fast previews).
 */
export async function parseFile(file: File, previewRows?: number): Promise<Workbook> {
  const buffer = await file.arrayBuffer();
  const res = await getHarness().send<Extract<import('./types').WorkerResponse, { ok: true; kind: 'parse' }>>(
    { kind: 'parse', buffer, fileName: file.name, fileSize: file.size, previewRows },
    [buffer], // transfer ownership — no copy
  );
  // The File is a handle to the bytes on disk, not a copy of them, so keeping it
  // costs nothing; a formatted export goes back to it (see core/styled.ts).
  for (const sheet of res.workbook.sheets) if (sheet.origin) sheet.origin.file = file;
  return res.workbook;
}

/** Serialize one sheet to the given format, returning a downloadable blob. */
export async function serializeSheet(
  sheet: SheetData,
  format: ExportFormat,
): Promise<{ blob: Blob; ext: string }> {
  const res = await getHarness().send<Extract<import('./types').WorkerResponse, { ok: true; kind: 'serialize' }>>(
    { kind: 'serialize', sheet, format },
  );
  return { blob: res.blob, ext: res.ext };
}

/** Serialize multiple sheets into one multi-sheet .xlsx workbook. */
export async function serializeWorkbook(
  sheets: SheetData[],
): Promise<{ blob: Blob; ext: string }> {
  const res = await getHarness().send<Extract<import('./types').WorkerResponse, { ok: true; kind: 'serializeWorkbook' }>>(
    { kind: 'serializeWorkbook', sheets },
  );
  return { blob: res.blob, ext: res.ext };
}

/** Build .xlsx files that keep the source formatting, one per entry in `books`. */
export async function serializeStyled(books: SheetPlan[][]): Promise<{ blobs: Blob[]; warnings: string[] }> {
  const res = await getHarness().send<Extract<import('./types').WorkerResponse, { ok: true; kind: 'serializeStyled' }>>(
    { kind: 'serializeStyled', books },
  );
  return { blobs: res.blobs, warnings: res.warnings };
}

/**
 * Serialize rows taken from one sheet. As .xlsx they keep the source formatting
 * when there is any to keep; every other format holds values only.
 */
export async function serializeRows(sheet: SheetData, format: ExportFormat): Promise<{ blob: Blob; ext: string }> {
  if (format !== 'xlsx' || !hasFormatting(sheet)) return serializeSheet(sheet, format);
  const { blobs } = await serializeStyled([[planRows(sheet)]]);
  return { blob: blobs[0], ext: 'xlsx' };
}

export type { Workbook, SheetData, ExportFormat };
