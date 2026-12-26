import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { withHeader } from '../../src/core/header';
import { parseWorkbook } from '../../src/core/readbook';
import { buildDefaultSpec, pickColumns } from '../../src/core/source';
import { healthChecks, seriesIn, type Outcome } from '../../src/core/health';
import { buildBase, runSteps } from '../../src/core/prepare';
import type { CellValue, SheetData } from '../../src/core/types';

const make = (headers: string[], rows: CellValue[][]): SheetData => ({ name: 'S', headers, rows, totalRows: rows.length, fileRows: rows.map((_, i) => i + 2) });
const check = (s: SheetData, today = '2025-06-30'): Record<string, Outcome> => Object.fromEntries([...healthChecks(buildBase('t', s).sheet, { today })].map((o) => [o.id, o]));
const why = (o: Outcome): string[] => o.detail!.rows.map((r) => `${r[0]}: ${r[1]}`);

/** A purchase register with nothing wrong in it. */
const register = (n = 60): CellValue[][] =>
  Array.from({ length: n }, (_, i) => [`PV/25-26/${String(i + 1).padStart(3, '0')}`, `2025-0${4 + (i % 3)}-${String(1 + (i % 28)).padStart(2, '0')}`, `V${100 + (i % 7)}`, `Vendor ${String.fromCharCode(65 + (i % 7))}`, `B-${i * 37}`, 1000 + ((i * 7919) % 9000), 'Repairs']);
const HEADS = ['Voucher No', 'Posting Date', 'Vendor Code', 'Vendor Name', 'Bill No', 'Amount', 'Narration'];

describe('health check', () => {
  it('finds nothing in a clean register, and says what it looked at', () => {
    const o = check(make(HEADS, register()));
    expect(Object.entries(o).map(([k, v]) => [k, v.state])).toEqual(['extra', 'repeats', 'references', 'gaps', 'blanks', 'dates', 'amounts', 'spelling'].map((k) => [k, 'clear']));
    expect(o.gaps.text).toBe('Voucher No from PV/25-26/001 to PV/25-26/060');
  });

  it('finds an entry made twice under a new number, with rows as in the file', () => {
    const rows = register();
    rows[20] = ['PV/25-26/021', ...rows[4].slice(1)];
    const o = check(make(HEADS, rows));
    expect(o.repeats.text).toBe('1 row is the same as an earlier row in every column except Voucher No.');
    expect(why(o.repeats)).toEqual(['6: Same as row 22', '22: Same as row 6']);
    expect(o.repeats.detail!.headers.slice(0, 3)).toEqual(['Row in File', 'Reason', 'Voucher No']);
    // Two entries may both be right, so nothing offers to delete one.
    expect(o.repeats.steps).toEqual([]);
    // Said once, not again under the bill number.
    expect(o.references.state).toBe('clear');
  });

  it('offers to remove a row only when it is repeated in full, and the step does it', () => {
    const s = make(['Party', 'Bill Date', 'Amount'], [['A', '2025-04-01', 5], ['B', '2025-04-02', 7], ['a ', '2025-04-01', 5], ['C', '2025-04-03', 5]]);
    const o = check(s).repeats;
    expect(why(o)).toEqual(['2: Same as row 4', '4: Same as row 2']);
    expect(runSteps(s, o.steps).sheet.rows.length).toBe(3);
  });

  it('finds one bill booked twice, however it was typed', () => {
    const rows = register();
    rows[30] = ['PV/25-26/031', '2025-05-09', rows[2][2], rows[2][3], 'b 74', 4321, 'Other'];
    const o = check(make(HEADS, rows));
    expect(why(o.references)).toEqual(['4: Same Bill No as row 32', '32: Same Bill No as row 4']);
  });

  it('lets two vendors share a bill number, but not one vendor', () => {
    const rows = register(70).map((r, i) => [...r.slice(0, 4), String(1 + Math.floor(i / 7)), ...r.slice(5)]);
    expect(check(make(HEADS, rows)).references.state).toBe('clear');
    rows[69][4] = '1'; // Vendor G's bill 1 is in row 8
    expect(why(check(make(HEADS, rows)).references)).toEqual(['8: Same Bill No and Vendor Code as row 71', '71: Same Bill No and Vendor Code as row 8']);
  });

  it('finds a total at the foot that is not called one, and the step takes it out', () => {
    const rows = register();
    const sum = (r: CellValue[][]): number => r.reduce((n, x) => n + Number(x[5]), 0);
    const foot = (n: number): CellValue[] => [null, null, null, null, null, n, null];
    const s = make(HEADS, [...rows, foot(sum(rows))]);
    const o = check(s).extra;
    expect(why(o)).toEqual(['62: Amount is the total of the rows above']);
    expect(runSteps(s, o.steps).sheet.rows).toHaveLength(60);
    // Subtotals, then the total of all.
    const parts = make(HEADS, [...rows.slice(0, 20), foot(sum(rows.slice(0, 20))), ...rows.slice(20), foot(sum(rows.slice(20))), foot(sum(rows))]);
    expect(why(check(parts).extra).map((w) => w.split(':')[0])).toEqual(['22', '63', '64']);
    // A lone figure that adds up to nothing is a row with blanks, not a total.
    expect(check(make(HEADS, [...rows, foot(123)])).extra.state).toBe('clear');
  });

  it('lists the numbers missing from a series', () => {
    const rows = register().filter((_, i) => ![9, 10, 40].includes(i));
    const o = check(make(HEADS, rows)).gaps;
    expect([o.state, o.count]).toEqual(['look', '3 numbers']);
    expect(o.text).toMatch(/^Voucher No from PV\/25-26\/001 to PV\/25-26\/060 has 3 numbers missing\./);
    expect(o.detail!.rows).toEqual([['Voucher No', 'PV/25-26/010', 'PV/25-26/011', 2], ['Voucher No', 'PV/25-26/041', 'PV/25-26/041', 1]]);
  });

  it('sees total rows and repeated headings, and keeps them out of the other checks', () => {
    const rows = register();
    rows.splice(30, 0, [...HEADS]);
    rows.push(['Grand Total', null, null, null, null, 999999999, null]);
    const s = make(HEADS, rows);
    const o = check(s);
    expect(o.extra.text).toBe('1 row holds a total or a balance, so adding up the column would count it too. 1 row repeats the column headings.');
    expect(why(o.extra)).toEqual(['63: Voucher No is "Grand Total"', '32: The column headings again']);
    expect(['repeats', 'references', 'blanks', 'spelling'].map((k) => o[k].state)).toEqual(Array(4).fill('clear'));
    expect(o.amounts).toMatchObject({ state: 'skipped', text: 'Amount is held as text' });
    expect(runSteps(s, o.extra.steps).sheet.rows.length).toBe(60);
    // Taking them out lets the amounts be read as figures.
    expect(check(runSteps(s, o.extra.steps).sheet).extra.state).toBe('clear');
  });

  it('does not take an item called "Total station" for a total', () => {
    const rows = register().map((r) => [...r]);
    rows[3][6] = 'Total station on hire';
    expect(check(make(HEADS, rows)).extra.state).toBe('clear');
  });

  it('finds blanks, dates and figures unlike the rest of their column', () => {
    const rows = register();
    rows[1][2] = null;
    rows[5][1] = '2052-04-06';
    rows[6][1] = '2025-07-15';
    rows[7][5] = -500;
    rows[8][5] = 0;
    rows[9][5] = 4_500_000;
    const o = check(make(HEADS, rows));
    expect(o.blanks.text).toBe('Filled on nearly every row, but blank on some: Vendor Code (1).');
    expect(why(o.blanks)).toEqual(['3: Vendor Code is blank']);
    expect(why(o.dates)).toEqual(['7: Posting Date is 06 Apr 2052, while the rest run from 01 Apr 2025 to 15 Jul 2025', '8: Posting Date is 15 Jul 2025, which is after today']);
    expect(why(o.amounts)).toEqual(['9: Amount is negative', '10: Amount is zero', expect.stringMatching(/^11: Amount is 4,500,000, while the next largest is 9,/)]);
    expect(o.amounts.text).toBe('Unlike the rest of the column: Amount (1 negative, 1 zero, 1 far larger than the rest).');
  });

  it('leaves due dates in the future alone, and wide spreads of amounts', () => {
    const rows = Array.from({ length: 40 }, (_, i) => [`A${i}`, `2025-08-${String(1 + (i % 28)).padStart(2, '0')}`, 10 ** (i % 7)]);
    const o = check(make(['Item', 'Due Date', 'Amount'], rows));
    expect([o.dates.state, o.amounts.state]).toEqual(['clear', 'clear']);
  });

  it('finds one name written in several ways, and says how they differ', () => {
    const names = ['Acme Pvt. Ltd', 'Acme Pvt. Ltd', 'ACME PVT. LTD', 'M/s Acme Private Limited', 'Beta', 'Beta ', 'Plot 1-23', 'Plot 12-3'];
    const o = check(make(['Vendor Name', 'City'], names.map((n) => [n, 'Pune']))).spelling;
    expect(o.count).toBe('2 names');
    expect(o.detail!.rows).toEqual([
      ['Vendor Name', 'Acme Pvt. Ltd', 2, 'ACME PVT. LTD', 1, 'Capitals'],
      ['Vendor Name', 'Acme Pvt. Ltd', 2, 'M/s Acme Private Limited', 1, 'Punctuation or short form'],
      ['Vendor Name', 'Beta', 1, 'Beta ', 1, 'Spaces'],
    ]);
    expect(o.steps).toEqual([{ do: 'tidy' }]);
  });

  it('says what it could not check, rather than passing it', () => {
    const o = check(make(['City', 'Colour'], [['Pune', 'Red'], ['Goa', 'Blue']]));
    expect(['references', 'gaps', 'blanks', 'dates', 'amounts'].map((k) => o[k].state)).toEqual(Array(5).fill('skipped'));
    expect(o.dates.text).toBe('no date columns');
    expect([...healthChecks(make(['A'], []))]).toEqual([]);
  });
});

describe('number series', () => {
  const run = (from: number, to: number, f: (n: number) => CellValue): CellValue[] => Array.from({ length: to - from + 1 }, (_, i) => f(from + i));
  it('finds the counter wherever it stands, and keeps separate series apart', () => {
    expect(seriesIn(run(1, 30, (n) => `${n}/25-26`)).map((s) => [s.numbers.length, s.write(5)])).toEqual([[30, '5/25-26']]);
    const two = seriesIn([...run(5100000001, 5100000020, String), ...run(1900000001, 1900000020, String)]);
    expect(two.map((s) => s.numbers.length)).toEqual([20, 20]);
    expect(seriesIn([...run(1, 20, (n) => `MUM-${n}`), ...run(1, 20, (n) => `PUN-${n}`)]).length).toBe(2);
  });
  it('is not fooled by numbers that are not a series', () => {
    expect(seriesIn(run(1, 40, (n) => n * 7919))).toEqual([]);
    expect(seriesIn(run(1, 40, (n) => n / 2 + 0.25))).toEqual([]);
  });
});

describe('row numbers', () => {
  const csv = (t: string) => parseWorkbook(new TextEncoder().encode(t).buffer as ArrayBuffer, 'a.csv', 1).sheets[0];
  it('are the ones Excel shows, past blank lines, title lines and cleaning', () => {
    expect(csv('A,B\n1,2\n3,4\n').fileRows).toEqual([2, 3]);
    const s = csv('Report\n\nA,B\n1,2\n\n3,4\n5,6\n');
    expect(s.fileRows).toEqual([3, 4, 6, 7]);
    const t = buildBase('t', withHeader(s, 1), { steps: [{ do: 'rows', keep: false, col: 0, test: 'is', value: '3' }] });
    expect(t.sheet.fileRows).toEqual([4, 7]);
  });
  it('hold for a plain workbook and for an Excel Table lower down the sheet', () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['A'], [1], [], [2]]), 'S');
    expect(parseWorkbook(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }), 'a.xlsx', 1).sheets[0].fileRows).toEqual([2, 4]);
    const def = { name: 'T', sheetName: 'S', ref: 'C4:C6', columns: ['A'], grid: [['A'], [1], [2]] };
    expect(pickColumns(def, buildDefaultSpec(def)).fileRows).toEqual([5, 6]);
  });
});
