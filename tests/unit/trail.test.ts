import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../../src/core/parser', () => ({ parseFile: vi.fn(async () => { throw new Error('a result is never read from disk'); }) }));

import { buildEvidence, type Run } from '../../src/core/evidence';
import { resultName, sharedStarts, trailOf } from '../../src/core/trail';
import { isSameFile, isUnchanged, keepResult, openFile, openFiles, openNext, removeFile, resetWorkspace, takeNext } from '../../src/core/workspace';
import type { SheetData } from '../../src/core/types';

const sheet = (file: string, rows: SheetData['rows'], name = 'S'): SheetData => ({
  name, headers: ['Party', 'Amount'], rows, totalRows: rows.length, source: { fileName: file, fileSize: 9, sha256: `sha-${file}` },
});
const run = (input: SheetData, rows: SheetData['rows'], step: string, over: Partial<Run> = {}): Run => ({
  inputs: [input], results: [{ ...input, rows, totalRows: rows.length }], steps: [step], ...over,
});
const bills = sheet('bills.xlsx', [['Acme', 1], ['Acme', 1], ['Beta', 2]]);
const cut = { removed: [{ label: 'Removed as duplicates', count: 1, rows: { headers: bills.headers, rows: [['Acme', 1]] } }] };

beforeEach(() => resetWorkspace());

describe('a kept result', () => {
  it('opens in the next tool without the disk, and carries its path', async () => {
    const one = keepResult('Remove duplicates', 'bills – duplicates removed', run(bills, [['Acme', 1], ['Beta', 2]], 'by Party', cut));
    const book = await openFile(one.file);
    expect(book.sheets[0].rows).toHaveLength(2);
    expect(await isUnchanged(one.file)).toBe(true);

    keepResult('Split', 'bills – split', run(book.sheets[0], [['Beta', 2]], 'by value', { removed: [{ label: 'x', count: 1 }] }));
    const last = openFiles()[1].trail!;
    expect(last.files.map((f) => [f.file?.fileName, f.rows])).toEqual([['bills.xlsx', 3]]);
    expect(last.stages.map((s) => [s.tool, s.from[0], s.rowsIn, s.rowsOut, s.agrees])).toEqual([
      ['Remove duplicates', 'bills.xlsx', 3, 2, true],
      ['Split', 'bills – duplicates removed', 2, 1, false], // a rupee went missing with that row
    ]);
  });

  it('replaces the same work done again, and numbers different work', () => {
    const again = (step: string) => keepResult('Clean', 'bills – cleaned', run(bills, bills.rows, step));
    expect([again('a').name, again('a').name, again('b').name, again('b').name]).toEqual(['bills – cleaned', 'bills – cleaned', 'bills – cleaned (2)', 'bills – cleaned (2)']);
    expect(openFiles()).toHaveLength(2);
  });

  it('is not let go of to save memory, since it cannot be read again', async () => {
    resetWorkspace(2);
    const a = keepResult('Clean', 'a', run(bills, bills.rows, 'a'));
    keepResult('Clean', 'b', run(bills, bills.rows, 'b'));
    expect((await openFile(a.file)).sheets[0].rows).toHaveLength(3);
    removeFile(a.id);
    expect(openFiles().map((f) => f.name)).toEqual(['b']);
  });

  it('is not taken for the file it was made from', async () => {
    const kept = keepResult('Clean', 'bills – cleaned', run(bills, bills.rows, 'a'));
    const [s] = (await openFile(kept.file)).sheets;
    expect(isSameFile(s.source, bills.source)).toBe(false);
  });

  it('starts at its own header, not below the titles of the file', async () => {
    const kept = keepResult('Clean', 'x', run({ ...bills, titleRows: 3 }, bills.rows, 'a'));
    expect((await openFile(kept.file)).sheets[0].titleRows).toBeUndefined();
    expect(kept.trail!.files[0].titleRows).toBe(3);
  });

  it('gives sheets of one name a number', () => {
    const kept = keepResult('Merge', 'm', { inputs: [bills], results: [bills, { ...bills, name: 's' }], steps: [] });
    expect(kept.book!.sheets.map((s) => s.name)).toEqual(['S', 's (2)']);
  });

  it('is handed to the tool it was sent to, once', () => {
    const { file } = keepResult('Clean', 'x', run(bills, bills.rows, 'a'));
    openNext(file, 'split');
    expect(takeNext('split')).toBe(file);
    expect(takeNext('split')).toBeNull();
    openNext(file, 'split');
    expect(takeNext('merge')).toBeNull(); // the user went elsewhere
    expect(takeNext('split')).toBeNull();
  });
});

describe('the checks on a later result', () => {
  it('name the file at the start, the steps before, and an earlier failure', async () => {
    const kept = keepResult('Clean', 'x', run(bills, bills.rows.slice(1), 'lost one'));
    const [s] = (await openFile(kept.file)).sheets;
    const ev = buildEvidence(run(s, s.rows, 'next'), null);
    expect(ev.sources.map((f) => f.file?.fileName)).toEqual(['bills.xlsx']);
    expect(ev.earlier.map((e) => e.steps)).toEqual([['lost one']]);
    expect(ev.tallies[0].ok).toBe(true);
    expect(ev.ok).toBe(false);
  });
});

describe('sharedStarts', () => {
  it('finds a result stacked with what it was made from', async () => {
    const open = async (r: ReturnType<typeof keepResult>) => (await openFile(r.file)).sheets;
    const [cleaned] = await open(keepResult('Clean', 'cleaned', run(bills, bills.rows, 'a')));
    const parts = await open(keepResult('Split', 'split', { inputs: [bills], results: [bills, bills], steps: [] }));
    const named = (label: string, s: SheetData) => ({ label, sheet: s });
    expect(sharedStarts([named('bills', bills), named('cleaned', cleaned)])).toEqual([{ a: 'bills', b: 'cleaned', file: 'bills.xlsx' }]);
    expect(sharedStarts(parts.map((p) => named(p.name, p)))).toEqual([]);
    expect(sharedStarts([named('cleaned', cleaned), named('other', sheet('may.xlsx', []))])).toEqual([]);
    expect(sharedStarts([named('cleaned', cleaned), named('tab 2', sheet('bills.xlsx', [], 'T'))])).toEqual([]);
    expect(trailOf(bills).stages).toEqual([]);
  });
});

it('resultName', () => {
  expect(resultName('Sales 01.04.2025.xlsx', 'cleaned')).toBe('Sales 01-04-2025 – cleaned');
  expect(resultName('bills – cleaned', 'split')).toBe('bills – split');
});
