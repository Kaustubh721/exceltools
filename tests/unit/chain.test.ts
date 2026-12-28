// One tool's result used in the next: what was removed stays out, and what was
// changed stays changed, also in a formatted export, which copies the original cells.
import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { parseWorkbook } from '../../src/core/readbook';
import { withHeader } from '../../src/core/header';
import { buildStyledWorkbooks } from '../../src/core/styled';
import { planRows, planWhole, type SheetPlan } from '../../src/core/styleplan';
import { cleanSheet, dedupeByKeys, mergeStack, type CleanOptions } from '../../src/core/transform';
import type { SheetData } from '../../src/core/types';

function load(aoa: unknown[][]): SheetData {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(aoa), 'S');
  const buffer = XLSX.write(book, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  const [sheet] = parseWorkbook(buffer, 'in.xlsx', buffer.byteLength).sheets;
  sheet.origin!.file = new File([buffer], 'in.xlsx');
  return sheet;
}
const out = async (plan: SheetPlan): Promise<unknown[][]> => {
  const wb = XLSX.read((await buildStyledWorkbooks([[plan]])).files[0]);
  return XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 });
};
const clean = (sheet: SheetData, o: Partial<CleanOptions>): SheetData =>
  cleanSheet(sheet, { trim: false, collapseSpaces: false, caseMode: 'none', numbersFromText: false, removeBlankRows: false, removeBlankCols: false, ...o }).sheet;

describe('a result used again', () => {
  it('keeps the first round of cleaning when it is cleaned again', async () => {
    const s = clean(clean(load([['Party', 'City'], [' acme ', 'pune'], ['beta', 'delhi']]), { trim: true }), { caseMode: 'upper' });
    expect(await out(planRows(s))).toEqual([['Party', 'City'], ['ACME', 'PUNE'], ['BETA', 'DELHI']]);
    const t = clean(clean(load([['Party', 'City'], [' acme ', 'pune']]), { trim: true }), { numbersFromText: true });
    expect(await out(planRows(t))).toEqual([['Party', 'City'], ['acme', 'pune']]);
  });

  it('puts changes in the right column after blank columns were removed', async () => {
    const s = clean(clean(load([['Party', null, 'City'], ['acme', null, 'pune']]), { removeBlankCols: true }), { caseMode: 'upper' });
    expect(s.headers).toEqual(['Party', 'City']);
    expect(await out(planRows(s))).toEqual([['Party', 'City'], ['ACME', 'PUNE']]);
    const t = clean({ ...s, rows: s.rows.map((r) => [r[0], null]), headers: ['Party', 'B'] }, { removeBlankCols: true });
    expect(t.origin!.cols).toEqual([0]);
  });

  it('keeps changes on their own rows when another header row is chosen', async () => {
    const s = clean(load([['x', 'y'], ['Party', 'City'], [' acme ', 'pune'], ['beta', 'delhi']]), { trim: true });
    expect(await out(planRows(withHeader(s, 1)))).toEqual([['x', 'y'], ['Party', 'City'], ['acme', 'pune'], ['beta', 'delhi']]);
  });

  it('does not export the old header of a merged table given another one', () => {
    const merged = mergeStack([{ source: 'a', sheet: load([['x', 'y'], ['Party', 'City'], ['acme', 'pune']]) }], false);
    const s = withHeader(merged, 1);
    expect(planRows(s)).toMatchObject({ kind: 'plain', headers: ['Party', 'City'], rows: [['acme', 'pune']] });
  });

  it('never brings removed rows back in a whole-sheet export', async () => {
    const { sheet } = dedupeByKeys(load([['Party'], ['acme'], ['acme'], ['beta']]), [0], 'first');
    const kept: SheetData = { ...sheet, trail: { files: [], stages: [] } };
    expect(await out(planWhole(kept))).toEqual([['Party'], ['acme'], ['beta']]);
  });
});
