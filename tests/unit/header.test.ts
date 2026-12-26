import { describe, it, expect } from 'vitest';
import { guessHeader, withHeader, headerCandidates, headerChoices, headerIndex } from '../../src/core/header';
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

describe('headings in two rows', () => {
  const gstr = () =>
    sheet([
      ['Goods and Services Tax - GSTR-2B', null, null, null, null, null],
      ['GSTIN of supplier', 'Invoice Details', null, 'Taxable Value', 'Tax Amount', null],
      [null, 'Invoice number', 'Invoice Date', null, 'Central Tax', 'State Tax'],
      ['27AABCI1000Q1Z5', '001', '01/04/2025', 1000, 90, 90],
      ['27AABCI1001Q1Z5', '002', '02/04/2025', 2000, 180, 180],
    ]);
  it('reads GSTR-2B with one full set of names, and no heading as a row of data', () => {
    const s = gstr();
    expect(guessHeader(s)).toBe(2);
    const h = withHeader(s, 2);
    expect(h.headers).toEqual(['GSTIN of supplier', 'Invoice number', 'Invoice Date', 'Taxable Value', 'Central Tax', 'State Tax']);
    expect(h.rows).toHaveLength(2);
    expect(headerCandidates(s)[2]).toEqual(h.headers);
  });
  it('puts the group in front of a name that would come twice', () => {
    const s = sheet([['Party', 'Import', null, 'Export', null], [null, 'Value', 'Tax', 'Value', 'Tax'], ['A', 1, 2, 3, 4]]);
    expect(withHeader(s, guessHeader(s)).headers).toEqual(['Party', 'Import Value', 'Import Tax', 'Export Value', 'Export Tax']);
  });
  it('does not take data for the second row of a heading', () => {
    const s = sheet([['Vendor', 'City', 'State', null, null], ['Acme', null, null, 'Pune', 'MH'], ['Beta', 'x', 'y', 'z', 'w']]);
    expect(guessHeader(s)).toBe(0);
    const gap = sheet([['Vendor', null, 'City', 'State', 'Amount'], ['Acme', 'x', 'Pune', 'MH', null], ['Beta', 'y', 'Goa', 'GA', 5]]);
    expect(withHeader(gap, guessHeader(gap)).headers).toEqual(['Vendor', 'B', 'City', 'State', 'Amount']);
    expect(headerCandidates(gap)[1][0]).toBe('Acme');
  });
});
