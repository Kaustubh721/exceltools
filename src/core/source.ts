// Resolve a native table (its sliced grid) + a user SourceSpec into a normal
// SheetData: column selection, renaming, and type coercion (or skip). Pure and
// testable — no SheetJS, no DOM.
import { detectColumn, detectColumnType, readNumber, sanitizeColumnNames } from './coltype';
import { readDate } from './dates';
import type { TableDef, SourceSpec, SourceColumn, ColType, SheetData, CellValue } from './types';

const BOOL_TRUE = new Set(['true', 'yes', 'y', '1']);
const BOOL_FALSE = new Set(['false', 'no', 'n', '0']);

/**
 * Default spec for a freshly detected table: every column in, names cleaned, and
 * each type already *decided* rather than left as "Auto".
 *
 * Showing "Auto" in the setup card and again in the schema afterwards told the
 * user nothing — they registered a table and still had to guess what it had
 * settled on. The detection runs here, the answer is what the dropdown shows,
 * and changing it is an override of something visible.
 */
export function buildDefaultSpec(def: TableDef): SourceSpec {
  const header = (def.grid[0] as CellValue[] | undefined) ?? [];
  const sources = def.columns.length ? def.columns : header.map((h, i) => String(h ?? colLetter(i)));
  const body = def.grid.slice(1) as CellValue[][];
  const clean = sanitizeColumnNames(sources.map(String));
  return {
    name: def.name,
    columns: sources.map((source, i) => {
      const gi = header.findIndex((h) => String(h ?? '') === source);
      const values = body.map((r) => r[gi === -1 ? i : gi] ?? null);
      return { source: String(source), name: clean[i], include: true, type: detectColumnType(clean[i], values) };
    }),
    skipTypeDetection: false,
  };
}

/** The columns a spec includes, under their new names, with values untouched. */
export function pickColumns(def: TableDef, spec: SourceSpec): SheetData {
  const header = (def.grid[0] as CellValue[] | undefined) ?? [];
  const body = def.grid.slice(1) as CellValue[][];

  // Map each spec column to a grid index (by header name, else declared order).
  const cols = spec.columns
    .map((c, specIdx) => {
      let gi = header.findIndex((h) => String(h ?? '') === c.source);
      if (gi === -1) gi = def.columns.indexOf(c.source);
      if (gi === -1) gi = specIdx;
      return { spec: c, gi };
    })
    .filter((c) => c.spec.include);

  const rows = body.map((r) => cols.map((c) => r[c.gi] ?? null));
  return { name: spec.name, headers: cols.map((c) => c.spec.name), rows, totalRows: rows.length };
}

/** The types a spec asks for, one per included column. */
export const typesOf = (spec: SourceSpec): ColType[] => spec.columns.filter((c) => c.include).map((c) => (spec.skipTypeDetection ? 'text' : c.type));

/**
 * Resolve a table + spec into SheetData with coerced values.
 * @param onLoss told of each column where values could not be read as the type
 *   chosen for it, and so became blank.
 */
export function resolveSource(def: TableDef, spec: SourceSpec, onLoss?: (note: string) => void): SheetData {
  const { sheet, losses } = applyTypes(pickColumns(def, spec), typesOf(spec));
  if (onLoss) losses.forEach(onLoss);
  return sheet;
}

/** Read every column as its type. Says what could not be read: a figure that
 *  goes blank in silence is a total that is wrong in silence. */
export function applyTypes(raw: SheetData, asked: ColType[]): { sheet: SheetData; losses: string[] } {
  const types = raw.headers.map((h, i) => {
    const t = asked[i] ?? 'auto';
    return t === 'auto' ? detectColumnType(h, raw.rows.map((r) => r[i] ?? null)) : t;
  });
  const lost = types.map(() => ({ n: 0, example: '' }));
  const rows = raw.rows.map((r) =>
    types.map((t, i) => {
      const v = r[i] ?? null;
      if (v === null || (typeof v === 'string' && v.trim() === '')) return null;
      const out = coerceCell(v, t);
      if (out === null && !lost[i].n++) lost[i].example = String(v).slice(0, 40);
      return out;
    }),
  );
  const losses = lost.flatMap(({ n, example }, i) =>
    n ? [`"${raw.headers[i]}": ${n.toLocaleString()} value${n === 1 ? '' : 's'} could not be read as a ${types[i]} and became blank, such as ${JSON.stringify(example)}.`] : [],
  );
  return { sheet: { ...raw, rows, types }, losses };
}

function coerceCell(v: string | number | boolean, type: ColType): CellValue {
  switch (type) {
    case 'number':
      return readNumber(v);
    case 'boolean': {
      if (typeof v === 'boolean') return v;
      const s = String(v).trim().toLowerCase();
      return BOOL_TRUE.has(s) ? true : BOOL_FALSE.has(s) ? false : null;
    }
    case 'date':
      return readDate(String(v))?.iso ?? null;
    default:
      return String(v);
  }
}

function colLetter(i: number): string {
  let s = '';
  i += 1;
  while (i > 0) {
    const r = (i - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    i = Math.floor((i - 1) / 26);
  }
  return s;
}

export type { SourceColumn };

/**
 * The same cleaning and type detection for a plain sheet, which reaches the
 * notebook without a TableDef and so never passed through buildDefaultSpec.
 * A sheet dropped straight in got raw headers and raw values; a native Excel
 * Table got cleaned ones. Same file, two answers, depending on how it was saved.
 */
export function prepareSheet(raw: SheetData): { raw: SheetData; sheet: SheetData; types: ColType[]; doubts: string[] } {
  const named = { ...raw, headers: sanitizeColumnNames(raw.headers.map(String)) };
  const found = named.headers.map((h, i) => detectColumn(h, named.rows.map((r) => r[i] ?? null)));
  const types = found.map((f) => f.type);
  return { raw: named, sheet: applyTypes(named, types).sheet, types, doubts: found.flatMap((f) => f.doubt ?? []) };
}
