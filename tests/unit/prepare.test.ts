import { describe, it, expect } from 'vitest';
import { buildBase, readSetups, runSteps, setupOf, tableTallies, type PrepStep } from '../../src/core/prepare';
import type { CellValue, SheetData } from '../../src/core/types';

const sheet = (headers: string[], ...rows: CellValue[][]): SheetData => ({ name: 'S', headers, rows, totalRows: rows.length });

const LEDGER = sheet(
  ['Voucher No', 'Vendor', 'Amount'],
  ['V1', ' Acme  Ltd ', '1,00,000'],
  [null, 'Beta', '500'],
  [null, null, null],
  ['V2', 'Acme Ltd', 'N/A'],
  ['V2', 'Acme Ltd', 'N/A'],
  ['Total', null, '1,00,500'],
);

describe('cleaning steps', () => {
  it('runs in order, leaves the original alone and states what each step did', () => {
    const before = JSON.stringify(LEDGER);
    const t = buildBase('gl', LEDGER, {
      steps: [
        { do: 'blankRows' },
        { do: 'rows', keep: false, col: 0, test: 'contains', value: 'total' },
        { do: 'fill', col: 0 },
        { do: 'tidy' },
        { do: 'replace', col: 2, from: 'n/a', to: '' },
        { do: 'dedupe', cols: [] },
        { do: 'capitals', col: 1 },
      ],
    });
    expect(t.sheet.rows).toEqual([['V1', 'ACME LTD', 100000], ['V1', 'BETA', 500], ['V2', 'ACME LTD', null]]);
    // The amount became a number by itself once "N/A" was gone.
    expect(t.sheet.types).toEqual(['text', 'text', 'number']);
    expect(t.log.map((l) => l.text)).toEqual([
      'Removed 1 row that was blank',
      'Removed 1 row where "Voucher No" contains "total", with Amount 100,500',
      'Filled 1 cell in "Voucher No" from the row above',
      'Took extra spaces out of 1 cell',
      'Replaced "n/a" with a blank in 2 cells of "Amount"',
      'Removed 1 row repeating an earlier one in every column',
      'Changed 3 cells of "Vendor" to capitals',
    ]);
    expect(tableTallies([t])[0]).toMatchObject({ ok: true, lines: [{ rows: 6 }, { rows: -1 }, { rows: -1 }, { rows: -1 }, { label: 'Used', rows: 3 }] });
    expect(JSON.stringify(LEDGER)).toBe(before);
  });

  it('keeps or removes rows by a rule, and a rule with no value removes nothing', () => {
    const rows = (s: PrepStep) => runSteps(LEDGER, [s]).sheet.rows.length;
    expect(rows({ do: 'rows', keep: true, col: 1, test: 'is', value: 'acme ltd' })).toBe(2);
    expect(rows({ do: 'rows', keep: false, col: 1, test: 'blank', value: '' })).toBe(4);
    expect(rows({ do: 'rows', keep: false, col: 1, test: 'contains', value: '' })).toBe(6);
    expect(rows({ do: 'dedupe', cols: [0] })).toBe(4);
  });

  it('says what a removal took with it', () => {
    const { log } = runSteps(sheet(['Vendor', 'Qty', 'Amount'], ['A', 2, 100.5], ['A', 3, 50], ['B', 1, 7]), [{ do: 'rows', keep: false, col: 0, test: 'is', value: 'A' }]);
    expect(log[0].text).toBe('Removed 2 rows where "Vendor" is "A", with Qty 5, Amount 150.5');
  });

  it('keeps a type the user set, and reports what it could not read', () => {
    const t = buildBase('gl', LEDGER, { types: ['text', 'text', 'number'] });
    expect(t.notes).toEqual(['"Amount": 2 values could not be read as a number and became blank, such as "N/A".']);
    expect(buildBase('gl', LEDGER).notes[0]).toContain('"Amount" is mostly');
    expect(buildBase('gl', LEDGER, { types: ['text', 'text', 'text'], quiet: true }).notes).toEqual([]);
  });

  it('keeps whole numbers as numbers for SQL, where they sort as numbers', () => {
    const ids = sheet(['ID'], [10], [9]);
    expect(buildBase('t', ids).sheet.rows).toEqual([['10'], ['9']]);
    expect(buildBase('t', ids, { keepNumbers: true }).sheet.rows).toEqual([[10], [9]]);
  });
});

describe('setups kept with a notebook', () => {
  const t = buildBase('gl', LEDGER, { steps: [{ do: 'fill', col: 0 }, { do: 'dedupe', cols: [0, 1] }] });
  it('come back as they were', () => {
    expect(readSetups(JSON.parse(JSON.stringify([setupOf(t)])))).toEqual([setupOf(t)]);
  });
  it('are refused when any part is wrong', () => {
    const good = setupOf(t);
    const bad = [null, 'x', {}, { ...good, names: ['A'] }, { ...good, types: ['text', 'text', 'what'] }, { ...good, steps: [{ do: 'fill', col: 9 }] }, { ...good, steps: [{ do: 'run' }] }];
    expect(readSetups([...bad, good])).toEqual([good]);
    expect(readSetups('no')).toEqual([]);
  });
});
