// Recipes: the settings of a monthly job, kept so it can be run again on next
// month's files. A recipe holds settings and column names, never rows. The one
// exception is custom grouping, which has to name the values it groups.
import {
  applySplit,
  cleanSheet,
  columnLabels,
  dedupeByKeys,
  describeSplit,
  mergeStack,
  resolveColumns,
  type CleanOptions,
  type NamedSheet,
  type SplitPart,
  type SplitRule,
} from './transform';
import { guessHeader, headerCandidates, withHeader } from './header';
import type { Run } from './evidence';
import type { SheetData } from './types';

export type RecipeOutput = 'xlsx' | 'csv' | 'sheets';

/** Steps always run in this order: clean, stack, remove duplicates, split. */
export interface RecipeSteps {
  clean?: CleanOptions;
  addSource: boolean;
  dedupe?: { keys: string[]; keep: 'first' | 'last' };
  split?: SplitRule;
  output: RecipeOutput;
}

export interface Recipe {
  name: string;
  savedAt: number;
  steps: RecipeSteps;
  /** Columns every input sheet had, and those only some had. */
  columns: string[];
  sometimes: string[];
}

// ---- Columns -----------------------------------------------------------------

export function columnsOf(sheets: SheetData[]): { columns: string[]; sometimes: string[] } {
  const sets = sheets.map((s) => columnLabels(s.headers));
  const all = [...new Set(sets.flat())];
  const columns = all.filter((c) => sets.every((s) => s.includes(c)));
  return { columns, sometimes: all.filter((c) => !columns.includes(c)) };
}

export interface ColumnChange {
  missing: string[];
  added: string[];
}

/** How a sheet's columns differ from the ones the recipe was saved with. */
export function columnChange(recipe: Recipe, sheet: SheetData): ColumnChange {
  const have = columnLabels(sheet.headers);
  const known = [...recipe.columns, ...recipe.sometimes];
  return { missing: recipe.columns.filter((c) => !have.includes(c)), added: have.filter((c) => !known.includes(c)) };
}

/**
 * Read a sheet the way the recipe expects: use the row that carries its column
 * names, wherever it sits this month. `fits` is false when no row does, which is
 * how a notes tab in the same workbook is told apart from the data.
 */
export function fitSheet(recipe: Recipe, sheet: SheetData): { sheet: SheetData; fits: boolean } {
  const known = new Set([...recipe.columns, ...recipe.sometimes]);
  const need = Math.max(1, (recipe.columns.length || recipe.sometimes.length) / 2);
  let best = { k: guessHeader(sheet), score: 0 };
  headerCandidates(sheet).forEach((names, k) => {
    const score = new Set(names.filter((n) => known.has(n))).size;
    if (score > best.score) best = { k, score };
  });
  return { sheet: withHeader(sheet, best.k), fits: best.score >= need };
}

// ---- Running -----------------------------------------------------------------

export interface RecipeRun {
  parts: SplitPart[];
  run: Run;
}

export function runRecipe(inputs: NamedSheet[], steps: RecipeSteps): RecipeRun {
  if (!inputs.length) throw new Error('Add at least one file first.');
  const said: string[] = [];
  let blanks = 0;
  let unread = 0;

  // Clean first, on each file: two spellings of a value must be one before
  // duplicates are looked for.
  let sheets = inputs;
  if (steps.clean) {
    const opts = steps.clean;
    sheets = inputs.map(({ source, sheet }) => {
      const r = cleanSheet(sheet, opts);
      blanks += r.rowsRemoved;
      unread += r.numbersUnconverted;
      return { source, sheet: r.sheet };
    });
    said.push(describeClean(opts));
    if (unread) said.push(`${unread.toLocaleString()} cell(s) look like figures but could not be read, and stayed as text`);
  }

  // One file with no Source column needs no stacking, and keeps its whole layout.
  let sheet = sheets.length === 1 && !steps.addSource ? sheets[0].sheet : mergeStack(sheets, steps.addSource);
  if (sheets.length > 1) said.push(`Stacked ${sheets.length} sheets, matching columns by name${steps.addSource ? ', with a Source column' : ''}`);
  else if (steps.addSource) said.push('Added a Source column');

  let dropped: NonNullable<Run['removed']>[number] | null = null;
  if (steps.dedupe) {
    const { keys, keep } = steps.dedupe;
    const headers = sheet.headers;
    const r = dedupeByKeys(sheet, resolveColumns(sheet, keys), keep);
    dropped = { label: 'Removed as duplicates', count: r.removed, rows: { headers, rows: r.removedRows } };
    said.push(`Removed duplicates by ${keys.length ? keys.join(' + ') : 'whole row'}, keeping the ${keep}`);
    sheet = r.sheet;
  }

  const parts = steps.split ? applySplit(sheet, steps.split) : [{ key: 'result', sheet }];
  if (steps.split) said.push(describeSplit(steps.split));

  return {
    parts,
    run: {
      inputs: inputs.map((i) => i.sheet),
      results: parts.map((p) => p.sheet),
      removed: [{ label: 'Removed as blank', count: blanks }, ...(dropped ? [dropped] : [])],
      readText: Boolean(steps.clean?.numbersFromText),
      steps: said,
    },
  };
}

export function describeClean(o: CleanOptions): string {
  const done = [
    o.trim && 'trimmed spaces',
    o.collapseSpaces && 'collapsed inner spaces',
    o.caseMode !== 'none' && `changed text to ${o.caseMode} case`,
    o.numbersFromText && 'turned figures stored as text into numbers',
    o.removeBlankRows && 'removed blank rows',
    o.removeBlankCols && 'removed blank columns',
  ].filter(Boolean);
  return done.length ? `Cleaned: ${done.join(', ')}` : 'Cleaned: no fixes chosen';
}

export function describeSteps(s: RecipeSteps): string {
  return [
    s.clean && 'Clean',
    'Stack',
    s.dedupe && `Remove duplicates by ${s.dedupe.keys.join(' + ') || 'whole row'}`,
    s.split && describeSplit(s.split),
  ]
    .filter(Boolean)
    .join(' → ');
}

// ---- Keeping -----------------------------------------------------------------

const KEY = 'exceltools.recipes.v1';

export function loadRecipes(): Recipe[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? '[]') as Recipe[];
    return Array.isArray(list) ? list.filter((r) => typeof r?.name === 'string' && r.steps && Array.isArray(r.columns) && Array.isArray(r.sometimes)) : [];
  } catch {
    return [];
  }
}

/** Save under its name, replacing one already called that. Throws if the browser
 *  refuses, so nobody believes a recipe was kept when it was not. */
export function saveRecipe(recipe: Recipe): void {
  const rest = loadRecipes().filter((r) => r.name !== recipe.name);
  try {
    localStorage.setItem(KEY, JSON.stringify([recipe, ...rest]));
  } catch {
    throw new Error('This browser did not allow the recipe to be saved.');
  }
}

export function deleteRecipe(name: string): void {
  localStorage.setItem(KEY, JSON.stringify(loadRecipes().filter((r) => r.name !== name)));
}
