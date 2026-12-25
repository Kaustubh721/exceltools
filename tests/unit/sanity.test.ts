import { describe, it, expect } from 'vitest';
import { buildBase } from '../../src/core/prepare';
import { checkResult, limitOf, tablesInSql, type Control } from '../../src/core/sanity';
import type { CellValue } from '../../src/core/types';

const table = (name: string, headers: string[], rows: CellValue[][]) => buildBase(name, { name, headers, rows, totalRows: rows.length });
const bills = table('bills', ['Inv', 'Vendor', 'Amount'], [['A1', 'Acme', 100.25], ['A2', 'Beta', 200], ['A3', 'Acme', 300]]);
const vendors = table('vendors', ['Vendor', 'City'], [['Acme', 'Pune'], ['Acme', 'Delhi'], ['Beta', 'Goa']]);
const look = (headers: string[], rows: CellValue[][], bases = [bills], controls: Control[] = [], limit?: number) =>
  checkResult({ headers, rows }, bases, controls, limit).map((f) => `${f.state}: ${f.text}`);

describe('checking a result against its tables', () => {
  it('ties a summary to the base total, whatever the column is called', () => {
    for (const h of ['Amount', 'sum(Amount)', 'total_amount', 'Amount Sum', 'x']) {
      expect(look(['Vendor', h], [['Acme', 400.25], ['Beta', 200]])).toEqual([`ok: "${h}" comes to 600.25 and agrees with bills "Amount".`]);
    }
  });

  it('catches a join that repeats rows', () => {
    // Acme is in the vendor list twice, so its bills count twice. No error is raised.
    const joined: CellValue[][] = [['A1', 100.25, 'Pune'], ['A1', 100.25, 'Delhi'], ['A2', 200, 'Goa'], ['A3', 300, 'Pune'], ['A3', 300, 'Delhi']];
    const out = look(['Inv', 'Amount', 'City'], joined, [bills, vendors]);
    expect(out[0]).toContain('look: "Amount" comes to 1,000.5. bills has 600.25, a difference of 400.25.');
    expect(out[1]).toContain('look: The result has 5 rows, more than any table it uses');
  });

  it('states what a filter left out, without calling it wrong', () => {
    expect(look(['Inv', 'Amount'], [['A2', 200]])).toEqual([
      'info: "Amount" comes to 200. bills has 600.25, a difference of -400.25. That is right if you left rows out on purpose. If not, a filter or a join has dropped some.',
    ]);
  });

  it('leaves out a total row, and never compares an average', () => {
    const out = look(['Vendor', 'Amount', 'avg_amount'], [['Acme', 400.25, 200.13], ['Beta', 200, 200], ['Total', 600.25, 200.08]]);
    expect(out).toHaveLength(2);
    expect(out[0]).toContain('info: The last row is a total');
    expect(out[1]).toContain('ok: "Amount" comes to 600.25');
  });

  it('allows for rounding to paise but nothing more', () => {
    expect(look(['Vendor', 'Amount'], [['Acme', 400.25], ['Beta', 200.01]])[0]).toContain('agrees with bills "Amount", apart from rounding');
    expect(look(['Vendor', 'Amount'], [['Acme', 400.25], ['Beta', 201]])[0]).toMatch(/^look/);
  });

  it('notices blanks that a failed match left, text figures, inf and repeats', () => {
    const out = look(['Inv', 'City', 'Rate', 'Fee'], [['A1', null, 'inf', '1,000'], ['A2', 'Goa', 1, '2,000'], ['A2', 'Goa', 1, '2,000']], [bills, vendors]);
    expect(out[0]).toContain('look: "City" is blank in 1 row here, but in 0 of the table');
    expect(out.join('\n')).toContain('"Rate" has 1 value that came from dividing by zero');
    expect(out.join('\n')).toContain('"Fee" holds figures stored as text');
    expect(out.join('\n')).toContain('1 row repeats another row exactly');
  });

  it('runs the checks the user added, and says when one cannot run', () => {
    const rows: CellValue[][] = [['Acme', 400.25], ['Beta', 200]];
    const own = (c: Control) => look(['Vendor', 'Net'], rows, [bills], [c])[0];
    expect(own({ column: 'Net', against: { figure: 600.25 } })).toMatch(/^ok: Your check/);
    expect(own({ column: 'Net', against: { figure: 650 } })).toContain('look: Your check: "Net" comes to 600.25, not the figure you gave, 650. The difference is -49.75.');
    expect(own({ column: 'Net', against: { table: 'bills', column: 'Amount' } })).toMatch(/^ok/);
    expect(own({ column: 'Gone', against: { figure: 1 } })).toContain('no column "Gone" now');
    expect(own({ column: 'Net', against: { table: 'old', column: 'Amount' } })).toContain('could not run');
  });

  it('says when a LIMIT cut the answer short', () => {
    const out = look(['Inv', 'Amount'], [['A1', 100.25], ['A2', 200]], [bills], [], 2);
    expect(out).toHaveLength(1);
    expect(out[0]).toContain('stops at 2 rows');
    expect(look(['Inv', 'Amount'], [['A1', 600.25]], [bills], [], 100)[0]).toMatch(/^ok/);
  });
});

describe('reading a query', () => {
  it('finds the tables it names', () => {
    expect(tablesInSql(`SELECT 'old_bills' FROM Bills b JOIN "vendors" -- gl\n`, ['bills', 'vendors', 'gl', 'old_bills', 'bill'])).toEqual(['bills', 'vendors']);
  });
  it('finds the limit on the whole query only', () => {
    expect(limitOf('SELECT * FROM t LIMIT 100;')).toBe(100);
    expect(limitOf('SELECT * FROM (SELECT * FROM t LIMIT 5) x')).toBeUndefined();
  });
});
