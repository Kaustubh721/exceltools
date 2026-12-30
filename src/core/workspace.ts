// The files added in this session, so that each is added once and used in every tool.
//
// A `File` is a handle to the bytes on disk and costs nothing to keep. The rows read
// from it do cost: about 36 bytes a cell. So the list keeps every file until it is
// removed, and keeps the rows of the latest ones up to a limit; a file past the limit is
// read again when it is next used. Nothing here is written anywhere: it goes with the tab.
import { parseFile } from './parser';
import { sha256 } from './fileio';
import { headerIndex, sameSheet, withHeader } from './header';
import { claimName } from './sheetname';
import { extendTrail, type Trail } from './trail';
import type { Run } from './evidence';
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
  /** A tool's result rather than a file: how it was made. There is nothing on disk to
   *  read it from again, so its rows are always kept. */
  trail?: Trail;
}

interface Entry extends OpenFile {
  sha256?: string;
  cells: number;
  /** The header row chosen for each sheet, for when the file is read again. */
  heads: number[];
  used: number; // for finding the one left longest
  made?: string; // the result's name and trail, to know the same work done again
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
    if (!x.book || x.trail) continue;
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

// ---- Results ----------------------------------------------------------------

/**
 * Keep a tool's result so that any tool can open it. The `File` returned stands in for
 * it: empty, never read, and known to openFile(). The same work done again takes the
 * place of its first result, so that it is not there twice.
 */
export function keepResult(tool: string, name: string, run: Run, sheets = run.results): OpenFile {
  const trail = extendTrail(tool, name, run);
  const made = JSON.stringify([name, trail]);
  const before = entries.find((e) => e.made === made);
  const others = new Set(entries.filter((e) => e !== before).map((e) => e.name.toLowerCase()));
  const own = before?.name ?? claimName(name, others);
  trail.stages[trail.stages.length - 1].name = own;
  const source: SourceFile = { fileName: own, fileSize: 0 };
  const used = new Set<string>();
  const book: Workbook = {
    fileName: own,
    fileSize: 0,
    tables: [],
    // The header is settled, so what stood above it in the file no longer counts.
    sheets: sheets.map((s) => ({ ...s, name: claimName(s.name, used), totalRows: s.rows.length, titleRows: undefined, types: undefined, source, trail })),
  };
  const e: Entry = {
    id: before?.id ?? ++clock,
    file: before?.file ?? new File([], own),
    name: own,
    size: 0,
    sheets: book.sheets.length,
    rows: book.sheets.reduce((n, s) => n + s.totalRows, 0),
    cells: cellsOf(book),
    book,
    trail,
    heads: book.sheets.map(headerIndex),
    used: 0,
    made,
  };
  entries = before ? entries.map((x) => (x === before ? e : x)) : [...entries, e];
  handles.set(e.file, e);
  touch(e);
  changed();
  return e;
}

/** True once the results alone are past the limit, since they are never let go. */
export const resultsAreLarge = (): boolean => entries.reduce((n, e) => n + (e.trail ? e.cells : 0), 0) > keep;

let next: { file: File; tool: string } | null = null;

/** Have `tool` open this as soon as it is on screen. */
export function openNext(file: File, tool: string): void {
  next = { file, tool };
}

export const isWaiting = (tool: string): boolean => next?.tool === tool;

/** What was sent to this tool, once. */
export function takeNext(tool: string): File | null {
  const file = next?.tool === tool ? next.file : null;
  next = null;
  return file;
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

/** Whether a sheet that a tool holds was read from this entry of the list. */
export function isFrom(source: SourceFile | undefined, f: OpenFile): boolean {
  if (!source) return false;
  const { sha256: digest } = f as Entry;
  if (digest) return source.sha256 === digest && source.fileName === f.name;
  return !!f.book?.sheets.some((s) => isSameFile(s.source, source));
}

/** Whether this `File` was read into this entry of the list. */
export const isEntry = (file: File | null, f: OpenFile): boolean => !!file && handles.get(file) === f;

/** For a tool that lets go of one of its files, so that the lists offer it again. */
export const fileReleased = (): void => changed();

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
  next = null;
  keep = cells;
}
