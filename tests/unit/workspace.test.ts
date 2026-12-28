import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SheetData, Workbook } from '../../src/core/types';

const parseFile = vi.hoisted(() => vi.fn());
vi.mock('../../src/core/parser', () => ({ parseFile }));

import { withHeader } from '../../src/core/header';
import { isSameFile, openFile, openFiles, rememberHeader, removeAllFiles, removeFile, resetWorkspace } from '../../src/core/workspace';

/** Reads "a,b\n1,2" the way the worker would, down to the file's fingerprint. */
async function read(file: File): Promise<Workbook> {
  const bytes = await file.arrayBuffer();
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const [head, ...rows] = new TextDecoder().decode(bytes).split('\n').map((l) => l.split(','));
  const sheet: SheetData = { name: 'S', headers: head, rows, totalRows: rows.length, source: { fileName: file.name, fileSize: file.size, sha256: hash } };
  return { fileName: file.name, fileSize: file.size, sheets: [sheet], tables: [] };
}
const file = (name: string, text: string): File => new File([text], name);
const names = (): string[] => openFiles().map((f) => `${f.name} ${f.rows}`);

beforeEach(() => {
  resetWorkspace();
  parseFile.mockReset().mockImplementation(read);
});

describe('openFile', () => {
  it('reads a file once, whichever tool asks', async () => {
    const f = file('a.csv', 'x,y\n1,2');
    const [one, two] = [await openFile(f), await openFile(f)];
    expect(parseFile).toHaveBeenCalledTimes(1);
    expect(two.sheets[0]).toBe(one.sheets[0]); // the rows are shared
    one.sheets[0] = { ...one.sheets[0], headers: ['changed', 'here'] };
    expect((await openFile(f)).sheets[0].headers).toEqual(['x', 'y']); // the list is not
  });

  it('knows a file added again by its content', async () => {
    await openFile(file('a.csv', 'x,y\n1,2'));
    await openFile(file('a.csv', 'x,y\n1,2'));
    expect(parseFile).toHaveBeenCalledTimes(1);
    expect(names()).toEqual(['a.csv 1']);
  });

  it('never gives old figures for a new file with the same name and size', async () => {
    await openFile(file('a.csv', 'x,y\n1,2'));
    const { sheets } = await openFile(file('a.csv', 'x,y\n1,3'));
    expect(sheets[0].rows).toEqual([['1', '3']]);
    expect(openFiles()).toHaveLength(2); // Jan/a.csv and Feb/a.csv are both wanted
  });

  it('replaces the entry whose file was edited on disk and added again', async () => {
    const old = file('a.csv', 'x,y\n1,2');
    await openFile(old);
    old.slice = () => ({ arrayBuffer: () => Promise.reject(new DOMException('gone', 'NotReadableError')) }) as unknown as Blob;
    await openFile(file('a.csv', 'x,y\n1,2\n3,4'));
    expect(names()).toEqual(['a.csv 2']);
  });

  it('lets go of the rows left longest past the limit, and reads them again when asked', async () => {
    resetWorkspace(5);
    const [a, b, c] = ['a', 'b', 'c'].map((n) => file(`${n}.csv`, `${n},y\n1,2`)); // 2 cells each
    await openFile(a);
    await openFile(b);
    await openFile(a); // so b is the one left longest
    await openFile(c);
    expect(openFiles().map((f) => [f.name, !!f.book])).toEqual([['a.csv', true], ['b.csv', false], ['c.csv', true]]);
    expect((await openFile(b)).sheets[0].headers).toEqual(['b', 'y']);
    expect(parseFile).toHaveBeenCalledTimes(4);
  });

  it('keeps a file larger than the whole limit while it is the one in use', async () => {
    resetWorkspace(1);
    await openFile(file('big.csv', 'x,y\n1,2\n3,4'));
    expect(openFiles()[0].book).toBeDefined();
  });

  it('does not list a file that could not be read', async () => {
    parseFile.mockRejectedValue(new Error('not a workbook'));
    await expect(openFile(file('a.csv', 'x'))).rejects.toThrow('not a workbook');
    expect(openFiles()).toEqual([]);
  });

  it('reads a removed file afresh', async () => {
    const f = file('a.csv', 'x,y\n1,2');
    await openFile(f);
    removeFile(openFiles()[0].id);
    expect(openFiles()).toEqual([]);
    await openFile(f);
    expect(parseFile).toHaveBeenCalledTimes(2);
    removeAllFiles();
    expect(openFiles()).toEqual([]);
  });
});

describe('rememberHeader', () => {
  it('holds the header row for every tool, and through a second reading', async () => {
    resetWorkspace(3);
    const f = file('a.csv', 'ABC Ltd,\nParty,Amount\nAcme,10');
    const { sheets } = await openFile(f);
    rememberHeader(sheets[0], withHeader(sheets[0], 1));
    expect((await openFile(f)).sheets[0].headers).toEqual(['Party', 'Amount']);
    expect(openFiles()[0].rows).toBe(1);
    // From a tool still holding the sheet as it was first read.
    rememberHeader(sheets[0], withHeader(sheets[0], 1));
    await openFile(file('b.csv', 'x,y\n1,2'));
    expect(openFiles()[0].book).toBeUndefined();
    expect((await openFile(f)).sheets[0].headers).toEqual(['Party', 'Amount']);
  });
});

describe('isSameFile', () => {
  it('needs the name and the content, and does not guess without a fingerprint', () => {
    const s = (fileName: string, sha256?: string) => ({ fileName, fileSize: 1, sha256 });
    expect(isSameFile(s('a', '1'), s('a', '1'))).toBe(true);
    expect(isSameFile(s('a', '1'), s('b', '1'))).toBe(false);
    expect(isSameFile(s('a'), s('a'))).toBe(false);
    expect(isSameFile(undefined, undefined)).toBe(false);
  });
});
