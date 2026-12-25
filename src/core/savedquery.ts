// A saved query: the SQL, how each table was cleaned, the tables made by other
// queries, and the checks the user added. It holds no rows. It does hold what
// the user typed, and that can name a vendor or a figure.
//
// Next month's file is recognised by its column names, not their order, because
// an export that gains a column is the normal case. A step whose column has gone
// is left out and reported: guessing another column would clean the wrong one.
import { createStore, type Kept } from './keep';
import { headerCandidates } from './header';
import { detectTypes, readSetups, runSteps, setupOf, type BaseTable, type PrepStep, type TableSetup } from './prepare';
import { readControls, type Control } from './sanity';
import type { ColType, SheetData } from './types';

export interface KeptTable extends TableSetup {
  /** Columns of the file that were left out on purpose. */
  left: string[];
}

export interface MadeTable extends TableSetup {
  sql: string;
  reads: string[];
}

export interface SavedQuery extends Kept {
  sql: string;
  tables: KeptTable[];
  /** In the order they must be made. */
  made: MadeTable[];
  controls: Control[];
}

const key = (h: string): string => h.trim().toLowerCase();

/** What to keep of a table. A type the values gave is found again from the new
 *  values. One the user chose stays, and so does the order dates were read in:
 *  a month with no day after the 12th would not prove it. */
export function keepSetup(t: BaseTable): TableSetup {
  const found = detectTypes(runSteps(t.raw, t.steps).sheet, true);
  return { ...setupOf(t), types: t.types.map((x, i) => (x === found[i].type && x !== 'dmy' && x !== 'mdy' ? 'auto' : x)) };
}

// ---- Finding which file is which ----------------------------------------------

export interface Match {
  sheet: number;
  setup: TableSetup;
  /** Which row to take as the header, as withHeader() counts. */
  header: number;
}

/**
 * Pair each sheet with the saved table it looks like, best fit first. Two that
 * fit equally well are paired by name if the file's name helps, and reported.
 */
export function matchTables(sheets: { sheet: SheetData; label: string }[], setups: TableSetup[]): { matches: Match[]; unsure: string[] } {
  const fits = sheets.flatMap(({ sheet, label }, i) =>
    setups.flatMap((setup) => {
      const want = new Set(setup.from.map(key));
      let header = 0;
      let hits = 0;
      headerCandidates(sheet).forEach((names, k) => {
        const n = new Set(names.map(key).filter((h) => want.has(h))).size;
        if (n > hits) [header, hits] = [k, n];
      });
      const named = key(label).replace(/[^a-z0-9]+/g, '_').includes(setup.name) ? 1 : 0;
      return hits && hits >= setup.from.length / 2 ? [{ sheet: i, setup, header, score: hits / setup.from.length, named }] : [];
    }),
  );
  fits.sort((a, b) => b.score - a.score || b.named - a.named);
  const matches: Match[] = [];
  const unsure: string[] = [];
  for (const f of fits) {
    if (matches.some((m) => m.sheet === f.sheet || m.setup === f.setup)) continue;
    matches.push({ sheet: f.sheet, setup: f.setup, header: f.header });
    const rivals = fits.filter((r) => r !== f && r.score === f.score && r.named === f.named && (r.sheet === f.sheet || r.setup === f.setup));
    if (rivals.length) unsure.push(`"${sheets[f.sheet].label}" was taken as ${f.setup.name}, but its columns do not settle it. Check the table names before you register.`);
  }
  return { matches, unsure };
}

// ---- Doing the same again -------------------------------------------------------

export interface Refit {
  names: string[];
  types: ColType[];
  steps: PrepStep[];
  /** Something saved could not be done to this file. */
  notes: string[];
  info: string[];
}

/** A saved setup, moved onto a file whose columns may have moved. */
export function refit(setup: TableSetup, headers: string[]): Refit {
  const have = headers.map(key);
  const at = setup.from.map((h) => have.indexOf(key(h)));
  const was = headers.map((_, i) => at.indexOf(i));
  const quote = (list: string[]): string => list.map((h) => `"${h}"`).join(', ');
  const missing = setup.from.filter((_, i) => at[i] === -1);
  const added = headers.filter((_, i) => was[i] === -1);
  const notes = missing.length ? [`This file has no ${quote(missing)}, which it had when the query was saved.`] : [];

  const steps: PrepStep[] = [];
  setup.steps.forEach((s, i) => {
    const cols = 'cols' in s ? s.cols : 'col' in s ? [s.col] : [];
    const gone = cols.filter((c) => at[c] === -1).map((c) => setup.from[c]);
    if (gone.length) notes.push(`Saved cleaning step ${i + 1} was left out, because it uses ${quote(gone)}. Add it again on another column if you still need it.`);
    else steps.push('cols' in s ? { ...s, cols: s.cols.map((c) => at[c]) } : 'col' in s ? { ...s, col: at[s.col] } : s);
  });
  return {
    names: headers.map((h, i) => (was[i] === -1 ? h : setup.names[was[i]])),
    types: was.map((i) => (i === -1 ? 'auto' : setup.types[i])),
    steps,
    notes,
    info: added.length ? [`New since the query was saved: ${quote(added)}.`] : [],
  };
}

// ---- Keeping --------------------------------------------------------------------

const strings = (x: unknown): x is string[] => Array.isArray(x) && x.every((s) => typeof s === 'string');

export function readSavedQuery(v: unknown): SavedQuery | null {
  const q = v as SavedQuery | null;
  if (!q || typeof q.name !== 'string' || typeof q.savedAt !== 'number' || typeof q.sql !== 'string' || !Array.isArray(q.tables) || !Array.isArray(q.made)) return null;
  const tables = readSetups(q.tables) as KeptTable[];
  const made = readSetups(q.made) as MadeTable[];
  // Part of a saved query would run and give a different answer, so all or none.
  if (tables.length !== q.tables.length || !tables.every((t) => strings(t.left))) return null;
  if (made.length !== q.made.length || !made.every((t) => typeof t.sql === 'string' && strings(t.reads))) return null;
  return { ...q, tables, made, controls: readControls(q.controls) };
}

export const savedQueries = createStore<SavedQuery>('exceltools.queries.v1', 'query', readSavedQuery);
