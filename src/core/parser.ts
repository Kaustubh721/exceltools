// Public parse/serialize API used by tools. Wraps the worker harness so tools
// never touch message plumbing — they just await a workbook or a blob.
import { WorkerHarness } from './worker-harness';
import { sha256 } from './fileio';
import { guessHeader, withHeader } from './header';
import { hasFormatting, planRows, type SheetPlan } from './styleplan';
import { combine, type Measure, type OutputFile } from './evidence';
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
  const digest = sha256(buffer); // takes its own copy before the buffer is handed over
  const res = await getHarness().send<Extract<import('./types').WorkerResponse, { ok: true; kind: 'parse' }>>(
    { kind: 'parse', buffer, fileName: file.name, fileSize: file.size, previewRows },
    [buffer], // transfer ownership — no copy
  );
  // The File is a handle to the bytes on disk, not a copy of them, so keeping it
  // costs nothing; a formatted export goes back to it (see core/styled.ts).
  const source = { fileName: file.name, fileSize: file.size, sha256: await digest };
  for (const sheet of res.workbook.sheets) {
    sheet.source = source;
    if (sheet.origin) sheet.origin.file = file;
  }
  for (const table of res.workbook.tables) table.source = source;
  // Report titles above the columns are common; see core/header.ts.
  res.workbook.sheets = res.workbook.sheets.map((s) => withHeader(s, guessHeader(s)));
  return res.workbook;
}

/** Just the data. The bookkeeping fields can reference whole other sheets, and
 *  posting them would copy everything for nothing. */
const bare = ({ name, headers, rows, totalRows }: SheetData): SheetData => ({ name, headers, rows, totalRows });

/** Serialize one sheet to the given format, returning a downloadable blob. */
export async function serializeSheet(
  sheet: SheetData,
  format: ExportFormat,
): Promise<{ blob: Blob; ext: string }> {
  const res = await getHarness().send<Extract<import('./types').WorkerResponse, { ok: true; kind: 'serialize' }>>(
    { kind: 'serialize', sheet: bare(sheet), format },
  );
  return { blob: res.blob, ext: res.ext };
}

/** Serialize multiple sheets into one multi-sheet .xlsx workbook. */
export async function serializeWorkbook(
  sheets: SheetData[],
): Promise<{ blob: Blob; ext: string }> {
  const res = await getHarness().send<Extract<import('./types').WorkerResponse, { ok: true; kind: 'serializeWorkbook' }>>(
    { kind: 'serializeWorkbook', sheets: sheets.map(bare) },
  );
  return { blob: res.blob, ext: res.ext };
}

/** Build .xlsx files that keep the source formatting, one per entry in `books`. */
export async function serializeStyled(books: SheetPlan[][]): Promise<{ blobs: Blob[]; warnings: string[] }> {
  const res = await getHarness().send<Extract<import('./types').WorkerResponse, { ok: true; kind: 'serializeStyled' }>>(
    { kind: 'serializeStyled', books },
  ).catch((e: Error) => {
    // The formatting is copied from the file itself, so the file has to be there.
    if (!/file could not be (read|found)/i.test(e.message)) throw e;
    throw new Error('The original file was changed, moved or deleted after you added it, so its formatting cannot be copied. Add the file again, or download as CSV.');
  });
  return { blobs: res.blobs, warnings: res.warnings };
}

/**
 * Serialize rows taken from one sheet. As .xlsx they keep the source formatting
 * when there is any to keep; every other format holds values only.
 */
export async function serializeRows(sheet: SheetData, format: ExportFormat): Promise<{ blob: Blob; ext: string; warnings: string[] }> {
  if (format !== 'xlsx' || !hasFormatting(sheet)) return { ...(await serializeSheet(sheet, format)), warnings: [] };
  const { blobs, warnings } = await serializeStyled([[planRows(sheet)]]);
  return { blob: blobs[0], ext: 'xlsx', warnings };
}

/** Open finished files again and total what is in them. Null for formats that are
 *  not read back (Markdown, HTML). In batches, so no one request runs too long. */
export async function measureFiles(files: OutputFile[]): Promise<Measure | null> {
  const found: Measure[] = [];
  for (let i = 0; i < files.length; i += 100) {
    const res = await getHarness().send<Extract<import('./types').WorkerResponse, { ok: true; kind: 'measure' }>>(
      { kind: 'measure', files: files.slice(i, i + 100) },
    );
    if (!res.measure) return null;
    found.push(res.measure);
  }
  return combine(found);
}

export type { Workbook, SheetData, ExportFormat };
