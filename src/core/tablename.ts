// What a table is called in SQL and in Python.
//
// A sheet of a workbook takes the sheet's own name, because that says what it
// holds: "By Product Sales.xlsx" has GLs and Period Filtered, not two of the
// same. The file's name is used when the file has one sheet, and goes in front
// when the sheet's name says nothing ("Sheet3") or two files share it.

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
const SAYS_NOTHING = /^(work)?(sheet|table|tab|page|data|export|results?|output)?[\s_-]*(\(?\d+\)?)?$/i;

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
  let name = label.trim().replace(FILE_TYPE, '').replace(other, '_').replace(/^_+|_+$/g, '').toLowerCase();
  if (!name) name = empty;
  if (/^\d/.test(name)) name = `t_${name}`;
  return name.slice(0, max).replace(/_+$/, '');
};

/** A name SQL takes as it is, with no quotes. */
export const sqlName: Naming = (label) => {
  const name = shape(label, /[^A-Za-z0-9]+/g, SQL_MAX, 'sheet');
  return SQL_WORDS.has(name) ? `${name}_table` : name;
};

/** A name Python takes after "df_". */
export const pyName: Naming = (label) => shape(label, /[^A-Za-z0-9_]+/g, PY_MAX, 'table');

/** The name, or the name with a number if it is taken. Marks it as taken. */
export function claim(name: string, used: Set<string>): string {
  let free = name;
  for (let n = 2; used.has(free); n++) free = `${name}_${n}`;
  used.add(free);
  return free;
}

/** A label for messages, with everything in it. */
export const sourceLabel = ({ file, sheet, table }: NameSource): string => [file, table ?? sheet].filter(Boolean).join(' › ');

/** File and sheet. A long file name gives way, or it would push the sheet out. */
function longLabel({ file, sheet, table }: NameSource): string {
  const own = table ?? sheet ?? '';
  const stem = file.replace(FILE_TYPE, '');
  return own ? `${stem.slice(0, Math.max(10, PY_MAX - own.length - 1))} ${own}` : stem;
}

/**
 * A name for each table waiting to be registered, all different, and none of
 * them in `taken`. `fixed` holds a name already settled, as by a saved query.
 */
export function nameTables(sources: NameSource[], naming: Naming, taken: Iterable<string> = [], fixed: (string | undefined)[] = []): string[] {
  const used = new Set([...taken, ...fixed.filter((n): n is string => n !== undefined)]);
  const short = sources.map((s) => {
    const own = [s.table, s.sheet].find((n) => n !== undefined && !SAYS_NOTHING.test(n.trim()));
    return naming(own ?? longLabel(s));
  });
  return sources.map((s, i) => {
    const set = fixed[i];
    if (set !== undefined) return set;
    const shared = used.has(short[i]) || short.some((n, k) => k !== i && fixed[k] === undefined && n === short[i]);
    return { s, name: shared ? naming(longLabel(s)) : short[i] };
  }).map((x) => (typeof x === 'string' ? x : claim(x.name, used)));
}
