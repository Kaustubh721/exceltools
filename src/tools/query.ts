// Query (SQL) — intermediate tier. Drop one or more spreadsheets, each sheet
// becomes a DuckDB table, then run arbitrary SQL (joins, filters, aggregation)
// entirely in-browser. Results preview in the grid and download locally.
import { createDropzone } from '../ui/dropzone';
import { createDataGrid } from '../ui/datagrid';
import { toast } from '../ui/toast';
import { openDataPanel, closeDataPanel } from '../app/shell';
import { el, button, selectField } from '../ui/controls';
import { createSourceBar } from '../ui/toolchrome';
import { tableSetupCard, type SourceSetup } from '../ui/source-setup';
import { headerField } from '../ui/headerpick';
import { parseFile } from '../core/parser';
import { pickColumns, typesOf } from '../core/source';
import { buildBase, tableSteps, tableTallies, type BaseTable } from '../core/prepare';
import { checkResult, limitOf, tablesInSql, type Control } from '../core/sanity';
import { openTableManager, tableNotes } from '../ui/tablemanager';
import { sanityBlock } from '../ui/sanity';
import { handOver as handOverFile } from '../ui/checks';
import { buildSheet } from '../ui/deliver';
import type { SheetData, ExportFormat, TableDef } from '../core/types';

const PREVIEW_ROWS = 5000;
// Enough rows for an assistant to see how dates, amounts and codes are written,
// few enough that a careless paste is not a data dump.
const AI_SAMPLE_ROWS = 5;

/** A table in the engine. One made by a query remembers the query, so that it
 *  can be made again when a table it reads is cleaned differently. */
type Table = BaseTable & { made?: { sql: string; reads: string[] } };

interface PendingSheet {
  sheet: SheetData;
  source: string;
  defaultName: string;
}

let tables: Table[] = [];
let pendingTables: TableDef[] = [];
let pendingSheets: PendingSheet[] = [];
let engineReady = false;
/** Kept between runs: a check that must hold should not need adding again. */
let controls: Control[] = [];

/**
 * Mount the SQL workspace into `root`.
 *
 * DuckDB keeps the registered tables in the engine, which outlives this DOM, so
 * resetting the list on every mount lost the *record* of tables that were still
 * there — leave for the privacy page, come back, and your data had apparently
 * vanished while the engine could still query it.
 */
export function mountQuery(root: HTMLElement): void {
  const resuming = tables.length > 0 || pendingTables.length > 0 || pendingSheets.length > 0;
  if (!resuming) {
    tables = [];
    pendingTables = [];
    pendingSheets = [];
    engineReady = false;
    controls = [];
  }
  root.innerHTML = `
    <div class="tool-body">
      <div id="dz"></div>
      <div id="setup"></div>
      <div id="manage"></div>
      <div id="editor"></div>
      <div id="result"></div>
    </div>`;

  renderDropzone(root, !tables.length);
  if (resuming) {
    renderSetup(root);
    void renderSchema();
    renderEditor(root);
  }
}

/**
 * The drop area is onboarding. Once tables are registered it shrinks to a line
 * saying what is loaded, which is ~200px back for the editor and its results —
 * with "Add more files" to bring it back. Same collapse the notebook uses.
 */
function renderDropzone(root: HTMLElement, expanded: boolean): void {
  const host = root.querySelector<HTMLElement>('#dz')!;
  host.innerHTML = '';
  if (expanded || !tables.length) {
    host.append(
      createDropzone({
        multiple: true,
        onError: (m) => toast(m, 'error'),
        onWarning: (m) => toast(m, 'warning', 7000),
        onFiles: (files) => addFiles(root, files),
      }),
    );
    return;
  }
  host.append(
    createSourceBar({
      summary: `${tables.length} table${tables.length === 1 ? '' : 's'} ready`,
      items: tables.map((t) => ({ name: t.name, meta: `${t.sheet.totalRows.toLocaleString()} rows` })),
      addLabel: '＋ Add more files',
      onAdd: () => renderDropzone(root, true),
    }),
  );
}

async function addFiles(root: HTMLElement, files: File[]): Promise<void> {
  const setupHost = root.querySelector<HTMLElement>('#setup')!;
  setupHost.innerHTML = `<div class="loading">Reading files…</div>`;

  for (const file of files) {
    try {
      const wb = await parseFile(file);
      if (wb.tables.length) {
        // File defines Excel Tables → those are the source of truth.
        pendingTables.push(...wb.tables);
      } else {
        for (const sheet of wb.sheets) {
          const label = wb.sheets.length > 1 ? `${file.name}_${sheet.name}` : file.name;
          pendingSheets.push({ sheet, source: file.name, defaultName: label });
        }
      }
    } catch (e) {
      toast(`Skipped "${file.name}": ${msg(e)}`, 'error', 8000);
    }
  }
  engineReady = true;
  renderSetup(root);
  void renderSchema();
  renderEditor(root);
}

// Staged registration: every source (plain sheet or Excel Table) is listed for
// the user to include/exclude and rename before anything is registered.
function renderSetup(root: HTMLElement): void {
  const host = root.querySelector<HTMLElement>('#setup')!;
  host.innerHTML = '';
  if (!pendingTables.length && !pendingSheets.length) return;

  // Plain sheets: one compact row each — include + name.
  const sheetRows = pendingSheets.map((p) => {
    const include = el('input', { type: 'checkbox' }) as HTMLInputElement;
    include.checked = true;
    const name = el('input', { class: 'field-input col-name' }) as HTMLInputElement;
    name.value = p.defaultName.replace(/\.[^.]+$/, '');
    const meta = el('span', { class: 'file-meta' });
    const headHost = el('span');
    const showHeader = () => {
      meta.textContent = `${p.sheet.headers.length} cols · ${p.sheet.totalRows.toLocaleString()} rows`;
      headHost.replaceChildren(
        headerField(p.sheet, (s) => {
          p.sheet = s;
          showHeader();
        }, `Header row in ${p.source}`),
      );
    };
    showHeader();
    const row = el('div', { class: 'col-row sheet-stage-row' }, [
      el('label', { class: 'checkbox' }, [include, el('span', { class: 'col-src' }, [p.source + (p.sheet.name !== p.source ? ` › ${p.sheet.name}` : '')])]),
      name,
      headHost,
      meta,
    ]);
    return { p, include, name, row };
  });

  // Excel Tables: full setup cards (columns + types).
  const setups: SourceSetup[] = pendingTables.map((def) => tableSetupCard(def));

  const total = sheetRows.length + setups.length;
  const registerBtn = button(`Register ${total} table(s)`, async () => {
    const duck = await import('../core/duckdb');
    const used = new Set(tables.map((t) => t.name));
    for (const r of sheetRows) {
      if (!r.include.checked) continue;
      try {
        const name = duck.tableIdent(r.name.value.trim() || r.p.defaultName, used);
        const base = buildBase(name, { ...r.p.sheet, headers: duck.distinctNames(r.p.sheet.headers) }, { keepNumbers: true });
        await duck.insertTable(name, base.sheet);
        tables.push(base);
      } catch (e) {
        toast(`Could not register "${r.name.value}": ${msg(e)}`, 'error', 8000);
      }
    }
    for (const s of setups) {
      if (!s.isIncluded()) continue;
      const spec = s.getSpec();
      try {
        const name = duck.tableIdent(spec.name, used);
        const base = buildBase(name, pickColumns(s.def, spec), { types: typesOf(spec), quiet: spec.skipTypeDetection });
        await duck.insertTable(name, base.sheet);
        tables.push(base);
      } catch (e) {
        toast(`Could not register table "${spec.name}": ${msg(e)}`, 'error', 8000);
      }
    }
    pendingTables = [];
    pendingSheets = [];
    renderSetup(root);
    await renderSchema();
    renderEditor(root);
    // You are working now — the onboarding chrome gets out of the way.
    renderDropzone(root, false);
    const look = tables.reduce((n, t) => n + t.notes.length, 0);
    if (look) toast(`Ready, but ${look} column${look === 1 ? ' needs' : 's need'} a look first. See the Your data panel.`, 'warning', 9000);
    else toast('Tables registered.', 'success', 3000);
  });

  const children: (Node | string)[] = [
    el('div', { class: 'file-list-head' }, ['Choose tables to register — untick to skip, rename as needed']),
  ];
  if (sheetRows.length) {
    children.push(
      el('div', { class: 'source-card' }, [
        el('div', { class: 'col-editor' }, [
          el('div', { class: 'col-row sheet-stage-row col-row-head' }, [
            el('span', {}, ['Include · source']),
            el('span', {}, ['Table name']),
            el('span', {}, ['Header row']),
            el('span', {}, ['Size']),
          ]),
          ...sheetRows.map((r) => r.row),
        ]),
      ]),
    );
  }
  if (setups.length) children.push(el('div', { class: 'setup-cards' }, setups.map((s) => s.el)));
  children.push(el('div', { class: 'config-bar' }, [registerBtn]));
  host.append(...children);
}

async function renderSchema(): Promise<void> {
  if (!tables.length) {
    closeDataPanel();
    return;
  }
  const host = openDataPanel({ title: 'Your data', label: 'Table schema reference' });
  host.innerHTML = '';

  // Real types from DuckDB — the reference users paste into an AI assistant.
  const duck = await import('../core/duckdb');
  let schemas: import('../core/duckdb').TableSchema[] = [];
  try {
    schemas = await duck.describeTables();
  } catch {
    // Fall back to name-only pills if describe fails.
  }

  // Two buttons rather than one with a tick-box: the second puts real cell
  // values from the file on the clipboard, and that is a decision the user
  // should make by choosing it, not by leaving a checkbox as they found it.
  const copy = async (withRows: boolean, note: string): Promise<void> => {
    if (!schemas.length) {
      await handOver(tables.map((t) => `Table "${t.name}": ${t.sheet.headers.join(', ')}`).join('\n'), note);
      return;
    }
    const samples = withRows ? await duck.sampleRows(schemas.map((s) => s.table), AI_SAMPLE_ROWS) : undefined;
    await handOver(duck.schemaText(schemas, samples), note);
  };

  const handOver = async (text: string, note: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      toast(note, 'success', 7000);
    } catch {
      // Clipboard can be blocked; show the text for manual copy.
      const ta = el('textarea', { class: 'sql-editor', rows: '10' }) as HTMLTextAreaElement;
      ta.value = text;
      host.append(ta);
      ta.select();
      toast('Select and copy the text below.', 'info', 5000);
    }
  };

  const copyBtn = button('Copy schema for AI', () => void copy(
    false,
    'Copied: your table and column names, no data. Paste it into your AI assistant along with what you want.',
  ), 'btn-ghost');
  copyBtn.title = 'Table names, column names and column types only — no cell values leave this panel';

  const copyRowsBtn = button(`Copy with first ${AI_SAMPLE_ROWS} rows`, () => void copy(
    true,
    `Copied, including the first ${AI_SAMPLE_ROWS} rows of each table — real data from your file. Check what you are pasting if the assistant is outside your firm.`,
  ), 'btn-ghost');
  copyRowsBtn.title = `Adds the first ${AI_SAMPLE_ROWS} rows of each table, so the assistant can see how dates, amounts and codes are actually written`;

  // The panel is already titled "Your data"; this says the one thing the title
  // does not — that these names are what your SQL has to say.
  const head = el('div', { class: 'schema-head' }, [
    el('div', { class: 'panel-hint' }, ['Use these names in your SQL']),
    el('div', { class: 'schema-copy' }, [copyBtn, copyRowsBtn]),
  ]);

  const list = el('div', { class: 'schema-detail' });
  if (schemas.length) {
    for (const s of schemas) {
      list.append(
        // Open by default — the schema is a live reference while writing SQL.
        el('details', { class: 'schema-block', open: '' }, [
          el('summary', {}, [
            el('span', { class: 'schema-name' }, [s.table]),
            el('span', { class: 'schema-meta' }, [` — ${s.rows.toLocaleString()} rows · ${s.columns.length} columns`]),
            ...(tables.some((t) => t.name === s.table) ? [manageButton(s.table)] : []),
          ]),
          ...tables.filter((t) => t.name === s.table).flatMap((t) => tableNotes(t, () => manage(t.name))),
          el('div', { class: 'schema-cols-list' },
            s.columns.map((c) => el('div', { class: 'schema-col' }, [
              el('span', { class: 'schema-col-name' }, [c.name]),
              el('span', { class: 'schema-col-type' }, [c.type]),
            ])),
          ),
        ]),
      );
    }
  } else {
    for (const t of tables) {
      list.append(
        el('div', { class: 'schema-table' }, [
          el('span', { class: 'schema-name' }, [t.name]),
          el('span', { class: 'schema-meta' }, [` — ${t.sheet.totalRows.toLocaleString()} rows`]),
        ]),
      );
    }
  }
  host.append(head, list);
}

function manageButton(name: string): HTMLElement {
  const b = button('Manage', () => manage(name), 'btn-ghost schema-manage');
  b.title = `Clean, rename columns, set types or remove ${name}`;
  b.addEventListener('click', (e) => e.preventDefault());
  return b;
}

function manage(name: string): void {
  const root = document.querySelector<HTMLElement>('#manage')?.parentElement;
  const table = tables.find((t) => t.name === name);
  if (!root || !table) return;
  const host = root.querySelector<HTMLElement>('#manage')!;
  const refresh = async (): Promise<void> => {
    staleResult(root);
    await renderSchema();
    renderDropzone(root, !tables.length);
    if (!tables.length) renderEditor(root);
  };
  void import('../core/duckdb').then((duck) =>
    openTableManager(host, table, {
      keepNumbers: true,
      columnNames: (asked) => duck.distinctNames(asked),
      tableName: (asked) => (asked === name ? name : duck.tableIdent(asked, new Set(tables.map((t) => t.name).filter((n) => n !== name)))),
      apply: async (next) => {
        await duck.insertTable(next.name, next.sheet);
        if (next.name !== name) await duck.dropTable(name);
        tables[tables.indexOf(table)] = { ...next, made: table.made };
        await remake(new Set([name, next.name]));
        await refresh();
        toast(`"${next.name}" updated. Run your query again.`, 'success', 5000);
      },
      remove: () => {
        if (!confirm(`Remove "${name}"? Queries that use it will stop working until you add it again.`)) return;
        void (async () => {
          await duck.dropTable(name);
          tables = tables.filter((t) => t !== table);
          host.innerHTML = '';
          await refresh();
          toast(`"${name}" removed.`, 'info', 4000);
        })();
      },
    }),
  );
}

/** Make again every table built by a query from one that has just changed. */
async function remake(changed: Set<string>): Promise<void> {
  const duck = await import('../core/duckdb');
  for (const [i, t] of tables.entries()) {
    if (!t.made?.reads.some((r) => changed.has(r))) continue;
    try {
      const { sheet } = await duck.runQuery(t.made.sql);
      const same = sheet.headers.join('\n') === t.from.join('\n');
      const next = buildBase(t.name, { ...sheet, headers: same ? t.raw.headers : sheet.headers }, { keepNumbers: true, from: sheet.headers, ...(same && { steps: t.steps, types: t.types }) });
      await duck.insertTable(t.name, next.sheet);
      tables[i] = { ...next, made: t.made };
    } catch (e) {
      tables[i] = { ...t, notes: [`This table could not be made again after ${[...changed].join(' / ')} changed, so it holds the old rows: ${msg(e)}`] };
    }
    changed.add(t.name);
  }
}

/** The tables a query reads, and the ones those were made from. */
function tablesBehind(sql: string): Table[] {
  const found = new Set<string>();
  const add = (names: string[]): void => {
    for (const n of names) {
      if (found.has(n)) continue;
      found.add(n);
      add(tables.find((t) => t.name === n)?.made?.reads ?? []);
    }
  };
  add(tablesInSql(sql, tables.map((t) => t.name)));
  return tables.filter((t) => found.has(t.name));
}

function staleResult(root: HTMLElement): void {
  const host = root.querySelector<HTMLElement>('#result')!;
  if (!host.querySelector('.sheet-meta') || host.querySelector('.nb-stale')) return;
  host.prepend(el('p', { class: 'nb-stale', role: 'status' }, ['Your data has changed since this ran. Run it again.']));
}

function renderEditor(root: HTMLElement): void {
  const host = root.querySelector<HTMLElement>('#editor')!;
  host.innerHTML = '';
  if (!engineReady || !tables.length) return;

  const ta = el('textarea', { class: 'sql-editor', spellcheck: 'false', rows: '5' }) as HTMLTextAreaElement;
  ta.value = `SELECT *\nFROM ${tables[0].name}\nLIMIT 100;`;

  const runBtn = button('Run query  (Ctrl/⌘+Enter)', () => run(root, ta.value));
  ta.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      run(root, ta.value);
    }
  });

  host.append(
    el('div', { class: 'file-list-head' }, ['SQL']),
    ta,
    el('div', { class: 'config-bar' }, [runBtn]),
  );
}

async function run(root: HTMLElement, sql: string): Promise<void> {
  const resultHost = root.querySelector<HTMLElement>('#result')!;
  const trimmed = sql.trim();
  if (!trimmed) return;
  resultHost.innerHTML = `<div class="loading">Running…</div>`;
  try {
    const duck = await import('../core/duckdb');
    const { sheet, elapsedMs } = await duck.runQuery(trimmed);
    renderResult(root, trimmed, sheet, elapsedMs);
    // CREATE, UPDATE and the like change what the panel describes.
    if (/^\s*(?:create|drop|alter|insert|update|delete)\b/i.test(trimmed)) void renderSchema();
  } catch (e) {
    resultHost.innerHTML = '';
    resultHost.append(el('div', { class: 'sql-error' }, [`SQL error: ${msg(e)}`]));
  }
}

function renderResult(root: HTMLElement, sql: string, sheet: SheetData, elapsedMs: number): void {
  const host = root.querySelector<HTMLElement>('#result')!;
  host.innerHTML = '';
  const meta = el('div', { class: 'sheet-meta' }, [
    `${sheet.totalRows.toLocaleString()} row(s) · ${sheet.headers.length} column(s) · ${elapsedMs.toFixed(0)} ms` +
      (sheet.totalRows > PREVIEW_ROWS ? ` (showing first ${PREVIEW_ROWS.toLocaleString()})` : ''),
  ]);
  const bases = tablesBehind(sql);
  const limit = limitOf(sql);
  const checks = el('div');

  const dl = selectField('Download as', [
    { value: 'csv', label: 'CSV (.csv)' },
    { value: 'xlsx', label: 'Excel (.xlsx)' },
    { value: 'json', label: 'JSON (.json)' },
  ], 'csv');
  const dlBtn = button('Download result', async () => {
    const old = host.querySelector('.nb-stale');
    if (old && !confirm('Your data has changed since this ran. Download the old result anyway?')) return;
    try {
      await handOverFile(
        checks,
        {
          inputs: [sheet],
          results: [sheet],
          totals: true,
          sources: bases.filter((t) => !t.made).map((t) => t.raw),
          tallies: tableTallies(bases),
          findings: [{ label: 'Result', items: checkResult(sheet, bases, controls, limit) }],
          steps: [
            ...tableSteps(bases),
            ...bases.flatMap((t) => (t.made ? [`Table ${t.name} made by: ${t.made.sql}`] : [])),
            `Query: ${sql}`,
            ...(old ? ['Downloaded although the data changed after the query ran'] : []),
          ],
        },
        await buildSheet(sheet, dl.select.value as ExportFormat, 'query_result'),
      );
    } catch (e) {
      toast(`Could not build the file: ${msg(e)}`, 'error', 7000);
    }
  });

  const keep = el('input', { class: 'field-input', placeholder: 'Name for a new table', 'aria-label': 'Name for a new table' });
  const keepBtn = button('Save as table', async () => {
    if (host.querySelector('.nb-stale')) return toast('Your data has changed since this ran. Run it again first.', 'warning', 5000);
    const duck = await import('../core/duckdb');
    if (!keep.value.trim()) {
      toast('Type a name for the table first.', 'warning');
      return keep.focus();
    }
    try {
      // Including any the user made with CREATE TABLE, which this would replace.
      const taken = (await duck.describeTables()).map((t) => t.table);
      const name = duck.tableIdent(keep.value.trim(), new Set([...taken, ...tables.map((t) => t.name)]));
      const base = buildBase(name, { ...sheet, headers: duck.distinctNames(sheet.headers) }, { keepNumbers: true });
      await duck.insertTable(name, base.sheet);
      tables.push({ ...base, made: { sql: sql.replace(/;\s*$/, ''), reads: tablesInSql(sql, tables.map((t) => t.name)) } });
      keep.value = '';
      await renderSchema();
      renderDropzone(root, false);
      toast(`"${name}" is ready to use in your next query. It is made again if you change the tables it reads.`, 'success', 6000);
    } catch (e) {
      toast(`Could not save the table: ${msg(e)}`, 'error', 7000);
    }
  }, 'btn-ghost');
  keepBtn.title = 'Use this result as a table in your next query';

  host.append(meta, el('div', { class: 'config-bar' }, [dl.wrap, dlBtn, el('div', { class: 'save-table' }, [keep, keepBtn])]), checks);
  if (sheet.rows.length) {
    const view: SheetData = sheet.rows.length > PREVIEW_ROWS ? { ...sheet, rows: sheet.rows.slice(0, PREVIEW_ROWS) } : sheet;
    host.append(sanityBlock({ result: sheet, bases, controls, limit, onChange: (next) => (controls = next) }), createDataGrid(view));
  } else {
    host.append(el('div', { class: 'empty' }, ['Query returned no rows.']));
  }
}

function msg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
