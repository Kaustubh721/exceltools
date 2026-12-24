// Building the files a tool hands over. One place, so every tool writes the same
// way and every result can be opened again and checked (see ui/checks.ts).
import { serializeRows, serializeSheet, serializeStyled, serializeWorkbook } from '../core/parser';
import { hasFormatting, planRows, planWhole } from '../core/styleplan';
import { makeZip, blobToBytes, type ZipEntry } from '../core/zip';
import type { OutputFile, SheetLayout } from '../core/evidence';
import type { SplitPart } from '../core/transform';
import type { ExportFormat, SheetData } from '../core/types';

/** What was built: the download itself, and the files inside it. */
export interface Delivery {
  name: string;
  blob: Blob;
  files: OutputFile[];
  warnings: string[];
}

export type SplitOutput = 'xlsx' | 'csv' | 'sheets';

export const SPLIT_OUTPUTS: { value: SplitOutput; label: string }[] = [
  { value: 'xlsx', label: 'Separate Excel files (.xlsx)' },
  { value: 'csv', label: 'Separate CSV files (.csv)' },
  { value: 'sheets', label: 'Sheets in one workbook (.xlsx)' },
];

// Formatted parts are built this many at a time, so a split into thousands of
// files neither holds them all in the worker nor runs into its time limit.
const BATCH = 250;

/** A formatted copy keeps the header where it was; everything else starts at A1. */
function layoutOf(sheet: SheetData, xlsx: boolean): SheetLayout {
  const o = xlsx && !sheet.stack && hasFormatting(sheet) ? sheet.origin : undefined;
  return { headerRow: o?.headerRow ?? 1, firstCol: o?.firstCol ?? 0, headers: sheet.headers };
}

/** One sheet in one file. */
export async function buildSheet(sheet: SheetData, format: ExportFormat, base: string): Promise<Delivery> {
  const { blob, ext, warnings } = await serializeRows(sheet, format);
  const name = `${base}.${ext}`;
  return { name, blob, warnings, files: [{ name, blob, sheets: [layoutOf(sheet, format === 'xlsx')] }] };
}

/** Several sheets in one .xlsx. `whole` keeps blank rows and filters as they were.
 *  Both writers make the sheet names legal and unique. */
export async function buildBook(sheets: SheetData[], base: string, whole = false): Promise<Delivery> {
  const name = `${base}.xlsx`;
  let blob: Blob;
  let warnings: string[] = [];
  if (sheets.some(hasFormatting)) {
    const styled = await serializeStyled([sheets.map((s) => (whole ? planWhole(s) : planRows(s)))]);
    [blob] = styled.blobs;
    warnings = styled.warnings;
  } else {
    ({ blob } = await serializeWorkbook(sheets));
  }
  return { name, blob, warnings, files: [{ name, blob, sheets: sheets.map((s) => layoutOf(s, true)) }] };
}

/** A split, as a .zip of files or as one workbook. */
export async function buildSplit(parts: SplitPart[], output: SplitOutput, base: string, whole = false): Promise<Delivery> {
  if (output === 'sheets') return buildBook(parts.map((p) => p.sheet), base, whole);

  const blobs: Blob[] = [];
  const warnings = new Set<string>();
  if (output === 'xlsx' && parts.some((p) => hasFormatting(p.sheet))) {
    const plan = whole ? planWhole : planRows;
    for (let i = 0; i < parts.length; i += BATCH) {
      const built = await serializeStyled(parts.slice(i, i + BATCH).map((p) => [plan(p.sheet)]));
      blobs.push(...built.blobs);
      built.warnings.forEach((w) => warnings.add(w));
    }
  } else {
    for (const part of parts) blobs.push((await serializeSheet(part.sheet, output)).blob);
  }

  const used = new Set<string>();
  const files = parts.map((p, i): OutputFile => ({
    name: uniqueName(safe(p.key), output, used),
    blob: blobs[i],
    sheets: [layoutOf(p.sheet, output === 'xlsx')],
  }));
  const entries: ZipEntry[] = [];
  for (const f of files) entries.push({ name: f.name, data: await blobToBytes(f.blob) });
  return { name: `${base}.zip`, blob: makeZip(entries), files, warnings: [...warnings] };
}

/** Large splits are usually a wrong column. True = go ahead. */
export function confirmSize(parts: number, output: SplitOutput): boolean {
  // A workbook gets unusable well before a folder does.
  const [limit, unit] = output === 'sheets' ? [100, 'sheets in one workbook'] : [500, 'files'];
  return parts <= limit || confirm(`This will create ${parts} ${unit}. Continue?`);
}

function safe(name: string): string {
  return name.replace(/[<>:"/\\|?*]/g, '_').replace(/\s+/g, '_').slice(0, 80) || 'part';
}

/**
 * Distinct keys can sanitise to the same file name ("A/B" and "A|B" both become
 * "A_B"), and Windows treats "acme" and "ACME" as one name, so the second would
 * overwrite the first on unzipping. Suffix the repeats.
 */
function uniqueName(base: string, ext: string, used: Set<string>): string {
  let name = `${base}.${ext}`;
  for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base}_${n}.${ext}`;
  used.add(name.toLowerCase());
  return name;
}
