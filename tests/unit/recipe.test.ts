import { describe, it, expect, beforeEach, vi } from 'vitest';
import { columnChange, columnsOf, deleteRecipe, fitSheet, loadRecipes, runRecipe, saveRecipe, type Recipe, type RecipeSteps } from '../../src/core/recipe';
import { buildEvidence } from '../../src/core/evidence';
import { buildStyledWorkbooks } from '../../src/core/styled';
import { planRows } from '../../src/core/styleplan';
import { parseWorkbook } from '../../src/core/readbook';
import { styledXlsx } from '../fixtures/styled';
import type { SheetData, CellValue } from '../../src/core/types';

const sheet = (headers: string[], ...rows: CellValue[][]): SheetData => ({ name: 'S', headers, rows, totalRows: rows.length });
const CLEAN = { trim: true, collapseSpaces: true, caseMode: 'none' as const, numbersFromText: true, removeBlankRows: true, removeBlankCols: false };
const recipe = (over: Partial<Recipe> = {}): Recipe => ({ name: 'R', savedAt: 1, steps: { addSource: true, output: 'xlsx' }, columns: ['Vendor', 'Amount'], sometimes: [], ...over });

describe('running a recipe', () => {
  const jan = sheet(['Vendor', 'Inv', 'Amount'], [' Acme', 'INV-1', '1,000'], ['Beta', 'INV-2', 50], [null, null, null]);
  const feb = sheet(['Inv', 'Vendor', 'Amount'], ['INV-1', 'Acme', 1000], ['INV-3', 'Beta', 7]);
  const inputs = [{ source: 'jan', sheet: jan }, { source: 'feb', sheet: feb }];
  const steps: RecipeSteps = { clean: CLEAN, addSource: false, dedupe: { keys: ['Inv'], keep: 'first' }, split: { kind: 'column', column: 'Vendor' }, output: 'xlsx' };

  it('cleans, stacks, removes duplicates and splits, and every row is accounted for', () => {
    const { parts, run } = runRecipe(inputs, steps);
    expect(parts.map((p) => [p.key, p.sheet.rows])).toEqual([
      ['Acme', [['Acme', 'INV-1', 1000]]],
      ['Beta', [['Beta', 'INV-2', 50], ['Beta', 'INV-3', 7]]],
    ]);
    const ev = buildEvidence(run, null);
    expect(ev.ok).toBe(true);
    expect(ev.tallies[0].lines).toEqual([
      { label: 'Read', rows: 5 },
      { label: 'Removed as blank', rows: -1 },
      { label: 'Removed as duplicates', rows: -1 },
      { label: 'Written', rows: 3 },
    ]);
    expect(run.steps).toHaveLength(4);
  });

  it('refuses to run on a column that is no longer there', () => {
    expect(() => runRecipe(inputs, { ...steps, split: { kind: 'column', column: 'Party' } })).toThrow('no column called "Party"');
    expect(() => runRecipe(inputs, { ...steps, dedupe: { keys: ['Bill No'], keep: 'first' } })).toThrow('"Bill No"');
  });

  it('keeps formatting through all four steps', async () => {
    const x = styledXlsx();
    const read = (): SheetData => {
      const s = parseWorkbook(x.slice().buffer as ArrayBuffer, 'a.xlsx', x.length).sheets[0];
      s.origin!.file = new File([x as unknown as BlobPart], 'a.xlsx');
      return s;
    };
    const { parts } = runRecipe([{ source: 'a', sheet: read() }, { source: 'b', sheet: read() }], {
      clean: { ...CLEAN, caseMode: 'upper' }, addSource: true, dedupe: { keys: ['Date'], keep: 'last' }, split: { kind: 'column', column: 'Vendor' }, output: 'sheets',
    });
    const { files } = await buildStyledWorkbooks([parts.map((p) => planRows(p.sheet))]);
    const back = parseWorkbook(files[0].slice().buffer as ArrayBuffer, 'o.xlsx', 1).sheets;
    // The edited text is written, the dates stay dates, and the source is right.
    expect(back.map((s) => s.rows)).toEqual([
      [['b', 'ACME', '2025-01-01', 100], ['b', 'ACME', '2025-01-03', 300]],
      [['b', 'BETA', '2025-01-02', 200], ['b', 'BETA', '2025-01-04', 400]],
    ]);
  });
});

describe('next month', () => {
  it('finds the header by name, wherever it sits, and sets a notes tab aside', () => {
    const report: SheetData = sheet(['ABC Ltd', 'B'], ['Register', null], ['Vendor', 'Amount'], ['Acme', 5]);
    const { sheet: s, fits } = fitSheet(recipe(), report);
    expect(fits).toBe(true);
    expect(s).toMatchObject({ headers: ['Vendor', 'Amount'], totalRows: 1, titleRows: 2 });
    expect(fitSheet(recipe(), sheet(['Prepared by', 'B'], ['x', 'y'])).fits).toBe(false);
  });

  it('names the columns that went and came', () => {
    expect(columnChange(recipe({ sometimes: ['GST'] }), sheet(['Vendor', 'Amt', 'GST']))).toEqual({ missing: ['Amount'], added: ['Amt'] });
  });

  it('remembers which columns only some files had', () => {
    expect(columnsOf([sheet(['A', 'B', 'B']), sheet(['A', 'B', 'C'])])).toEqual({ columns: ['A', 'B'], sometimes: ['B (2)', 'C'] });
  });
});

describe('keeping recipes', () => {
  beforeEach(() => {
    const data = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) });
  });

  it('saves, replaces by name and deletes', () => {
    saveRecipe(recipe());
    saveRecipe(recipe({ name: 'Other' }));
    saveRecipe(recipe({ savedAt: 2 }));
    expect(loadRecipes().map((r) => [r.name, r.savedAt])).toEqual([['R', 2], ['Other', 1]]);
    deleteRecipe('R');
    expect(loadRecipes()).toHaveLength(1);
  });

  it('survives damaged storage, and reports a refused save', () => {
    localStorage.setItem('exceltools.recipes.v1', '{oops');
    expect(loadRecipes()).toEqual([]);
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => { throw new Error('full'); } });
    expect(() => saveRecipe(recipe())).toThrow('did not allow');
  });
});
