// What a table is called in SQL and in Python.
//
// File and sheet, with a capital on each word: By_Product_Sales_GLs. It says
// where the rows came from, and two files with a sheet of one name stay apart.
// A file with one sheet gives the file's name alone.
//
// SQL takes GLS and gls for one name and Python does not, so two names that
// differ only in capitals are never given out.

/** Where a table comes from. */
export interface NameSource {
  file: string;
  /** Left out when it is the only sheet with data in the file. */
  sheet?: string;
  /** The name of an Excel Table. */
  table?: string;
}

export type Naming = (label: string) => string;

const FILE_TYPE = /\.(xlsx|xlsm|xlsb|xls|ods|csv|tsv|txt|pdf)$/i;

const SQL_MAX = 60;
const PY_MAX = 50;

/** Words DuckDB will not take as a table name without quotes: the reserved and
 *  type_function ones of duckdb_keywords(). */
const SQL_WORDS = new Set(
  ('all analyse analyze and anti any array as asc asof asymmetric authorization binary both case cast check collate collation column columns ' +
    'concurrently constraint create cross default deferrable desc describe distinct do else end except false fetch for foreign freeze from full ' +
    'generated glob grant group having ilike in initially inner intersect into is isnull join lateral leading left like limit map natural not ' +
    'notnull null offset on only or order outer overlaps pivot pivot_longer pivot_wider placing positional primary qualify references returning ' +
    'right select semi show similar some struct summarize symmetric table tablesample then to trailing true try_cast union unique unpivot using ' +
    'variadic verbose when where window with').split(' '),
);

const shape = (label: string, other: RegExp, max: number, empty: string): string => {
  let name = label.trim().replace(FILE_TYPE, '').replace(other, '_').replace(/^_+|_+$/g, '');
  if (!name) name = empty;
  if (/^\d/.test(name)) name = `t_${name}`;
  return name.slice(0, max).replace(/_+$/, '');
};

/** A name SQL takes as it is, with no quotes. Capitals stay as they were typed. */
export const sqlName: Naming = (label) => {
  const name = shape(label, /[^A-Za-z0-9]+/g, SQL_MAX, 'sheet');
  return SQL_WORDS.has(name.toLowerCase()) ? `${name}_table` : name;
};

/** A name Python takes after "df_". */
export const pyName: Naming = (label) => shape(label, /[^A-Za-z0-9_]+/g, PY_MAX, 'table');

/** The name, or the name with a number if it is taken. Marks it as taken. */
export function claim(name: string, used: Set<string>): string {
  const lower = new Set([...used].map((u) => u.toLowerCase()));
  let free = name;
  for (let n = 2; lower.has(free.toLowerCase()); n++) free = `${name}_${n}`;
  used.add(free);
  return free;
}

/** A label for messages, with everything in it. */
export const sourceLabel = ({ file, sheet, table }: NameSource): string => [file, table ?? sheet].filter(Boolean).join(' › ');

/** File, then sheet. A long file name gives way, or it would push the sheet out. */
function fullLabel({ file, sheet, table }: NameSource): string {
  const own = table ?? sheet ?? '';
  const stem = file.replace(FILE_TYPE, '');
  if (sqlName(own).toLowerCase() === sqlName(stem).toLowerCase()) return own; // Sales, not Sales_Sales
  return own ? `${stem.slice(0, Math.max(10, PY_MAX - own.length - 1))} ${own}` : stem;
}

/** By_Product_Sales_GLs: a capital on each word, and those already there kept. */
const capitals = (name: string): string => name.replace(/(^|_)([a-z])/g, (_, gap: string, c: string) => gap + c.toUpperCase());

/**
 * A name for each table waiting to be registered, all different, and none of
 * them in `taken`. `fixed` holds a name already settled, as by a saved query.
 */
export function nameTables(sources: NameSource[], naming: Naming, taken: Iterable<string> = [], fixed: (string | undefined)[] = []): string[] {
  const used = new Set([...taken, ...fixed.filter((n): n is string => n !== undefined)]);
  return sources.map((s, i) => fixed[i] ?? claim(capitals(naming(fullLabel(s))), used));
}
