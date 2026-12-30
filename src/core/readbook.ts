// Reading a workbook into plain rows. Pure (no worker plumbing, no DOM), so the
// row bookkeeping that formatted exports depend on can be tested directly.
import * as XLSX from 'xlsx';
import { extractTables } from './tables';
import { isStyledWorkbook } from './styled';
import { serialToIso } from './dates';
import { textCell } from './textcell';
import { headerNames } from './header';
import { errorText } from './errors';
import type { SheetData, SheetOrigin, Workbook, TableDef, CellValue } from './types';

export function parseWorkbook(buffer: ArrayBuffer, fileName: string, fileSize: number, previewRows?: number): Workbook {
  const asText = isTextFile(new Uint8Array(buffer), fileName);
  const wb = asText ? XLSX.read(decodeText(buffer), { type: 'string', raw: true }) : XLSX.read(buffer, { type: 'array', cellNF: true });
  const date1904 = Boolean(wb.Workbook?.WBProps?.date1904);
  for (const name of wb.SheetNames) settleCells(wb.Sheets[name], asText, date1904);
  const styled = isStyledWorkbook(new Uint8Array(buffer));
  const sheets: SheetData[] = wb.SheetNames.map((name) => {
    const ws = wb.Sheets[name];
    // array-of-arrays keeps everything positional and avoids header collisions.
    const aoa = XLSX.utils.sheet_to_json<CellValue[]>(ws, {
      header: 1,
      raw: true,
      defval: null,
      blankrows: false,
    });

    const totalRows = Math.max(0, aoa.length - (aoa.length ? 1 : 0));
    const headerRow = (aoa[0] as CellValue[] | undefined) ?? [];
    const width = aoa.reduce((m, r) => Math.max(m, r.length), 0);

    const headers = headerNames(headerRow, width);

    let dataRows = aoa.slice(1) as CellValue[][];
    if (previewRows !== undefined && dataRows.length > previewRows) {
      dataRows = dataRows.slice(0, previewRows);
    }
    // Pad short rows so every row matches header width (grid relies on this).
    const rows = dataRows.map((r) => {
      const out = r.slice(0, width) as CellValue[];
      while (out.length < width) out.push(null);
      return out;
    });

    const origin = styled ? originOf(ws, name, aoa.length, previewRows) : undefined;
    const fileRows = (origin?.rowNums ?? rowNumbers(ws, name, aoa.length))?.slice(0, rows.length);
    return { name, headers, rows, totalRows, ...(fileRows && { fileRows }), ...(origin && { origin }) };
  });

  const tables = extractTableDefs(wb, buffer);
  return { fileName, fileSize, sheets, tables };
}

/** CSV, TSV and HTML-dressed-as-.xls: cells carry no type, only characters. */
function isTextFile(b: Uint8Array, fileName: string): boolean {
  if ((b[0] === 0x50 && b[1] === 0x4b) || (b[0] === 0xd0 && b[1] === 0xcf)) return false; // zip, or old .xls
  if (/\.(csv|tsv|txt)$/i.test(fileName)) return true;
  return /<(?:table|html)\b/i.test(new TextDecoder().decode(b.subarray(0, 4096)));
}

/** UTF-8 if it is valid UTF-8, else the Windows encoding old exports use. Left to
 *  the library, a file with no byte-order mark turns "₹" into "â‚¹". */
export function decodeText(buffer: ArrayBuffer): string {
  const b = new Uint8Array(buffer);
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b);
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(b);
  } catch {
    return new TextDecoder('windows-1252').decode(b);
  }
}

/** Give each cell the value the user sees it as: dates as dates, and in text
 *  files only the numbers that are safely numbers (see textcell.ts). */
function settleCells(ws: XLSX.WorkSheet, asText: boolean, date1904: boolean): void {
  const dateFormats = new Map<string, boolean>();
  for (const ref in ws) {
    if (ref[0] === '!') continue;
    const cell = ws[ref] as XLSX.CellObject;
    if (cell.t === 'e') {
      cell.v = errorText(cell);
      cell.t = 's';
    } else if (asText) {
      if (cell.t !== 's') continue;
      const v = textCell(String(cell.v));
      if (typeof v !== 'string') cell.t = typeof v === 'number' ? 'n' : 'b';
      cell.v = v as XLSX.CellObject['v'];
    } else if (cell.t === 'n' && typeof cell.z === 'string') {
      let isDate = dateFormats.get(cell.z);
      if (isDate === undefined) dateFormats.set(cell.z, (isDate = XLSX.SSF.is_date(cell.z)));
      const iso = isDate ? serialToIso(cell.v as number, cell.z, date1904) : null;
      if (iso) {
        cell.t = 's';
        cell.v = iso;
        delete cell.z; // or it is taken for a date format waiting to be applied
      }
    }
  }
}

/** The same for a file with no formatting to keep. With no blank rows, which is
 *  nearly always, there is nothing to work out. */
function rowNumbers(ws: XLSX.WorkSheet, name: string, parsed: number): number[] | undefined {
  if (!ws['!ref'] || !parsed) return undefined;
  const { s, e } = XLSX.utils.decode_range(ws['!ref']);
  if (e.r - s.r + 1 !== parsed) return originOf(ws, name, parsed)?.rowNums;
  return Array.from({ length: parsed - 1 }, (_, i) => s.r + 2 + i);
}

/**
 * Which sheet row each parsed row came from. sheet_to_json skips blank rows
 * without saying which, so the row numbers are recovered from the cells: a row
 * is kept when any cell in it has a value. If the tally
 * disagrees with what was parsed the mapping is not trusted, and the export
 * falls back to values rather than risk dressing one row in another's data.
 */
function originOf(ws: XLSX.WorkSheet, sheetName: string, parsed: number, previewRows?: number): SheetOrigin | undefined {
  if (!ws['!ref']) return { sheetName, headerRow: 1, firstCol: 0, rowNums: [] };
  const used = XLSX.utils.decode_range(ws['!ref']);
  const present = new Set<number>();
  for (const ref in ws) {
    if (ref[0] === '!') continue;
    const cell = ws[ref] as XLSX.CellObject;
    if (cell.v !== undefined && cell.v !== null && cell.t !== 'z') {
      const { r, c } = XLSX.utils.decode_cell(ref);
      if (r >= used.s.r && r <= used.e.r && c >= used.s.c && c <= used.e.c) present.add(r + 1);
    }
  }
  if (present.size !== parsed) return undefined;
  const [headerRow = 1, ...rowNums] = [...present].sort((a, b) => a - b);
  return { sheetName, headerRow, firstCol: used.s.c, rowNums: previewRows === undefined ? rowNums : rowNums.slice(0, previewRows) };
}

// Extract native Excel Tables and slice each one's values from its range, so the
// table's own header row and cells are isolated from surrounding junk.
function extractTableDefs(wb: XLSX.WorkBook, buffer: ArrayBuffer): TableDef[] {
  const out: TableDef[] = [];
  for (const meta of extractTables(buffer)) {
    const ws = wb.Sheets[meta.sheetName];
    if (!ws) continue;
    const grid = XLSX.utils.sheet_to_json<CellValue[]>(ws, {
      header: 1,
      raw: true,
      defval: null,
      blankrows: true,
      range: meta.ref,
    });
    out.push({ name: meta.name, sheetName: meta.sheetName, ref: meta.ref, columns: meta.columns, grid });
  }
  return out;
}
