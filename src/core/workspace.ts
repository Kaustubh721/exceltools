// The files added in this session, so that each is added once and used in every tool.
//
// A `File` is a handle to the bytes on disk and costs nothing to keep. The rows read
// from it do cost: about 36 bytes a cell. So the list keeps every file until it is
// removed, and keeps the rows of the latest ones up to a limit; a file past the limit is
// read again when it is next used. Nothing here is written anywhere: it goes with the tab.
import { parseFile } from './parser';
import { sha256 } from './fileio';
import { headerIndex, sameSheet, withHeader } from './header';
import type { SheetData, SourceFile, Workbook } from './types';

export interface OpenFile {
  id: number;
  file: File;
  name: string;
  size: number;
  sheets: number;
  rows: number;
  /** The rows are in memory, so the file on disk is not needed to use it again. */
  book?: Workbook;
}

interface Entry extends OpenFile {
  sha256?: string;
  cells: number;
  /** The header row chosen for each sheet, for when the file is read again. */
  heads: number[];
  used: number; // for finding the one left longest
}

/** About 200 MB of rows. */
export const KEEP_CELLS = 6_000_000;

let entries: Entry[] = [];
let handles = new WeakMap<File, Entry>();
let clock = 0;
let keep = KEEP_CELLS;

const listeners = new Set<() => void>();
const changed = (): void => [...listeners].forEach((f) => f());

/** Be told when the list changes. Returns the way to stop. */
export function onFilesChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export const openFiles = (): OpenFile[] => entries;

/** Each tool swaps sheets in and out of its own lists; the rows are shared. */
const lend = (b: Workbook): Workbook => ({ ...b, sheets: [...b.sheets], tables: [...b.tables] });

const cellsOf = (b: Workbook): number =>
  b.sheets.reduce((n, s) => n + s.rows.length * s.headers.length, 0) + b.tables.reduce((n, t) => n + t.grid.length * t.columns.length, 0);

/** False once the file was changed, moved or deleted since it was added. */
export async function isUnchanged(file: File): Promise<boolean> {
  try {
    await file.slice(0, 1).arrayBuffer();
    return true;
  } catch {
    return false;
  }
}

function touch(e: Entry): void {
  e.used = ++clock;
  let total = entries.reduce((n, x) => n + (x.book ? x.cells : 0), 0);
  for (const x of [...entries].sort((a, b) => a.used - b.used)) {
    if (total <= keep || x === e) break;
    if (!x.book) continue;
    x.book = undefined;
    total -= x.cells;
  }
}

/**
 * Read a file, or hand over what was read from it before. Two files are the same only
 * if the name and every byte are: a corrected file under the old name is a new file.
 */
export async function openFile(file: File): Promise<Workbook> {
  let e = handles.get(file);
  if (e && !entries.includes(e)) e = undefined; // removed since
  // Worth working out only when there is something it could be the same as.
  if (!e && entries.some((x) => x.name === file.name && x.size === file.size)) {
    const digest = await sha256(await file.arrayBuffer());
    const same = digest ? entries.find((x) => x.name === file.name && x.sha256 === digest) : undefined;
    if (same && (same.file === file || (await isUnchanged(same.file)))) {
      e = same;
      handles.set(file, same);
    }
  }
  if (e?.book) {
    touch(e);
    return lend(e.book);
  }

  const book = await parseFile(file);
  if (e && entries.includes(e)) {
    const { heads } = e;
    book.sheets = book.sheets.map((s, i) => (heads[i] === undefined || heads[i] === headerIndex(s) ? s : withHeader(s, heads[i])));
    e.book = book;
    touch(e);
    return lend(book);
  }
  const digest = book.sheets[0]?.source?.sha256;
  // The older version of a file that was edited and added again is of no more use.
  const gone: Entry[] = [];
  for (const x of entries) {
    if (x.name === file.name && (x.sha256 === digest && digest ? true : !(await isUnchanged(x.file)))) gone.push(x);
  }
  const made: Entry = {
    id: ++clock,
    file,
    name: file.name,
    size: file.size,
    sheets: book.sheets.length,
    rows: book.sheets.reduce((n, s) => n + s.totalRows, 0),
    sha256: digest,
    cells: cellsOf(book),
    book,
    heads: book.sheets.map(headerIndex),
    used: 0,
  };
  forget(gone);
  entries = [...entries, made];
  handles.set(file, made);
  touch(made);
  changed();
  return lend(book);
}

/** A header row chosen in one tool holds for the file in every tool. */
export function rememberHeader(was: SheetData, now: SheetData): void {
  for (const e of entries) {
    const i = e.book?.sheets.findIndex((s) => sameSheet(s, was)) ?? -1;
    if (i === -1) continue;
    e.book!.sheets[i] = now;
    e.heads[i] = headerIndex(now);
    e.rows = e.book!.sheets.reduce((n, s) => n + s.totalRows, 0);
    changed();
    return;
  }
}

/** The rows are let go here, not left to whoever may still hold the entry. */
function forget(gone: Entry[]): void {
  entries = entries.filter((e) => !gone.includes(e));
  for (const e of gone) e.book = undefined;
}

export function removeFile(id: number): void {
  forget(entries.filter((e) => e.id === id));
  changed();
}

export function removeAllFiles(): void {
  forget(entries);
  changed();
}

/** Whether two sheets were read from one file, for lists where a file counts once. */
export const isSameFile = (a?: SourceFile, b?: SourceFile): boolean =>
  !!a && !!b && (a === b || (a.sha256 !== undefined && a.sha256 === b.sha256 && a.fileName === b.fileName));

// ---- Leaving a tool ---------------------------------------------------------

let leaving: (() => void)[] = [];

/** Let go of a tool's rows when the user leaves it, so that a removed file is freed. */
export function onLeave(fn: () => void): void {
  leaving.push(fn);
}

export function leaveTool(): void {
  const run = leaving;
  leaving = [];
  run.forEach((f) => f());
}

/** For tests: an empty list, and a limit small enough to reach. */
export function resetWorkspace(cells = KEEP_CELLS): void {
  entries = [];
  handles = new WeakMap();
  keep = cells;
}
