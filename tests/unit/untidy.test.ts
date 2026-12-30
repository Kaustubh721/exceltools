// Error cells, total rows and figures stored as text: nothing about them may go unsaid.
import { describe, it, expect } from 'vitest';
import * as XLSX from 'xlsx';
import { parseWorkbook } from '../../src/core/readbook';
import { buildEvidence } from '../../src/core/evidence';
import { errorCode, errorFinding, errorText, isError } from '../../src/core/errors';
import { withoutExtra } from '../../src/core/health';
import { leaveOut } from '../../src/core/leftout';
import { measureFile } from '../../src/core/measurefile';
import { figureNotes, figuresIn, sumFinding } from '../../src/core/pivotvalues';
import { buildBase } from '../../src/core/prepare';
import { runRecipe } from '../../src/core/recipe';
import { serializeSheetTo } from '../../src/core/serialize';
import { buildStyledWorkbooks } from '../../src/core/styled';
import { planRows } from '../../src/core/styleplan';
import { cleanSheet, dedupeByKeys, mergeStack, sourceHeaders, stackColumns } from '../../src/core/transform';
import { styledXlsx } from '../fixtures/styled';
import type { CellValue, ExportFormat, SheetData } from '../../src/core/types';

const sheet = (headers: string[], ...rows: CellValue[][]): SheetData => ({ name: 'S', headers, rows, totalRows: rows.length });
const ALL = { trim: true, collapseSpaces: true, caseMode: 'title', numbersFromText: true, removeBlankRows: true, removeBlankCols: true } as const;

/** Read a workbook whose cells are given as they are in the file. */
function read(aoa: CellValue[][], cells: Record<string, XLSX.CellObject> = {}, bookType: XLSX.BookType = 'xlsx'): SheetData {
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  Object.assign(ws, cells);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'GL');
  const buf = XLSX.write(wb, { type: 'array', bookType }) as ArrayBuffer;
  return parseWorkbook(buf, `gl.${bookType}`, buf.byteLength).sheets[0];
}
const NA: XLSX.CellObject = { t: 'e', v: 0x2a, w: '#N/A' };
const DIV: XLSX.CellObject = { t: 'e', v: 0x07, w: '#DIV/0!' };
const errors = () => read([['Party', 'Amount'], ['a', 10], ['b', 0], ['c', 7], [null, null]], { B3: NA, B5: DIV });

describe('error cells', () => {
  it('are read as what they say, from new files and old', () => {
    expect(errors().rows).toEqual([['a', 10], ['b', '#N/A'], ['c', 7], [null, '#DIV/0!']]);
    expect(read([['P', 'A'], ['b', 0]], { B2: NA }, 'biff8').rows).toEqual([['b', '#N/A']]);
  });

  it('know the ones that have no number in the file format', () => {
    expect(errorText({ v: undefined, w: '#SPILL!' })).toBe('#SPILL!');
    expect(errorText({ v: 0x17 })).toBe('#REF!');
    expect(isError('#1 supplier')).toBe(false);
    expect(errorCode('#SPILL!')).toBeUndefined();
  });

  it('are never cleaned into something else', () => {
    const r = cleanSheet(errors(), ALL);
    expect(r.sheet.rows[1][1]).toBe('#N/A');
    expect(r.numbersUnconverted).toBe(0);
  });

  it.each<ExportFormat>(['xlsx', 'csv', 'tsv', 'json'])('go out in .%s, and the finished file has every row', async (format) => {
    const s = errors();
    const { blob, ext } = serializeSheetTo(s, format);
    const buf = await blob.arrayBuffer();
    if (format === 'xlsx') expect(XLSX.read(buf).Sheets.GL.B3).toMatchObject({ t: 'e', v: 0x2a });
    else expect(new TextDecoder().decode(buf)).toContain('#N/A');
    const ev = buildEvidence({ inputs: [s], results: [s], steps: [] }, measureFile(buf, `o.${ext}`, [{ headerRow: 1, firstCol: 0, headers: s.headers }]));
    expect(ev.ok).toBe(true);
    expect(ev.tallies[0].lines.at(-1)).toMatchObject({ rows: 4 });
    expect(ev.findings).toEqual([{ label: 'Error cells', items: [{ state: 'look', text: expect.stringContaining('2 cells hold an Excel error (#N/A, #DIV/0!) in Amount (2)') }] }]);
  });

  it('leave a column of figures a column of figures, and the table says what it lost', () => {
    const t = buildBase('Gl', errors(), { keepNumbers: true });
    expect(t.types).toEqual(['text', 'number']);
    expect(t.sheet.rows.map((r) => r[1])).toEqual([10, null, 7, null]);
    expect(t.notes).toEqual(['"Amount": 2 cells hold an Excel error, such as #N/A, and are blank here. Totals leave them out.']);
    // An account number with one error in it is still a number to SQL.
    expect(buildBase('Gl', sheet(['Invoice No'], [101], ['#REF!'], [102]), { keepNumbers: true }).types).toEqual(['number']);
  });

  it('say nothing when there are none', () => expect(errorFinding([sheet(['A'], [1], ['# of seats'])])).toBeNull());
});

const TOTALS = () => ({ ...sheet(['Party', 'City', 'Amount'], ['a', 'Pune', 10], ['b', 'Goa', 20], ['Total', null, 30]), fileRows: [5, 6, 8] });

describe('total rows', () => {
  it('stay in unless told otherwise, and the checks say so', () => {
    const { sheets, removed, findings } = leaveOut([TOTALS()], false);
    expect(sheets[0].rows).toHaveLength(3);
    expect(removed).toEqual([]);
    expect(findings[0].items[0]).toMatchObject({ state: 'look', text: expect.stringContaining('1 row looks like a total') });
  });

  it('are left out of a stack, with rows and amounts accounted for', () => {
    const inputs = [TOTALS(), sheet(['Amount', 'Party', 'City'], [5, 'c', 'Pune'], [5, 'Grand Total', null])];
    const left = leaveOut(inputs, true);
    const result = mergeStack(left.sheets.map((s) => ({ source: 'f', sheet: s })), 'rows');
    const ev = buildEvidence({ inputs, results: [result], removed: left.removed, added: sourceHeaders('rows', stackColumns(inputs.map((s) => ({ source: '', sheet: s }))).headers), steps: [] }, null);
    expect(ev.ok).toBe(true);
    expect(ev.tallies[0].lines.map((l) => l.rows)).toEqual([5, -2, 3]);
    expect(ev.totals).toEqual([expect.objectContaining({ label: 'Amount', input: 70, removed: 35, output: 35, state: 'ok' })]);
  });

  it('do not take an ordinary sheet for one that has them', () => {
    const s = sheet(['Item', 'Qty', 'City'], ['Total station', 1, 'Pune'], ['Tripod', 2, 'Goa']);
    expect(withoutExtra(s)).toBe(s);
  });

  it('are left out of every file of a recipe', () => {
    const inputs = [{ source: 'apr', sheet: TOTALS() }, { source: 'may', sheet: TOTALS() }];
    const steps = { addSource: true, output: 'xlsx' as const };
    expect(runRecipe(inputs, steps).run.findings).toHaveLength(1);
    const { parts, run } = runRecipe(inputs, { ...steps, leaveTotals: true });
    expect(parts[0].sheet.rows.map((r) => r[3])).toEqual([10, 20, 10, 20]);
    expect(run.steps[0]).toBe('Left out 2 total, balance or repeated heading rows');
    expect(buildEvidence(run, null).ok).toBe(true);
  });
});

describe('where a row came from', () => {
  it('is the row number in the file, whatever was taken out before', () => {
    const cleaned = cleanSheet({ ...TOTALS(), rows: [['a', 'Pune', 10], [' ', null, null], ['b', 'Goa', 20]] }, ALL).sheet;
    expect(cleaned.fileRows).toEqual([5, 8]);
    const { sheet: once } = dedupeByKeys({ ...cleaned, rows: [['a', 'Pune', 10], ['A', 'pune', 10]] }, [], 'last');
    expect(mergeStack([{ source: 'x.xlsx#S', file: 'x.xlsx', sheet: once }], 'rows').rows).toEqual([['x.xlsx', 'S', 8, 'A', 'pune', 10]]);
  });

  it('has a name of its own in a file that was merged before', () => {
    const first = mergeStack([{ source: 'x.xlsx', sheet: TOTALS() }], 'rows');
    const again = mergeStack([{ source: 'm.xlsx', sheet: { ...first, stack: undefined } }], 'rows');
    expect(again.headers.slice(0, 4)).toEqual(['Source (2)', 'Source Sheet (2)', 'Source Row (2)', 'Source']);
    expect(buildEvidence({ inputs: [first], results: [again], added: again.headers.slice(0, 3), steps: [] }, null).ok).toBe(true);
  });

  it('is written beside the original cells, and never as a date', async () => {
    const x = styledXlsx({ gap: true });
    const s = parseWorkbook(x.slice().buffer as ArrayBuffer, 'a.xlsx', x.length).sheets[0];
    s.origin!.file = new File([x as unknown as BlobPart], 'a.xlsx');
    const reversed = { ...s, headers: [...s.headers] };
    const merged = mergeStack([{ source: 'a.xlsx', sheet: reversed }, { source: 'b.csv', sheet: sheet(['Vendor', 'Amount'], ['Z', '#N/A']) }], 'rows');
    const { files } = await buildStyledWorkbooks([[planRows(merged)]]);
    const ws = XLSX.read(files[0], { cellNF: true }).Sheets.Merged;
    const rows = XLSX.utils.sheet_to_json<CellValue[]>(ws, { header: 1 });
    expect(rows[0].slice(0, 4)).toEqual(['Source', 'Source Sheet', 'Source Row', 'Vendor']);
    expect(rows.slice(1).map((r) => r.slice(0, 3))).toEqual([['a.xlsx', 'Data', 2], ['a.xlsx', 'Data', 3], ['a.xlsx', 'Data', 4], ['a.xlsx', 'Data', 6], ['b.csv', 'S', undefined]]);
    expect(ws.C2.z ?? 'General').toBe('General');
    expect(ws.F6).toMatchObject({ t: 'e', v: 0x2a });
  });
});

describe('figures for a pivot', () => {
  const s = sheet(['Amt'], [1], ['1,000'], ['(5)'], ['n/k'], ['#N/A'], [null]);
  it('reads text that states a figure, and counts what it could not read', () => {
    const f = figuresIn(s, 0);
    expect(f).toMatchObject({ values: [1, 1000, -5, null, null, null], figures: 3, fromText: 2, unread: 1, errors: 1, examples: ['n/k'] });
    expect(figureNotes('Amt', f)).toEqual(['2 cells of Amt were stored as text and read as figures.', '1 cell of Amt is not a figure and was left out, such as "n/k".']);
  });
  it('checks the groups against the column', () => {
    expect(sumFinding('SUM of Amt', [996], [1, 1000, -5, null])).toMatchObject({ state: 'ok' });
    expect(sumFinding('SUM of Amt', [990], [1, 1000, -5, null])).toMatchObject({ state: 'look', text: expect.stringContaining('The difference is -6') });
  });
});
