import { describe, it, expect } from 'vitest';
import * as XLSX from 'xlsx';
import { unzipSync, zipSync, strToU8, strFromU8 } from 'fflate';
import { parseWorkbook } from '../../src/core/readbook';
import { buildStyledWorkbooks, isStyledWorkbook, shiftFormula } from '../../src/core/styled';
import { hasFormatting, planRows, planStack, planWhole, type SheetPlan } from '../../src/core/styleplan';
import { splitByColumn, dedupeByKeys, cleanSheet } from '../../src/core/transform';
import { styledXlsx, type StyledOpts } from '../fixtures/styled';
import type { SheetData, Workbook } from '../../src/core/types';

function load(opts: StyledOpts = {}, name = 'in.xlsx'): Workbook {
  const bytes = styledXlsx(opts);
  const wb = parseWorkbook(bytes.slice().buffer as ArrayBuffer, name, bytes.length);
  const file = new File([bytes as unknown as BlobPart], name);
  for (const s of wb.sheets) if (s.origin) s.origin.file = file;
  return wb;
}
async function build(...plans: SheetPlan[]): Promise<Record<string, string>> {
  const { files } = await buildStyledWorkbooks([plans]);
  XLSX.read(files[0]); // must at least be readable
  return Object.fromEntries(Object.entries(unzipSync(files[0])).map(([k, v]) => [k, strFromU8(v)]));
}
const SHEET1 = 'xl/worksheets/sheet1.xml';
const rowsOf = (parts: Record<string, string>): unknown[][] => {
  const wb = XLSX.read(zipSync(Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, strToU8(v)]))));
  return XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 });
};
const partFor = (sheet: SheetData, key: string): SheetData => splitByColumn(sheet, 0).find((p) => p.key === key)!.sheet;

describe('row bookkeeping', () => {
  it('records the real row of every parsed row, past margins and gaps', () => {
    const o = load({ gap: true }).sheets[0].origin!;
    expect(o).toMatchObject({ sheetName: 'Data', headerRow: 1, firstCol: 0 });
    expect(o.rowNums).toEqual([2, 3, 4, 6]);
  });
  it('gives no origin to files whose formatting cannot be read', () => {
    const csv = strToU8('a,b\n1,2');
    expect(isStyledWorkbook(csv)).toBe(false);
    const wb = parseWorkbook(csv.slice().buffer as ArrayBuffer, 'x.csv', csv.length);
    expect(hasFormatting(wb.sheets[0])).toBe(false);
    expect(planRows(wb.sheets[0]).kind).toBe('plain');
  });
});

describe('formatted split', () => {
  it('keeps styles, widths, heights, panes and date formats', async () => {
    const parts = await build(planRows(partFor(load().sheets[0], 'Beta')));
    const xml = parts[SHEET1];
    expect(parts['xl/styles.xml']).toContain('dd-mmm-yyyy');
    expect(xml).toContain('<c r="B2" s="2"><v>45659</v></c>');
    expect(xml).toMatch(/<col min="1" max="1" width="22" customWidth="1"\/>/);
    expect(xml).toMatch(/<row r="1" ht="30" customHeight="1">/);
    expect(xml).toContain('ySplit="1"');
    expect(xml).toContain('state="frozen"');
    expect(xml).toContain('<autoFilter ref="A1:C3"/>');
  });

  // Split files get sent to the party they are about.
  it('carries nothing of the other parts, in any file of the package', async () => {
    const parts = await build(planRows(partFor(load().sheets[0], 'Beta')));
    const all = Object.values(parts).join('');
    expect(all).toContain('Beta');
    expect(all).not.toContain('Acme');
    expect(all).not.toContain('Secret');
  });

  it('writes a formula as its last value', async () => {
    const parts = await build(planRows(partFor(load().sheets[0], 'Acme')));
    expect(parts[SHEET1]).not.toMatch(/<f[\s>]/);
    expect(rowsOf(parts)[1][2]).toBe(100);
  });

  it('shows rows that a filter had hidden, and drops the filter criteria', async () => {
    const sheet = load({ filtered: true }).sheets[0];
    const parts = await build(planRows(partFor(sheet, 'Beta')));
    expect(parts[SHEET1]).not.toContain('hidden');
    expect(parts[SHEET1]).not.toContain('filterColumn');
    // Kept whole, the sheet keeps its filter and what the filter hides.
    const whole = await build(planWhole(sheet));
    expect(whole[SHEET1]).toContain('hidden="1"');
    expect(whole[SHEET1]).toContain('filterColumn');
  });

  it('re-aims conditional formats, and keeps merges only where all rows survive', async () => {
    const parts = await build(planRows(partFor(load().sheets[0], 'Beta')));
    expect(parts[SHEET1]).toContain('<conditionalFormatting sqref="A2:C3">');
    expect(parts[SHEET1]).toContain('<formula>$C2&gt;150</formula>');
    expect(parts[SHEET1]).not.toContain('mergeCell');
    const whole = await build(planWhole(load().sheets[0]));
    expect(whole[SHEET1]).toContain('<mergeCell ref="A2:A3"/>');
  });

  it('shrinks a native Table to the rows it still has', async () => {
    const parts = await build(planRows(partFor(load({ table: true }).sheets[0], 'Beta')));
    expect(parts['xl/tables/table1.xml']).toContain('ref="A1:C3"');
    expect(parts['xl/tables/table1.xml']).toContain('TableStyleMedium2');
  });

  it('reads packages that prefix every element', async () => {
    const parts = await build(planRows(partFor(load({ prefixed: true }).sheets[0], 'Beta')));
    expect(parts[SHEET1]).toContain('<c r="B2" s="2">');
    expect(parts['xl/styles.xml']).toMatch(/<styleSheet xmlns="/);
  });
});

describe('formatted dedupe and clean', () => {
  it('keeps the surviving rows as they looked', async () => {
    const { sheet } = dedupeByKeys(load().sheets[0], [0], 'last');
    expect(sheet.origin!.rowNums).toEqual([4, 5]);
    expect(rowsOf(await build(planRows(sheet))).slice(1).map((r) => r[0])).toEqual(['Acme', 'Beta']);
  });
  it('writes cleaned values into the original cell style', async () => {
    const opts = { trim: true, collapseSpaces: true, caseMode: 'upper', numbersFromText: false, removeBlankRows: true, removeBlankCols: false } as const;
    const parts = await build(planRows(cleanSheet(load().sheets[0], opts).sheet));
    expect(parts['xl/sharedStrings.xml']).toContain('ACME');
    expect(parts['xl/sharedStrings.xml']).not.toContain('Acme');
    expect(parts[SHEET1]).toContain('<c r="B2" s="2">');
  });
});

describe('formatted merge', () => {
  it('stacks files with different styles, themes and column order', async () => {
    const a = load().sheets[0];
    const b = load({ reversed: true, fmt: '0.000', accent: 'AA3377' }).sheets[0];
    const parts = await build(planStack([{ source: 'a', sheet: a }, { source: 'b', sheet: b }], true));
    const rows = rowsOf(parts);
    expect(rows[0]).toEqual(['Source', 'Vendor', 'Date', 'Amount']);
    expect(rows).toHaveLength(9);
    expect(rows[5]).toEqual(['b', 'Acme', 45658, 100]);
    const styles = parts['xl/styles.xml'];
    expect(styles).toContain('dd-mmm-yyyy');
    expect(styles).toContain('0.000');
    expect(styles).toContain('rgb="FFAA3377"'); // b's theme colour, pinned
    // b's date cells must use b's format, not whatever sits at that index in a.
    const s = Number(parts[SHEET1].match(/<c r="C6" s="(\d+)"/)![1]);
    const xf = styles.match(/<cellXfs[\s\S]*<\/cellXfs>/)![0].match(/<xf\b[^>]*>/g)![s];
    const id = xf.match(/numFmtId="(\d+)"/)![1];
    expect(styles).toContain(`numFmtId="${id}" formatCode="0.000"`);
  });

  it('keeps a second column of the same name', async () => {
    const a = load().sheets[0];
    const twice = { ...a, headers: ['Vendor', 'Amount', 'Amount'] };
    const rows = rowsOf(await build(planStack([{ source: 'a', sheet: twice }], false)));
    expect(rows[1]).toEqual(['Acme', 45658, 100]);
  });

  it('takes plain inputs alongside formatted ones', async () => {
    const csv: SheetData = { name: 'c', headers: ['Vendor', 'Extra'], rows: [['R&D <x>', 5]], totalRows: 1 };
    const rows = rowsOf(await build(planStack([{ source: 'c', sheet: csv }, { source: 'a', sheet: load().sheets[0] }], false)));
    expect(rows[0]).toEqual(['Vendor', 'Extra', 'Date', 'Amount']);
    expect(rows[1]).toEqual(['R&D <x>', 5]);
  });

  it('keeps sheet and table names unique', async () => {
    const s = load({ table: true }).sheets[0];
    const parts = await build(planWhole(s), planWhole(s));
    expect(parts['xl/workbook.xml']).toContain('name="Data_2"');
    expect(parts['xl/tables/table2.xml']).toContain('displayName="tbl_2"');
  });
});

describe('shiftFormula', () => {
  const rows = { span: (a: number, b: number): [number, number] | null => (a <= 5 && b >= 5 ? [2, 2] : a === 1 && b === 1 ? [1, 1] : null) };
  const same = (c: number) => c;
  it('moves relative rows and leaves quoted text alone', () => {
    expect(shiftFormula('$C5="A5"', -3, rows, same)).toBe('$C2="A5"');
  });
  it('follows absolute references to where their row went', () => {
    expect(shiftFormula('C5>$H$1', -3, rows, same)).toBe('C2>$H$1');
    expect(shiftFormula('COUNTIF($A$2:$A$9,A5)>1', -3, rows, same)).toBe('COUNTIF($A$2:$A$2,A2)>1');
  });
  it('gives up rather than point at the wrong cell', () => {
    expect(shiftFormula('C5>$H$9', -3, rows, same)).toBeNull();
    expect(shiftFormula('C5>Rates!A1', -3, rows, same)).toBeNull();
  });
  it('does not mistake function names for cells', () => {
    expect(shiftFormula('LOG10(A5)>1', -3, rows, same)).toBe('LOG10(A2)>1');
  });
});
