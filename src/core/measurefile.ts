// The reading half of the checks (see evidence.ts). Kept apart because it needs
// the spreadsheet library, which only the worker loads.
import * as XLSX from 'xlsx';
import { measure, combine, type Measure, type SheetLayout } from './evidence';
import { errorText } from './errors';
import { jsonKeys } from './serialize';
import { decodeText } from './readbook';
import type { CellValue } from './types';

/** Open a finished file and measure what is in it. Null = a format not re-read. */
export function measureFile(buffer: ArrayBuffer, name: string, sheets: SheetLayout[]): Measure | null {
  const ext = name.split('.').pop()!.toLowerCase();
  if (ext === 'json') {
    const rows = JSON.parse(decodeText(buffer)) as Record<string, CellValue>[];
    const keys = jsonKeys(sheets[0].headers);
    return measure(rows.map((r) => keys.map((k) => r[k])), sheets[0].headers);
  }
  if (!['xlsx', 'csv', 'tsv'].includes(ext)) return null;
  const wb = ext === 'xlsx' ? XLSX.read(buffer, { type: 'array' }) : XLSX.read(decodeText(buffer), { type: 'string', raw: true });
  if (wb.SheetNames.length !== sheets.length) throw new Error(`"${name}" has ${wb.SheetNames.length} sheets, not ${sheets.length}.`);
  return combine(
    sheets.map(({ headerRow, firstCol, headers }, i) => {
      const ws = wb.Sheets[wb.SheetNames[i]];
      for (const ref in ws) {
        const cell = ws[ref] as XLSX.CellObject;
        if (ref[0] !== '!' && cell.t === 'e') Object.assign(cell, { t: 's', v: errorText(cell) });
      }
      const end = XLSX.utils.decode_range(ws['!ref'] ?? 'A1').e;
      if (end.r < headerRow) return measure([], headers);
      const range = { s: { r: headerRow, c: firstCol }, e: { r: end.r, c: Math.max(end.c, firstCol) } };
      return measure(XLSX.utils.sheet_to_json<CellValue[]>(ws, { header: 1, raw: true, defval: null, blankrows: false, range }), headers);
    }),
  );
}
