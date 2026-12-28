import { describe, expect, it } from 'vitest';
import { claim, nameTables, pyName, sqlName } from '../../src/core/tablename';

const F = 'By Product Sales.xlsx';

describe('table names', () => {
  it('takes the sheet name, and the file name as well where the sheet says nothing', () => {
    const from = [{ file: F, sheet: 'Sheet3' }, { file: F, sheet: 'GLs' }, { file: F, sheet: 'Period Filtered' }];
    expect(nameTables(from, sqlName)).toEqual(['by_product_sales_sheet3', 'gls', 'period_filtered']);
    expect(nameTables(from, pyName)).toEqual(['by_product_sales_sheet3', 'gls', 'period_filtered']);
  });

  it('takes the file name when the file has one sheet', () => {
    expect(nameTables([{ file: 'bills.csv' }, { file: 'Rates w.e.f. 1.4.25.xlsx' }], sqlName)).toEqual(['bills', 'rates_w_e_f_1_4_25']);
  });

  it('puts the file in front when two files have the same sheet', () => {
    const from = [{ file: 'April.xlsx', sheet: 'GLs' }, { file: 'May.xlsx', sheet: 'GLs' }, { file: 'May.xlsx', sheet: 'Notes' }];
    expect(nameTables(from, sqlName)).toEqual(['april_gls', 'may_gls', 'notes']);
    // Also when the other one is registered already, and a number as the last resort.
    expect(nameTables([{ file: 'May.xlsx', sheet: 'GLs' }], sqlName, ['gls'])).toEqual(['may_gls']);
    expect(nameTables([{ file: 'May.xlsx', sheet: 'GLs' }], sqlName, ['gls', 'may_gls'])).toEqual(['may_gls_2']);
  });

  it('never lets a long file name push the sheet out', () => {
    const file = 'Purchase register for the financial year ended 31 March 2025 final version.xlsx';
    const names = nameTables([{ file, sheet: 'Sheet1' }, { file, sheet: 'Sheet2' }], pyName);
    expect(names.map((n) => n.slice(-7))).toEqual(['_sheet1', '_sheet2']);
    expect(Math.max(...names.map((n) => n.length))).toBeLessThanOrEqual(50);
  });

  it('keeps a name a saved query settled, and names the others round it', () => {
    expect(nameTables([{ file: F, sheet: 'GLs' }, { file: F, sheet: 'Sales' }], sqlName, [], [undefined, 'gls'])).toEqual(['by_product_sales_gls', 'gls']);
  });

  it('names an Excel Table by its own name, or its sheet if that is "Table1"', () => {
    const from = [{ file: F, sheet: 'GLs', table: 'Table1' }, { file: F, sheet: 'GLs', table: 'Vendors' }];
    expect(nameTables(from, sqlName)).toEqual(['gls', 'vendors']);
    expect(nameTables([from[0], { ...from[0], table: 'Table2' }], sqlName)).toEqual(['by_product_sales_table1', 'by_product_sales_table2']);
  });

  it('gives a name the language takes, and leaves a good one alone', () => {
    expect(sqlName('Order')).toBe('order_table');
    expect(sqlName('2B recon')).toBe('t_2b_recon');
    expect(sqlName('Rs. Lakhs')).toBe('rs_lakhs');
    expect(sqlName('\u0935\u093f\u0915\u094d\u0930\u0940')).toBe('sheet');
    for (const n of ['order_table', 'gls_2', 't_2b_recon', 'by_product_sales_gls']) expect([sqlName(n), pyName(n)]).toEqual([n, n]);
    expect(claim('gls', new Set(['gls', 'gls_2']))).toBe('gls_3');
  });
});
