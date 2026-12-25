import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildBase, type TableSetup } from '../../src/core/prepare';
import { keepSetup, matchTables, readSavedQuery, refit, savedQueries, type SavedQuery } from '../../src/core/savedquery';
import { withHeader } from '../../src/core/header';
import type { CellValue, SheetData } from '../../src/core/types';

const sheet = (headers: string[], ...rows: CellValue[][]): SheetData => ({ name: 'S', headers, rows, totalRows: rows.length });
const setup = (name: string, from: string[], more: Partial<TableSetup> = {}): TableSetup => ({ name, from, names: from, types: from.map(() => 'auto' as const), steps: [], ...more });

describe('what is kept of a table', () => {
  it('leaves types to be found again, except those chosen and the order of dates', () => {
    const t = buildBase('t', sheet(['Bill Date', 'Amount', 'Code'], ['04/15/2025', '1', 'x'], ['03/04/2025', '2', 'y']));
    expect(t.types).toEqual(['mdy', 'number', 'text']);
    expect(keepSetup(t).types).toEqual(['mdy', 'auto', 'auto']);
    expect(keepSetup(buildBase('t', t.raw, { types: ['mdy', 'text', 'text'] })).types).toEqual(['mdy', 'text', 'auto']);
  });
});

describe('moving a setup onto another file', () => {
  const was = setup('bills', ['Inv', 'Vendor', 'Amount'], {
    names: ['Invoice', 'Vendor', 'Amount'],
    types: ['text', 'auto', 'number'],
    steps: [{ do: 'tidy' }, { do: 'fill', col: 0 }, { do: 'replace', col: 2, from: 'N/A', to: '' }, { do: 'dedupe', cols: [0, 2] }],
  });

  it('follows columns by name, whatever their order or capitals', () => {
    expect(refit(was, ['Amount', 'Branch', ' INV', 'Vendor'])).toEqual({
      names: ['Amount', 'Branch', 'Invoice', 'Vendor'],
      types: ['number', 'auto', 'text', 'auto'],
      steps: [{ do: 'tidy' }, { do: 'fill', col: 2 }, { do: 'replace', col: 0, from: 'N/A', to: '' }, { do: 'dedupe', cols: [2, 0] }],
      notes: [],
      info: ['New since the query was saved: "Branch".'],
    });
  });

  it('leaves out a step whose column has gone, whole, and says so', () => {
    const r = refit(was, ['Inv', 'Vendor']);
    // Repeats by invoice alone would remove rows that the saved step kept.
    expect(r.steps).toEqual([{ do: 'tidy' }, { do: 'fill', col: 0 }]);
    expect(r.notes).toEqual([
      'This file has no "Amount", which it had when the query was saved.',
      'Saved cleaning step 3 was left out, because it uses "Amount". Add it again on another column if you still need it.',
      'Saved cleaning step 4 was left out, because it uses "Amount". Add it again on another column if you still need it.',
    ]);
  });
});

describe('finding which file is which', () => {
  const bills = setup('bills', ['Inv', 'Vendor', 'Amount']);
  const vendors = setup('vendors', ['Vendor', 'City']);

  it('goes by columns, finds the header row, and passes over a notes tab', () => {
    const may = sheet(['ABC Ltd', 'B', 'C'], ['Amount', 'Vendor', 'Inv'], [1, 'x', 'I1']);
    const { matches, unsure } = matchTables(
      [{ sheet: sheet(['Remark'], ['ok']), label: 'notes' }, { sheet: may, label: 'may' }, { sheet: sheet(['City', 'Vendor'], ['Goa', 'x']), label: 'x' }],
      [vendors, bills],
    );
    expect(unsure).toEqual([]);
    expect(matches.map((m) => [m.sheet, m.setup.name, m.header]).sort()).toEqual([[1, 'bills', 1], [2, 'vendors', 0]]);
    expect(withHeader(may, 1).headers).toEqual(['Amount', 'Vendor', 'Inv']);
  });

  it('separates tables with the same columns by file name, and otherwise says it is unsure', () => {
    const [sales, purchases] = [setup('sales', ['Inv', 'Amount']), setup('purchases', ['Inv', 'Amount'])];
    const file = (label: string) => ({ sheet: sheet(['Inv', 'Amount'], ['1', 2]), label });
    const named = matchTables([file('May Purchases.xlsx'), file('May Sales.xlsx')], [sales, purchases]);
    expect(named.matches.map((m) => [m.sheet, m.setup.name]).sort()).toEqual([[0, 'purchases'], [1, 'sales']]);
    expect(named.unsure).toEqual([]);
    expect(matchTables([file('a.xlsx'), file('b.xlsx')], [sales, purchases]).unsure[0]).toContain('do not settle it');
    expect(matchTables([file('a.xlsx'), file('b.xlsx')], [sales]).unsure).toHaveLength(1);
  });
});

describe('keeping a query', () => {
  let store: Record<string, string>;
  beforeEach(() => {
    store = {};
    vi.stubGlobal('localStorage', { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => void (store[k] = v) });
  });
  afterEach(() => void vi.unstubAllGlobals());

  const q: SavedQuery = {
    name: 'Q', savedAt: 1, sql: 'SELECT 1', controls: [{ column: 'a', against: { figure: 5 } }],
    tables: [{ ...setup('bills', ['Inv']), left: ['Note'] }],
    made: [{ ...setup('m', ['x']), sql: 'SELECT Inv x FROM bills', reads: ['bills'] }],
  };

  it('comes back as it was', () => {
    savedQueries.save(q);
    expect(savedQueries.load()).toEqual([q]);
    savedQueries.remove('Q');
    expect(savedQueries.load()).toEqual([]);
  });

  it('is dropped whole when any table in it is damaged', () => {
    expect(readSavedQuery({ ...q, tables: [{ ...q.tables[0], steps: [{ do: 'fill', col: 7 }] }] })).toBeNull();
    expect(readSavedQuery({ ...q, made: [{ ...q.made[0], sql: 5 }] })).toBeNull();
    expect(readSavedQuery({ ...q, sql: undefined })).toBeNull();
    expect(readSavedQuery(null)).toBeNull();
    expect(readSavedQuery({ ...q, controls: [{ column: 1 }] })?.controls).toEqual([]);
  });
});
