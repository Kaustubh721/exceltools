// Resolve a native table (its sliced grid) + a user SourceSpec into a normal
// SheetData: column selection, renaming, and type coercion (or skip). Pure and
// testable — no SheetJS, no DOM.
import { detectColumnType, readNumber, sanitizeColumnNames } from './coltype';
import { isError } from './errors';
import { readDate, regionOrder, remembered } from './dates';
import type { DateOrder } from './dates';
import type { TableDef, SourceSpec, SourceColumn, ColType, ColumnKind, SheetData, CellValue } from './types';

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
  // The range says where the table starts: in "C4:F120" the data starts in row 5.
  const top = Number(/\d+/.exec(def.ref)?.[0]);
  const fileRows = top ? rows.map((_, i) => top + 1 + i) : undefined;
  return { name: spec.name, headers: cols.map((c) => c.spec.name), rows, totalRows: rows.length, ...(fileRows && { fileRows }), ...(def.source && { source: def.source }) };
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
  const sheetTypes = types.map((t): ColumnKind => (t === 'dmy' || t === 'mdy' ? 'date' : t === 'auto' ? 'text' : t));
  const region = regionOrder();
  const readers = types.map((t) => remembered((v: string | number | boolean) => coerceCell(v, t, region)));
  const lost = types.map(() => ({ n: 0, example: '' }));
  const errors = types.map(() => ({ n: 0, example: '' }));
  const rows = raw.rows.map((r) =>
    types.map((t, i) => {
      const v = r[i] ?? null;
      if (v === null || (typeof v === 'string' && v.trim() === '')) return null;
      const out = t === 'text' ? String(v) : readers[i](v);
      if (out === null) {
        const why = (isError(v) ? errors : lost)[i];
        if (!why.n++) why.example = String(v).slice(0, 40);
      }
      return out;
    }),
  );
  const losses = lost.flatMap(({ n, example }, i) => [
    ...(errors[i].n
      ? [`"${raw.headers[i]}": ${errors[i].n.toLocaleString()} cell${errors[i].n === 1 ? ' holds' : 's hold'} an Excel error, such as ${errors[i].example}, and ${errors[i].n === 1 ? 'is' : 'are'} blank here. Totals leave ${errors[i].n === 1 ? 'it' : 'them'} out.`]
      : []),
    ...(n ? [`"${raw.headers[i]}": ${n.toLocaleString()} value${n === 1 ? '' : 's'} could not be read as a ${sheetTypes[i]} and became blank, such as ${JSON.stringify(example)}.`] : []),
  ]);
  return { sheet: { ...raw, rows, types: sheetTypes }, losses };
}

function coerceCell(v: string | number | boolean, type: ColType, region: DateOrder): CellValue {
  switch (type) {
    case 'number':
      return readNumber(v);
    case 'boolean': {
      if (typeof v === 'boolean') return v;
      const s = String(v).trim().toLowerCase();
      return BOOL_TRUE.has(s) ? true : BOOL_FALSE.has(s) ? false : null;
    }
    case 'date':
    case 'dmy':
    case 'mdy':
      return readDate(String(v), type === 'date' ? region : type)?.iso ?? null;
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
