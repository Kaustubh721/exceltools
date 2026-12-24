import { describe, it, expect } from 'vitest';
import { guessHeader, withHeader, headerChoices, headerIndex } from '../../src/core/header';
import type { SheetData, CellValue } from '../../src/core/types';

const sheet = (aoa: CellValue[][]): SheetData => ({
  name: 'S',
  headers: aoa[0].map((h, i) => (h === null ? 'ABCDEF'[i] : String(h))),
  rows: aoa.slice(1),
  totalRows: aoa.length - 1,
  origin: { sheetName: 'S', headerRow: 1, firstCol: 0, rowNums: aoa.slice(1).map((_, i) => i + 3) },
});

const report = () =>
  sheet([
    ['ABC Ltd', null, null, null],
    ['Purchase register', null, null, null],
    ['Vendor', 'Invoice', 'Date', 'Amount'],
    ['Acme', 'INV-1', '2025-04-01', 100],
    ['Beta', 'INV-2', '2025-04-02', 200],
  ]);

describe('header row', () => {
  it('skips report titles', () => {
    const s = report();
    expect(guessHeader(s)).toBe(2);
    const h = withHeader(s, 2);
    expect(h.headers).toEqual(['Vendor', 'Invoice', 'Date', 'Amount']);
    expect(h.totalRows).toBe(2);
    expect(h.titleRows).toBe(2);
    expect(h.origin).toMatchObject({ headerRow: 4, rowNums: [5, 6] });
  });

  it('can be changed again, and put back', () => {
    const s = report();
    const h = withHeader(withHeader(s, 2), 1);
    expect(h.headers[0]).toBe('Purchase register');
    expect(headerIndex(h)).toBe(1);
    expect(withHeader(h, 0)).toBe(s);
  });

  it('labels the choices with the row numbers Excel shows', () => {
    expect(headerChoices(report()).map((c) => c.label).slice(0, 3)).toEqual(['Row 1: ABC Ltd', 'Row 3: Purchase register', 'Row 4: Vendor, Invoice, Date, Amount']);
  });

  it('leaves an ordinary sheet alone', () => {
    expect(guessHeader(sheet([['A', 'B', 'C'], ['x', 'y', 'z']]))).toBe(0);
    expect(guessHeader(sheet([['Note', null], ['x', 'y'], ['z', 'w']]))).toBe(0); // too narrow to be sure
    // A header with one blank cell is still the header.
    expect(guessHeader(sheet([['Vendor', null, 'City'], ['Acme', 'x', 'Pune'], ['Beta', 'y', 'Delhi']]))).toBe(0);
    expect(guessHeader(sheet([['Total', null, null], [1, 2, 3]]))).toBe(0);
  });
});
