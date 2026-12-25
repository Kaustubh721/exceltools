import { describe, it, expect } from 'vitest';
import * as XLSX from 'xlsx';
import { serialToIso, isoToSerial, readDate } from '../../src/core/dates';
import { textCell } from '../../src/core/textcell';
import { parseWorkbook } from '../../src/core/readbook';
import { serializeSheetTo } from '../../src/core/serialize';
import { splitByColumn } from '../../src/core/transform';
import { styledXlsx } from '../fixtures/styled';

const buf = (u: Uint8Array): ArrayBuffer => u.slice().buffer as ArrayBuffer;
const csv = (text: string, name = 'x.csv') => parseWorkbook(buf(new TextEncoder().encode(text)), name, text.length).sheets[0];

describe('Excel dates', () => {
  it('turns a serial into the day Excel shows', () => {
    expect(serialToIso(45658, 'dd-mmm-yyyy')).toBe('2025-01-01');
    expect(serialToIso(45658.75, 'dd/mm/yyyy hh:mm')).toBe('2025-01-01 18:00:00');
    expect(serialToIso(0.5, 'hh:mm')).toBe('12:00:00');
    expect(serialToIso(1.5, '[h]:mm')).toBe('36:00:00');
    expect(serialToIso(1, 'd')).toBe('1900-01-01');
    expect(serialToIso(0, 'd', true)).toBe('00:00:00');
    expect(serialToIso(45658 - 1462, 'd', true)).toBe('2025-01-01'); // Mac 1904 workbooks
  });

  it('goes back to the same serial, and refuses days that do not exist', () => {
    expect(isoToSerial('2025-01-01')).toEqual({ serial: 45658, hasTime: false });
    expect(isoToSerial('2025-01-01 18:00:00')).toEqual({ serial: 45658.75, hasTime: true });
    for (const bad of ['2025-02-31', '2025-13-01', '01-01-2025', 45658, null, '2025-01-01x']) expect(isoToSerial(bad)).toBeNull();
  });

  it('reads date cells as dates, splits on them, and writes them back as dates', () => {
    const x = styledXlsx();
    const sheet = parseWorkbook(buf(x), 'a.xlsx', x.length).sheets[0];
    expect(sheet.rows[0]).toEqual(['Acme', '2025-01-01', 100]);
    expect(splitByColumn(sheet, 1)[0].key).toBe('2025-01-01');
  });

  it('writes real date cells to a plain .xlsx and readable dates to CSV', async () => {
    const sheet = { name: 'S', headers: ['Date', 'Amt'], rows: [['2025-01-01', 1]], totalRows: 1 };
    const wb = XLSX.read(await serializeSheetTo(sheet, 'xlsx').blob.arrayBuffer(), { cellNF: true });
    expect(wb.Sheets.S.A2).toMatchObject({ t: 'n', v: 45658 });
    expect(XLSX.SSF.is_date(wb.Sheets.S.A2.z as string)).toBe(true);
    expect(await serializeSheetTo(sheet, 'csv').blob.text()).toContain('2025-01-01,1');
  });
});

describe('text files', () => {
  it('keeps what would be lost by turning it into a number', () => {
    for (const s of ['00123', '03-04-2025', '1234567890123456', '1.000,50', 'INV-1', '12/2025', '+919876543210x']) expect(textCell(s)).toBe(s);
    expect(textCell('="00123"')).toBe('00123');
  });

  it('reads figures however they are grouped', () => {
    expect(['100', '-5.50', '1,00,000', '(1,000)', '0.5', '0', '5%', '1.2E+3'].map(textCell)).toEqual([100, -5.5, 100000, -1000, 0.5, 0, 0.05, 1200]);
  });

  it('never moves a CSV date to another month', () => {
    const s = csv('Date,Code,Amt\n03-04-2025,00123,"1,00,000.50"\n13-04-2025,00124,5\n');
    expect(s.rows).toEqual([['03-04-2025', '00123', 100000.5], ['13-04-2025', '00124', 5]]);
  });

  it('reads rupee signs and accents from a CSV without a byte-order mark', () => {
    expect(csv('Name,Amt\nCafé ₹,1\n').rows[0][0]).toBe('Café ₹');
  });

  it('reads an older Windows-encoded CSV, a tab-separated file and a sep= line', () => {
    const latin = new Uint8Array([...'Name\nCaf'].map((c) => c.charCodeAt(0)).concat(0xe9));
    expect(parseWorkbook(buf(latin), 'x.csv', 1).sheets[0].rows[0][0]).toBe('Café');
    expect(csv('A\tB\n1\tx, y\n', 'x.tsv').rows).toEqual([[1, 'x, y']]);
    expect(csv('sep=;\nA;B\n1;2\n').rows).toEqual([[1, 2]]);
    expect(csv('A,B\n"line one\nline two",2\n').rows).toEqual([['line one\nline two', 2]]);
  });

  it('treats an HTML table saved as .xls as text too', () => {
    expect(csv('<html><table><tr><td>D</td><td>C</td></tr><tr><td>03-04-2025</td><td>00123</td></tr></table></html>', 'r.xls').rows).toEqual([['03-04-2025', '00123']]);
  });

  it('writes every digit of a large amount', async () => {
    const out = await serializeSheetTo({ name: 'S', headers: ['A'], rows: [[123456789012.34]], totalRows: 1 }, 'csv').blob.text();
    expect(out).toContain('123456789012.34');
  });
});

describe('readDate', () => {
  it('reads dates as they are written here, day first', () => {
    const iso = (t: string) => readDate(t)?.iso ?? null;
    expect(['2025-04-01', '1/4/2025', '01-04-2025', '1.4.2025', '1-Apr-2025', '01 April 25'].map(iso)).toEqual(Array(6).fill('2025-04-01'));
    expect(iso('01/04/2025 9:05')).toBe('2025-04-01 09:05:00');
    expect(iso('2025-04-01T18:30:00')).toBe('2025-04-01 18:30:00');
    expect(['31/02/2025', '4/15/2025', 'Apr-2025', '20250401', '1/4/25', '01/04/2025 25:00', ''].map(iso)).toEqual(Array(7).fill(null));
  });

  it('knows when the order is open', () => {
    expect(['2025-04-03', '03/04/2025', '15/04/2025', '3-Apr-2025'].map((t) => readDate(t)!.order)).toEqual(['clear', 'open', 'dayFirst', 'clear']);
  });
});
