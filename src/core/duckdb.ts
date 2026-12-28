// Lazy DuckDB-WASM engine for the intermediate tier (Query, Pivot). Everything
// is self-hosted — the .wasm and worker are bundled via Vite `?url` imports, so
// nothing is fetched from a CDN (offline-safe and CSP-clean). We ship the mvp +
// eh bundles only; the coi bundle needs cross-origin isolation that static Pages
// hosting doesn't provide, and the single-threaded bundles work fine without it.
//
// This whole module (and the ~multi-MB wasm) is loaded on demand — it is only
// imported when a Tier-2 tool is opened, keeping the light tools tiny.
import { claim, sqlName } from './tablename';
import * as duckdb from '@duckdb/duckdb-wasm';
import mvp_wasm from '@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm?url';
import mvp_worker from '@duckdb/duckdb-wasm/dist/duckdb-browser-mvp.worker.js?url';
import eh_wasm from '@duckdb/duckdb-wasm/dist/duckdb-eh.wasm?url';
import eh_worker from '@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js?url';
import { sealedWorker } from './sealed-worker';
import { figure } from './transform';
import { isoToSerial } from './dates';
import type { SheetData, CellValue } from './types';

let dbPromise: Promise<duckdb.AsyncDuckDB> | null = null;

async function getDB(): Promise<duckdb.AsyncDuckDB> {
  if (dbPromise) return dbPromise;
  dbPromise = (async () => {
    // selectBundle picks eh vs mvp based on the browser's WASM exception support.
    const bundle = await duckdb.selectBundle({
      mvp: { mainModule: mvp_wasm, mainWorker: mvp_worker },
      eh: { mainModule: eh_wasm, mainWorker: eh_worker },
    });
    const worker = sealedWorker(bundle.mainWorker!, 'classic');
    const logger = new duckdb.ConsoleLogger(duckdb.LogLevel.WARNING);
    const db = new duckdb.AsyncDuckDB(logger, worker);
    await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
    // Left to itself, DuckDB fetches add-ons from its own site when a query uses a
    // JSON or Excel function. The policy blocks that; this stops it from trying.
    const conn = await db.connect();
    await conn.query('SET autoinstall_known_extensions = false; SET autoload_known_extensions = false;');
    await conn.close();
    return db;
  })();
  return dbPromise;
}

/** Turn an arbitrary label into a safe, unique SQL identifier. */
export const tableIdent = (label: string, used: Set<string>): string => claim(sqlName(label), used);

/**
 * Load a sheet as a table. Returns the column names used, which differ from the
 * sheet's own only where it repeats one: SQL cannot tell two "Amount"s apart.
 */
export async function registerSheet(tableName: string, sheet: SheetData): Promise<string[]> {
  const headers = distinctNames(sheet.headers);
  // Types come from sqlType, not from the engine's own CSV sniffing: left to
  // itself it reads the code "00123" as 123, and picks a day/month order for
  // "03-04-2025" without saying so.
  await load(tableName, { ...sheet, headers }, headers.map((_, i) => sqlType(sheet.rows.map((r) => r[i] ?? null))));
  return headers;
}

/** Amount, amount → Amount, amount (2). SQL ignores case in column names. */
export function distinctNames(headers: string[]): string[] {
  const used = new Set<string>();
  return headers.map((h) => {
    let name = h;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${h} (${n})`;
    used.add(name.toLowerCase());
    return name;
  });
}

/** The narrowest type every value in a column fits without losing anything. */
export function sqlType(values: CellValue[]): 'BIGINT' | 'DOUBLE' | 'BOOLEAN' | 'DATE' | 'TIMESTAMP' | 'VARCHAR' {
  const filled = values.filter((v) => v !== null && v !== undefined && v !== '');
  if (!filled.length) return 'VARCHAR';
  if (filled.every((v) => typeof v === 'boolean')) return 'BOOLEAN';
  const nums = filled.map(figure);
  if (nums.every((n) => n !== null)) return nums.every((n) => Number.isSafeInteger(n)) && filled.every((v) => /^-?\d+$/.test(String(v).trim())) ? 'BIGINT' : 'DOUBLE';
  const dates = filled.map(isoToSerial);
  if (dates.every((d) => d !== null)) return dates.some((d) => d!.hasTime) ? 'TIMESTAMP' : 'DATE';
  return 'VARCHAR';
}

/**
 * Register a resolved table with **exact** per-column types. The rows were
 * already coerced by resolveSource, so each column's DuckDB type is read from its
 * values (all-number → DOUBLE, all-boolean → BOOLEAN, a column typed as
 * dates → DATE, else VARCHAR — so a text/skip import stays text). Loaded as all-text CSV then CAST, which keeps
 * types under our strict CSP (Arrow's codegen needs eval, which CSP forbids).
 */
export async function insertTable(tableName: string, sheet: SheetData): Promise<void> {
  await load(tableName, sheet, sheet.headers.map((_, i) => {
    const values = sheet.rows.map((r) => r[i] ?? null);
    const type = sheet.types?.[i];
    if (type === 'text') return 'VARCHAR'; // "00123" is a code however it looks
    return type ? sqlType(values) : columnDuckType(values);
  }));
}

export async function dropTable(tableName: string): Promise<void> {
  const conn = await (await getDB()).connect();
  try {
    await conn.query(`DROP TABLE IF EXISTS "${esc(tableName)}"`);
  } finally {
    await conn.close();
  }
}

async function load(tableName: string, sheet: SheetData, types: string[]): Promise<void> {
  const db = await getDB();
  const fileName = `${tableName}.csv`;
  await db.registerFileText(fileName, toCSV(sheet));
  const selects = sheet.headers
    .map((h, i) => (types[i] === 'VARCHAR' ? `"${esc(h)}"` : `CAST("${esc(h)}" AS ${types[i]}) AS "${esc(h)}"`))
    .join(', ');
  const conn = await db.connect();
  try {
    await conn.query(
      `CREATE OR REPLACE TABLE "${esc(tableName)}" AS ` +
        `SELECT ${selects} FROM read_csv('${fileName}', header=true, all_varchar=true, delim=',', quote='"', escape='"')`,
    );
  } finally {
    await conn.close();
  }
}

function columnDuckType(values: CellValue[]): 'DOUBLE' | 'BOOLEAN' | 'VARCHAR' {
  const nonNull = values.filter((v) => v !== null && v !== undefined);
  if (!nonNull.length) return 'VARCHAR';
  if (nonNull.every((v) => typeof v === 'number')) return 'DOUBLE';
  if (nonNull.every((v) => typeof v === 'boolean')) return 'BOOLEAN';
  return 'VARCHAR';
}

// Every identifier interpolated into SQL goes through this, including ones that
// are sanitised upstream by tableIdent(). Applying it at only some sites is how a
// future caller that skips the sanitiser turns into an injection.
const esc = (id: string) => id.replace(/"/g, '""');

export interface QueryOutcome {
  sheet: SheetData;
  elapsedMs: number;
}

/** The two failures that come from working offline, in plain words. */
export function explainSqlError(message: string): string {
  if (/NetworkError|https?:\/\/\S+' failed/i.test(message) && !/extensions\.duckdb\.org/.test(message)) {
    return 'SQL here cannot open or write to web addresses, so that no data leaves this computer. Download the file yourself and add it as a table.';
  }
  const addOn = /extensions\.duckdb\.org|function signature mismatch/i.test(message) ? 'an' : /in the (\w+) extension/i.exec(message)?.[1];
  if (addOn) {
    return `This uses ${addOn === 'an' ? 'an add-on' : `the "${addOn}" add-on`} of DuckDB, which is not part of this app and is not fetched from the internet. Text, date and number functions work without it.`;
  }
  return message;
}

/** Run a SQL statement and return the result as a SheetData grid. */
export async function runQuery(sql: string): Promise<QueryOutcome> {
  const db = await getDB();
  const conn = await db.connect();
  const started = performance.now();
  try {
    const table = await conn.query(sql).catch((e: unknown) => {
      throw new Error(explainSqlError(e instanceof Error ? e.message : String(e)));
    });
    const headers = table.schema.fields.map((f) => f.name);
    const rows: CellValue[][] = [];
    for (const row of table.toArray()) {
      rows.push(table.schema.fields.map((f) => normalize((row as Record<string, unknown>)[f.name], f.type)));
    }
    return {
      sheet: { name: 'Result', headers, rows, totalRows: rows.length },
      elapsedMs: performance.now() - started,
    };
  } finally {
    await conn.close();
  }
}

export interface TableSchema {
  table: string;
  columns: { name: string; type: string }[];
  rows: number;
}

/** Describe every registered table: columns with real DuckDB types + row count. */
export async function describeTables(): Promise<TableSchema[]> {
  const db = await getDB();
  const conn = await db.connect();
  try {
    const cols = await conn.query(
      `SELECT table_name, column_name, data_type FROM information_schema.columns ` +
        `WHERE table_schema='main' ORDER BY table_name, ordinal_position`,
    );
    const byTable = new Map<string, { name: string; type: string }[]>();
    for (const row of cols.toArray()) {
      const r = row as Record<string, unknown>;
      const t = String(r.table_name);
      if (!byTable.has(t)) byTable.set(t, []);
      byTable.get(t)!.push({ name: String(r.column_name), type: String(r.data_type) });
    }
    const out: TableSchema[] = [];
    for (const [table, columns] of byTable) {
      const cnt = await conn.query(`SELECT COUNT(*) AS n FROM "${esc(table)}"`);
      const n = Number((cnt.toArray()[0] as Record<string, unknown>).n);
      out.push({ table, columns, rows: n });
    }
    return out;
  } finally {
    await conn.close();
  }
}

/**
 * The first few rows of every table, keyed by table name. Real cell values, so
 * only ever fetched when the user explicitly asks to include them.
 */
export async function sampleRows(tables: string[], limit: number): Promise<Map<string, CellValue[][]>> {
  const db = await getDB();
  const conn = await db.connect();
  const out = new Map<string, CellValue[][]>();
  try {
    for (const t of tables) {
      const res = await conn.query(`SELECT * FROM "${esc(t)}" LIMIT ${Math.max(1, Math.floor(limit))}`);
      out.set(t, res.toArray().map((row) => res.schema.fields.map((f) => normalize((row as Record<string, unknown>)[f.name], f.type))));
    }
  } finally {
    await conn.close();
  }
  return out;
}

/**
 * Plain-text schema for handing to an AI assistant — written so a non-engineer
 * can paste it plus a request and get working SQL back.
 *
 * `samples` adds the first rows of each table under its columns. Types alone do
 * not say that a date arrives as "31-03-2025" or an amount as text with a
 * currency prefix, and that is exactly what the generated SQL trips over.
 */
export function schemaText(schemas: TableSchema[], samples?: Map<string, CellValue[][]>): string {
  const lines: string[] = [
    'I have these tables in a SQL database (DuckDB syntax). Please write SQL for my request using exactly these table and column names:',
    '',
  ];
  if (samples?.size) {
    lines.push(
      'Sample rows are shown under each table so you can see how the values are actually written. They are a preview only — write SQL against the whole table, not these rows.',
      '',
    );
  }
  for (const s of schemas) {
    lines.push(`Table "${s.table}" (${s.rows.toLocaleString()} rows):`);
    for (const c of s.columns) lines.push(`  - "${c.name}" ${c.type}`);
    const rows = samples?.get(s.table);
    if (rows?.length) {
      lines.push(`  First ${rows.length} row${rows.length === 1 ? '' : 's'}:`);
      lines.push(`    ${s.columns.map((c) => c.name).join(' | ')}`);
      for (const r of rows) lines.push(`    ${r.map(sampleCell).join(' | ')}`);
    }
    lines.push('');
  }
  return lines.join('\n').trimEnd() + '\n';
}

/** Long free text is cut: an assistant needs the shape of a value, not an essay. */
function sampleCell(v: CellValue): string {
  if (v === null || v === undefined || v === '') return '';
  const s = String(v);
  return s.length > 60 ? `${s.slice(0, 57)}…` : s;
}

/** Drop every user table — used when a tool reloads a fresh set of files. */
export async function resetTables(): Promise<void> {
  if (!dbPromise) return;
  const db = await getDB();
  const conn = await db.connect();
  try {
    const tables = await conn.query(`SELECT table_name FROM information_schema.tables WHERE table_schema='main'`);
    for (const row of tables.toArray()) {
      const name = (row as Record<string, unknown>).table_name as string;
      await conn.query(`DROP TABLE IF EXISTS "${esc(name)}"`);
    }
  } finally {
    await conn.close();
  }
}

// ---- helpers ---------------------------------------------------------------

// Convert Arrow/DuckDB cell values into plain JS primitives for the grid and
// downstream serialization.
function normalize(v: unknown, type: unknown): CellValue {
  if (v === null || v === undefined) return null;
  const kind = String(type);
  // A DECIMAL arrives as a bare whole number in 32-bit words, with the position
  // of its point held by the column type. Printed as it comes, 1.25 reads as 125.
  if (kind.startsWith('Decimal') && ArrayBuffer.isView(v)) {
    const words = v as Uint32Array;
    let n = 0n;
    for (let i = words.length - 1; i >= 0; i--) n = (n << 32n) | BigInt(words[i]);
    n = BigInt.asIntN(words.length * 32, n);
    const { scale } = type as { scale: number };
    const digits = String(n < 0n ? -n : n).padStart(scale + 1, '0');
    const at = digits.length - scale;
    return Number(`${n < 0n ? '-' : ''}${digits.slice(0, at)}.${digits.slice(at)}`);
  }
  // Arrow hands dates over as milliseconds; only the column type says so.
  if (/^(Date|Timestamp)/.test(kind) && (typeof v === 'number' || typeof v === 'bigint')) {
    return new Date(Number(v)).toISOString().slice(0, 19).replace('T', ' ').replace(' 00:00:00', '');
  }
  if (typeof v === 'bigint') {
    // Keep exact integers as numbers when safe, else fall back to string.
    return v >= BigInt(Number.MIN_SAFE_INTEGER) && v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v.toString();
  }
  if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string') return v;
  return String(v);
}

function toCSV(sheet: SheetData): string {
  // Named apart from the module's `esc`, which quotes SQL identifiers — two
  // escapers with the same name and different rules is a bug waiting to happen.
  // A blank in a one-column table would otherwise be a blank line, which is
  // skipped, and the row lost.
  const blank = sheet.headers.length === 1 ? '""' : '';
  const csvField = (v: CellValue) => {
    if (v === null || v === undefined || v === '') return blank;
    const s = String(v);
    return /[",\n\r]|^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = sheet.headers.map(csvField).join(',');
  const body = sheet.rows.map((r) => sheet.headers.map((_, i) => csvField(r[i] ?? null)).join(',')).join('\n');
  return body ? `${head}\n${body}` : head;
}
