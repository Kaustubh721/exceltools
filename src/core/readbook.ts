// Reading a workbook into plain rows. Pure (no worker plumbing, no DOM), so the
// row bookkeeping that formatted exports depend on can be tested directly.
import * as XLSX from 'xlsx';
import { extractTables } from './tables';
import { isStyledWorkbook } from './styled';
import type { SheetData, SheetOrigin, Workbook, TableDef, CellValue } from './types';

export function parseWorkbook(buffer: ArrayBuffer, fileName: string, fileSize: number, previewRows?: number): Workbook {
  const wb = XLSX.read(buffer, { type: 'array' });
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

    const headers = Array.from({ length: width }, (_, i) => {
      const h = headerRow[i];
      return h === null || h === undefined || h === '' ? XLSX.utils.encode_col(i) : String(h);
    });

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
    return { name, headers, rows, totalRows, ...(origin && { origin }) };
  });

  const tables = extractTableDefs(wb, buffer);
  return { fileName, fileSize, sheets, tables };
}

/**
 * Which sheet row each parsed row came from. sheet_to_json skips blank rows
 * without saying which, so the row numbers are recovered from the cells: a row
 * is kept when any cell in it has a value (errors do not count). If the tally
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
    if (cell.v !== undefined && cell.v !== null && cell.t !== 'e' && cell.t !== 'z') {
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
