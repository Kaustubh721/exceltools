import { describe, it, expect } from 'vitest';
import { buildEvidence, measure, combine, type Run } from '../../src/core/evidence';
import { measureFile } from '../../src/core/measurefile';
import { serializeSheetTo } from '../../src/core/serialize';
import { buildStyledWorkbooks } from '../../src/core/styled';
import { planRows } from '../../src/core/styleplan';
import { parseWorkbook } from '../../src/core/readbook';
import { cleanSheet, splitByColumn, dedupeByKeys, mergeStack } from '../../src/core/transform';
import { styledXlsx } from '../fixtures/styled';
import type { SheetData, CellValue, ExportFormat } from '../../src/core/types';

const sheet = (headers: string[], ...rows: CellValue[][]): SheetData => ({ name: 'S', headers, rows, totalRows: rows.length });
const run = (o: Partial<Run> & Pick<Run, 'inputs' | 'results'>): Run => ({ steps: [], ...o });

const styled = (opts = {}): SheetData => {
  const x = styledXlsx(opts);
  const s = parseWorkbook(x.slice().buffer as ArrayBuffer, 'a.xlsx', x.length).sheets[0];
  s.origin!.file = new File([x as unknown as BlobPart], 'a.xlsx');
  return s;
};

describe('measuring', () => {
  it('counts filled rows and totals figures, including those stored as text', () => {
    const m = measure([['a', 1], ['b', '2.5'], [null, null], ['', '1,000'], ['007', 0.1]], ['Code', 'Amt']);
    expect(m.rows).toBe(4);
    expect(m.columns[1]).toMatchObject({ sum: 3.6, figures: 3, asText: 1, filled: 4 });
    expect(m.columns[0].figures).toBe(0);
  });

  it('adds a million small amounts without drift', () => {
    const rows = Array.from({ length: 100_000 }, () => [0.1]);
    expect(measure(rows, ['A']).columns[0].sum).toBe(10000);
  });

  it('keeps repeated columns apart', () => {
    const m = combine([measure([[1, 2]], ['Amt', 'Amt']), measure([[10, 20]], ['Amt', 'Amt'])]);
    expect(m.columns.map((c) => [c.label, c.sum])).toEqual([['Amt', 11], ['Amt (2)', 22]]);
  });

  it.each<ExportFormat>(['xlsx', 'csv', 'tsv', 'json'])('reads a finished .%s back to the same totals', async (format) => {
    const s = sheet(['Vendor', '2025', 'Amount', 'Amount', 'Date'], ['=evil', 5, 123456789.12, '00123', '2025-01-01'], ['-x', 1e-9, -4.5, '12', null], ['a,"b"\nc', null, null, '1,000', '2025-01-02 10:30:00']);
    const { blob, ext } = serializeSheetTo(s, format);
    const got = measureFile(await blob.arrayBuffer(), `o.${ext}`, [{ headerRow: 1, firstCol: 0, headers: s.headers }]);
    const ev = buildEvidence(run({ inputs: [s], results: [s] }), got);
    expect(ev.ok).toBe(true);
    expect(got!.rows).toBe(3);
    expect(got!.columns[2].sum).toBeCloseTo(123456784.62, 6);
  });

  it('says so when a format is not read back', () => {
    expect(measureFile(new ArrayBuffer(0), 'x.md', [])).toBeNull();
  });
});

describe('checking a run', () => {
  it('agrees on a formatted split, reading the real files', async () => {
    const s = styled({ gap: true });
    const parts = splitByColumn(s, 0).map((p) => p.sheet);
    const { files } = await buildStyledWorkbooks(parts.map((p) => [planRows(p)]));
    const written = combine(files.map((f) => measureFile(f.slice().buffer as ArrayBuffer, 'p.xlsx', [{ headerRow: 1, firstCol: 0, headers: s.headers }])!));
    const ev = buildEvidence(run({ inputs: [s], results: parts }), written);
    expect(ev.ok).toBe(true);
    expect(ev.tallies[0].lines.map((l) => l.rows)).toEqual([4, 4, 4]);
    expect(ev.totals).toEqual([expect.objectContaining({ label: 'Amount', input: 1000, output: 1000, state: 'ok' })]);
  });

  it('catches a lost row and a changed amount', () => {
    const s = sheet(['Amount'], [1], [2]);
    expect(buildEvidence(run({ inputs: [s], results: [s] }), measure([[1]], ['Amount'])).ok).toBe(false);
    const ev = buildEvidence(run({ inputs: [s], results: [s] }), measure([[1], [2.01]], ['Amount']));
    expect(ev.ok).toBe(false);
    expect(ev.totals[0].state).toBe('bad');
    // Even in a column whose total nobody would ask for.
    const id = sheet(['Invoice No'], [1], [2]);
    expect(buildEvidence(run({ inputs: [id], results: [id] }), measure([[1], [3]], ['Invoice No'])).ok).toBe(false);
  });

  it('accounts for removed duplicates by amount as well as by count', () => {
    const s = sheet(['Inv', 'Amount'], ['a', 10], ['a', 15], ['b', 5]);
    const r = dedupeByKeys(s, [0], 'first');
    const ev = buildEvidence(run({ inputs: [s], results: [r.sheet], removed: [{ label: 'Removed as duplicates', count: 1, rows: { headers: s.headers, rows: r.removedRows } }] }), null);
    expect(ev).toMatchObject({ ok: true });
    expect(ev.totals[0]).toMatchObject({ input: 30, removed: 15, output: 15, state: 'ok' });
  });

  it('accounts for figures that text cleaning turned into numbers', () => {
    const s = sheet(['Amount'], ['1,000'], [5]);
    const r = cleanSheet(s, { trim: true, collapseSpaces: true, caseMode: 'none', numbersFromText: true, removeBlankRows: true, removeBlankCols: false });
    const base = { inputs: [s], results: [r.sheet] };
    expect(buildEvidence(run({ ...base, readText: true }), null)).toMatchObject({ ok: true, totals: [{ state: 'ok', input: 5, fromText: 1000, output: 1005, difference: 0 }] });
    expect(buildEvidence(run(base), null).ok).toBe(false);
  });

  it('agrees on a stack of formatted and plain inputs, then trimmed', async () => {
    const inputs = [{ source: 'a', sheet: styled() }, { source: 'b', sheet: sheet(['Amount', 'Vendor', 'Date'], [7, 'Zed', '2025-03-04']) }, { source: 'c', sheet: styled({ reversed: true }) }];
    const merged = mergeStack(inputs, true);
    const parts = splitByColumn(merged, 1).map((p) => p.sheet); // by Vendor
    const { files } = await buildStyledWorkbooks([parts.map((p) => planRows(p))]);
    const back = parseWorkbook(files[0].slice().buffer as ArrayBuffer, 'o.xlsx', 1);
    expect(back.sheets.map((s) => s.name)).toEqual(['Acme', 'Beta', 'Zed']);
    expect(back.sheets[0].rows).toEqual([['a', 'Acme', '2025-01-01', 100], ['a', 'Acme', '2025-01-03', 300], ['c', 'Acme', '2025-01-01', 100], ['c', 'Acme', '2025-01-03', 300]]);
    expect(back.sheets[2].rows).toEqual([['b', 'Zed', '2025-03-04', 7]]);
    const written = measureFile(files[0].slice().buffer as ArrayBuffer, 'o.xlsx', parts.map((p) => ({ headerRow: 1, firstCol: 0, headers: p.headers })));
    expect(buildEvidence(run({ inputs: inputs.map((i) => i.sheet), results: parts }), written).ok).toBe(true);
  });
});
