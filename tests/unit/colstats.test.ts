import { describe, expect, it } from 'vitest';
import { columnStats, gatherDates, typeClash } from '../../src/core/colstats';
import type { CellValue, ColumnKind, SheetData } from '../../src/core/types';

const col = (header: string, kind: ColumnKind, ...values: CellValue[]): SheetData => ({ name: 'S', headers: [header], types: [kind], rows: values.map((v) => [v]), totalRows: values.length });

describe('figures for a column', () => {
  it('counts, ranges and adds amounts, without drift', () => {
    const c = columnStats(col('Amount', 'number', 0.1, 0.2, null, -5, 0.3, 0.1), 0);
    expect(c).toEqual({ kind: 'number', filled: 5, blank: 1, unique: 4, min: -5, max: 0.3, measure: true, total: -4.3, top: null });
  });

  it('does not add up references, however numeric', () => {
    const c = columnStats(col('Invoice No', 'number', 10, 9, 9), 0);
    expect([c.min, c.max, c.total]).toEqual([9, 10, null]);
  });

  it('gives a range for a number series held as text, by size and not spelling', () => {
    const c = columnStats(col('Doc', 'text', '1000', '0099', '12345678901234567891', '12345678901234567890'), 0);
    expect([c.min, c.max]).toEqual(['0099', '12345678901234567891']);
    expect(columnStats(col('Vendor', 'text', 'B', 'A', 'B'), 0)).toMatchObject({ min: null, max: null, top: { value: 'B', count: 2 } });
  });

  it('handles dates, and a column with nothing in it', () => {
    expect(columnStats(col('D', 'date', '2025-04-15', '2025-04-01'), 0)).toMatchObject({ min: '2025-04-01', max: '2025-04-15', total: null, top: null });
    expect(columnStats(col('Amount', 'number', null, null), 0)).toEqual({ kind: 'number', filled: 0, blank: 2, unique: 0, min: null, max: null, measure: true, total: null, top: null });
  });
});

describe('what is said about columns', () => {
  it('finds the same column read as another type elsewhere', () => {
    const others = [{ name: 'po', sheet: col('vendor code ', 'number', 1) }];
    expect(typeClash('Vendor Code', 'text', others)).toBe('This is text here and a number in po, so matching the two tables on it will not work.');
    expect(typeClash('Vendor Code', 'number', others)).toBeNull();
    expect(typeClash('City', 'text', others)).toBeNull();
  });

  it('says once how several date columns were read', () => {
    const line = (c: string) => `"${c}" is read day first, as Excel does in your region: "01/04/2025" is 1 April 2025.`;
    expect(gatherDates([line('A'), 'other', line('B')])).toEqual(['A and B are read day first, as Excel does in your region: "01/04/2025" is 1 April 2025.', 'other']);
    expect(gatherDates(['A', 'B', 'C', 'D'].map(line))[0]).toMatch(/^4 date columns are read day first/);
  });
});
