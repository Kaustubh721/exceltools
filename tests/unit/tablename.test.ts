import { describe, expect, it } from 'vitest';
import { claim, nameTables, pyName, sqlName } from '../../src/core/tablename';

const F = 'By Product Sales.xlsx';

describe('table names', () => {
  it('puts the file and the sheet together, with a capital on each word', () => {
    const from = [{ file: F, sheet: 'Sheet3' }, { file: F, sheet: 'GLs' }, { file: 'by product sales.xlsx', sheet: 'period filtered' }];
    const names = ['By_Product_Sales_Sheet3', 'By_Product_Sales_GLs', 'By_Product_Sales_Period_Filtered'];
    expect(nameTables(from, sqlName)).toEqual(names);
    expect(nameTables(from, pyName)).toEqual(names);
  });

  it('takes the file name when the file has one sheet', () => {
    expect(nameTables([{ file: 'bills.csv' }, { file: 'Rates w.e.f. 1.4.25.xlsx' }], sqlName)).toEqual(['Bills', 'Rates_W_E_F_1_4_25']);
  });

  it('says it once when the file and the sheet have one name', () => {
    expect(nameTables([{ file: 'GL dump.xlsx', sheet: 'GL Dump' }, { file: 'GL dump.xlsx', sheet: 'Notes' }], sqlName)).toEqual(['GL_Dump', 'GL_Dump_Notes']);
  });

  it('never gives one name twice, nor two that differ only in capitals', () => {
    expect(nameTables([{ file: 'May.xlsx', sheet: 'GLs' }, { file: 'MAY.xlsx', sheet: 'GLS' }], sqlName, ['may_gls'])).toEqual(['May_GLs_2', 'MAY_GLS_3']);
  });

  it('never lets a long file name push the sheet out', () => {
    const file = 'Purchase register for the financial year ended 31 March 2025 final version.xlsx';
    const names = nameTables([{ file, sheet: 'Sheet1' }, { file, sheet: 'Sheet2' }], pyName);
    expect(names.map((n) => n.slice(-7))).toEqual(['_Sheet1', '_Sheet2']);
    expect(Math.max(...names.map((n) => n.length))).toBeLessThanOrEqual(50);
  });

  it('keeps a name a saved query settled, capitals and all', () => {
    expect(nameTables([{ file: 'April.xlsx', sheet: 'GLs' }, { file: 'April.xlsx', sheet: 'Sales' }], sqlName, [], [undefined, 'april_gls'])).toEqual(['April_GLs_2', 'april_gls']);
  });

  it('names an Excel Table by its file and its own name', () => {
    expect(nameTables([{ file: F, sheet: 'GLs', table: 'Table1' }, { file: F, sheet: 'GLs', table: 'Vendors' }], sqlName)).toEqual(['By_Product_Sales_Table1', 'By_Product_Sales_Vendors']);
  });

  it('gives a name the language takes, and leaves a good one as typed', () => {
    expect(nameTables([{ file: 'order.csv' }, { file: '2B recon.xlsx' }], sqlName)).toEqual(['Order_Table', 'T_2B_Recon']);
    expect(sqlName('Order')).toBe('Order_table');
    expect(sqlName('Rs. Lakhs')).toBe('Rs_Lakhs');
    expect(sqlName('\u0935\u093f\u0915\u094d\u0930\u0940')).toBe('sheet');
    for (const n of ['order_table', 'GLs_2', 't_2b_recon', 'By_Product_Sales_GLs']) expect([sqlName(n), pyName(n)]).toEqual([n, n]);
    expect(claim('gls', new Set(['GLs', 'gls_2']))).toBe('gls_3');
  });
});
