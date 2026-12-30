// Query (SQL) — intermediate tier. Drop one or more spreadsheets, each sheet
// becomes a DuckDB table, then run arbitrary SQL (joins, filters, aggregation)
// entirely in-browser. Results preview in the grid and download locally.
import { createDropzone } from '../ui/dropzone';
import { createDataGrid } from '../ui/datagrid';
import { toast } from '../ui/toast';
import { openDataPanel, closeDataPanel } from '../app/shell';
import { el, button, selectField } from '../ui/controls';
import { createSourceBar } from '../ui/toolchrome';
import { keepNames, tableSetupCard, type SourceSetup } from '../ui/source-setup';
import { headerField } from '../ui/headerpick';
import { isFrom, isWaiting, openFile, type OpenFile } from '../core/workspace';
import { passOn } from '../ui/passon';
import type { Run } from '../core/evidence';
import { buildDefaultSpec, pickColumns, typesOf } from '../core/source';
import { buildBase, tableSteps, tableTallies, type BaseTable } from '../core/prepare';
import { checkResult, limitOf, tablesInSql, type Control } from '../core/sanity';
import { closeTableView, leaveTableView, markOpenTable, openTableManager, showColumn } from '../ui/tablemanager';
import { copyButtons, tableList, type ListedTable } from '../ui/tablelist';
import { sanityBlock } from '../ui/sanity';
import { handOver as handOverFile } from '../ui/checks';
import { buildSheet } from '../ui/deliver';
import { savedList, savedOn } from '../ui/saved';
import { keepSetup, matchTables, refit, savedQueries, type SavedQuery } from '../core/savedquery';
import { withHeader } from '../core/header';
import { nameTables, sourceLabel, sqlName, type NameSource } from '../core/tablename';
import type { SheetData, ExportFormat, TableDef } from '../core/types';

const PREVIEW_ROWS = 5000;
// Enough rows for an assistant to see how dates, amounts and codes are written,
// few enough that a careless paste is not a data dump.
const AI_SAMPLE_ROWS = 5;

/** A table in the engine. One made by a query remembers the query, so that it
 *  can be made again when a table it reads is cleaned differently. */
type Table = BaseTable & { made?: { sql: string; reads: string[] }; file?: PendingSheet };

interface PendingSheet {
  sheet: SheetData;
  source: string;
  from: NameSource;
  /** The table of the saved query this sheet looks like. */
  as?: string;
  /** Columns the user left out of it. */
  left?: string[];
}

let tables: Table[] = [];
let pendingTables: TableDef[] = [];
let pendingSheets: PendingSheet[] = [];
let engineReady = false;
/** Kept between runs: a check that must hold should not need adding again. */
let controls: Control[] = [];
/** The query as typed, so that adding a file or leaving the page keeps it. */
let sqlText = '';
/** The saved query in use, and what could not be settled about its files. */
let work: SavedQuery | null = null;
let unsure: string[] = [];
/** True once it has been taken up for new files, rather than just saved. */
let reused = false;

/**
 * Mount the SQL workspace into `root`.
 *
 * DuckDB keeps the registered tables in the engine, which outlives this DOM, so
 * resetting the list on every mount lost the *record* of tables that were still
 * there — leave for the privacy page, come back, and your data had apparently
 * vanished while the engine could still query it.
 */
export function mountQuery(root: HTMLElement): void {
  const resuming = tables.length > 0 || pendingTables.length > 0 || pendingSheets.length > 0 || work !== null;
  if (!resuming) {
    tables = [];
    pendingTables = [];
    pendingSheets = [];
    engineReady = false;
    controls = [];
    sqlText = '';
  }
  root.innerHTML = `
    <div class="tool-body">
      <div id="saved"></div>
      <div id="work"></div>
      <div id="dz"></div>
      <div id="setup"></div>
      <div id="manage"></div>
      <div id="editor"></div>
      <div id="result"></div>
    </div>`;

  renderSaved(root);
  renderDropzone(root, !tables.length || isWaiting('query'));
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
        isUsed: isStaged,
        isEmpty: () => !tables.length && !pendingTables.length && !pendingSheets.length,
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

/** Waiting to be registered, so not to be offered again. */
const isStaged = (f: OpenFile): boolean => pendingSheets.some((p) => isFrom(p.sheet.source, f)) || pendingTables.some((t) => isFrom(t.source, f));

async function addFiles(root: HTMLElement, files: File[]): Promise<void> {
  leaveTableView();
  const setupHost = root.querySelector<HTMLElement>('#setup')!;
  setupHost.innerHTML = `<div class="loading">Reading files…</div>`;

  for (const file of files) {
    try {
      const wb = await openFile(file);
      if (wb.tables.length) {
        // File defines Excel Tables → those are the source of truth.
        pendingTables.push(...wb.tables);
      } else {
        for (const sheet of wb.sheets) {
          pendingSheets.push({ sheet, source: file.name, from: { file: file.name, ...(wb.sheets.length > 1 && { sheet: sheet.name }) } });
        }
      }
    } catch (e) {
      toast(`Skipped "${file.name}": ${msg(e)}`, 'error', 8000);
    }
  }
  engineReady = true;
  matchPending();
  renderWork(root);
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

  const taken = tables.map((t) => t.name);
  const names = nameTables([...pendingSheets.map((p) => p.from), ...pendingTables.map(tableSource)], sqlName, taken, pendingSheets.map((p) => p.as));

  // Plain sheets: one compact row each — include + name.
  const sheetRows = pendingSheets.map((p, i) => {
    const include = el('input', { type: 'checkbox' }) as HTMLInputElement;
    // With a saved query in use, a sheet it does not know is usually a notes tab.
    include.checked = !work || p.as !== undefined;
    const name = el('input', { class: 'field-input col-name' }) as HTMLInputElement;
    name.value = names[i];
    name.setAttribute('aria-label', `Table name for ${sourceLabel(p.from)}`);
    const meta = el('span', { class: 'file-meta' });
    const headHost = el('span');
    const showHeader = () => {
      meta.textContent = `${work && !p.as ? 'Not in the saved query · ' : ''}${p.sheet.headers.length} cols · ${p.sheet.totalRows.toLocaleString()} rows`;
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
  const setups: SourceSetup[] = pendingTables.map((def, i) => tableSetupCard(def, names[pendingSheets.length + i]));
  keepNames([...sheetRows.map((r) => r.name), ...setups.map((s) => s.nameInput)], sqlName, taken);

  const total = sheetRows.length + setups.length;
  const registerBtn = button(`Register ${total} table(s)`, async () => {
    unsure = [];
    const duck = await import('../core/duckdb');
    const used = new Set(tables.map((t) => t.name));
    for (const r of sheetRows) {
      if (!r.include.checked) continue;
      try {
        const name = duck.tableIdent(r.name.value, used);
        const base = setUp(name, { ...r.p.sheet, headers: duck.distinctNames(r.p.sheet.headers) }, duck.distinctNames);
        await duck.insertTable(name, base.sheet);
        tables.push({ ...base, file: r.p });
      } catch (e) {
        toast(`Could not register "${r.name.value}": ${msg(e)}`, 'error', 8000);
      }
    }
    for (const s of setups) {
      if (!s.isIncluded()) continue;
      const spec = s.getSpec();
      try {
        const name = duck.tableIdent(spec.name, used);
        const kept = spec.columns.filter((c) => c.include);
        const base = buildBase(name, pickColumns(s.def, spec), { types: typesOf(spec), quiet: spec.skipTypeDetection, from: kept.map((c) => c.source) });
        await duck.insertTable(name, base.sheet);
        tables.push({ ...base, file: sheetFromTable(s.def, spec.columns.filter((c) => !c.include).map((c) => c.source)) });
      } catch (e) {
        toast(`Could not register table "${spec.name}": ${msg(e)}`, 'error', 8000);
      }
    }
    pendingTables = [];
    pendingSheets = [];
    renderSetup(root);
    await makeSaved();
    renderWork(root);
    await renderSchema();
    renderEditor(root);
    // You are working now — the onboarding chrome gets out of the way.
    renderDropzone(root, false);
    const look = tables.reduce((n, t) => n + t.notes.length, 0);
    if (look) toast(`Ready, but ${look} point${look === 1 ? ' needs' : 's need'} a look first. Open the table marked "to check" on the left.`, 'warning', 9000);
    else toast('Tables registered.', 'success', 3000);
  });

  // A file can arrive here by itself, so there has to be a way to say no to it.
  const discardBtn = button(
    'Discard these files',
    () => {
      pendingTables = [];
      pendingSheets = [];
      matchPending();
      renderSetup(root);
      renderWork(root);
      renderDropzone(root, !tables.length);
      if (!tables.length) root.querySelector<HTMLElement>('#editor')!.innerHTML = '';
      toast('Discarded. Nothing was registered.', 'info', 3500);
    },
    'btn-ghost',
  );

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
  children.push(el('div', { class: 'config-bar' }, [registerBtn, discardBtn]));
  host.append(...children);
}

// ---- Saved queries ------------------------------------------------------------

/** An Excel Table as a plain sheet under the file's own names, less some columns. */
function sheetFromTable(def: TableDef, left: string[]): PendingSheet {
  const spec = buildDefaultSpec(def);
  const columns = spec.columns.map((c) => ({ ...c, name: c.source, include: !left.includes(c.source) }));
  return { sheet: pickColumns(def, { ...spec, columns }), source: def.source?.fileName ?? def.name, from: tableSource(def), left };
}

const tableSource = (def: TableDef): NameSource => ({ file: def.source?.fileName ?? '', sheet: def.sheetName, table: def.name });

/** Work out which waiting sheet is which table of the saved query in use. */
function matchPending(): void {
  unsure = [];
  for (const p of pendingSheets) p.as = undefined;
  if (!work) return;
  const open = work.tables.filter((t) => !tables.some((x) => x.name === t.name));
  // An Excel Table the query knows needs no setting up: the answers are saved.
  const known = matchTables(pendingTables.map((def) => ({ sheet: sheetFromTable(def, []).sheet, label: def.name })), open).matches;
  for (const m of known) pendingSheets.push(sheetFromTable(pendingTables[m.sheet], open.find((t) => t === m.setup)!.left));
  pendingTables = pendingTables.filter((_, i) => !known.some((m) => m.sheet === i));

  const found = matchTables(pendingSheets.map((p) => ({ sheet: p.sheet, label: sourceLabel(p.from) })), open);
  for (const m of found.matches) {
    const p = pendingSheets[m.sheet];
    p.as = m.setup.name;
    // An Excel Table states its own header row, and has no other to choose.
    if (!p.left) p.sheet = withHeader(p.sheet, m.header);
  }
  unsure = found.unsure;
}

/** A table built as the saved query had it, if it is one of that query's. */
function setUp(name: string, raw: SheetData, distinct: (h: string[]) => string[]): Table {
  const was = work?.tables.find((t) => t.name === name);
  if (!was) return buildBase(name, raw, { keepNumbers: true });
  const r = refit(was, raw.headers);
  unsure.push(...r.notes.map((n) => `${name}: ${n}`));
  const base = buildBase(name, { ...raw, headers: distinct(r.names) }, { keepNumbers: true, from: raw.headers, steps: r.steps, types: r.types });
  return { ...base, notes: [...r.notes, ...base.notes], info: [...r.info, ...base.info] };
}

/** Make the saved query's own tables, once everything they read is here. */
async function makeSaved(): Promise<void> {
  const duck = await import('../core/duckdb');
  for (const m of work?.made ?? []) {
    const have = (n: string): boolean => tables.some((t) => t.name === n);
    if (have(m.name) || !m.reads.every(have)) continue;
    try {
      const { sheet } = await duck.runQuery(m.sql);
      const headers = duck.distinctNames(sheet.headers);
      const r = refit(m, headers);
      const base = buildBase(m.name, { ...sheet, headers: duck.distinctNames(r.names) }, { keepNumbers: true, from: headers, steps: r.steps, types: r.types });
      await duck.insertTable(m.name, base.sheet);
      tables.push({ ...base, notes: [...r.notes, ...base.notes], info: [...r.info, ...base.info], made: { sql: m.sql, reads: m.reads } });
    } catch (e) {
      unsure.push(`The table ${m.name} could not be made from its query: ${msg(e)}`);
    }
  }
}

function renderSaved(root: HTMLElement): void {
  root.querySelector<HTMLElement>('#saved')!.replaceChildren(
    ...savedList<SavedQuery>({
      title: 'Saved queries',
      what: 'query',
      items: savedQueries.load(),
      active: work?.name,
      describe: (q) => `Uses ${q.tables.map((t) => t.name).join(', ')}`,
      onUse: (q) => void adopt(root, q),
      onDelete: (q) => {
        savedQueries.remove(q.name);
        if (q.name === work?.name) work = null;
        renderSaved(root);
        renderWork(root);
      },
    }),
  );
}

/** Take up a saved query. Tables already here go back to be set up its way. */
async function adopt(root: HTMLElement, q: SavedQuery | null): Promise<void> {
  if (q) {
    const loses = tables.length > 0 || sqlText.trim() !== '';
    if (loses && !confirm(`Use "${q.name}"? It replaces the query, cleaning steps and checks you have here now. Your files stay.`)) return;
    const duck = await import('../core/duckdb');
    for (const t of tables) await duck.dropTable(t.name);
    pendingSheets = [...tables.flatMap((t) => (t.file ? [{ ...t.file, as: undefined }] : [])), ...pendingSheets];
    tables = [];
    sqlText = q.sql;
    controls = q.controls;
    closeTableView();
    root.querySelector<HTMLElement>('#result')!.innerHTML = '';
  }
  work = q;
  reused = q !== null;
  matchPending();
  root.querySelector<HTMLElement>('#editor')!.innerHTML = '';
  renderSaved(root);
  renderWork(root);
  renderDropzone(root, !tables.length);
  renderSetup(root);
  await renderSchema();
  renderEditor(root);
}

/** What the saved query in use still needs, and what to check before running it. */
function renderWork(root: HTMLElement): void {
  const host = root.querySelector<HTMLElement>('#work')!;
  host.innerHTML = '';
  if (!work || !reused) return;
  const q = work;
  const needs = q.tables.filter((t) => !tables.some((x) => x.name === t.name));
  const waiting = needs.filter((t) => !pendingSheets.some((p) => p.as === t.name));
  const columns = (t: SavedQuery['tables'][number]): string => t.from.slice(0, 4).join(', ') + (t.from.length > 4 ? ` and ${t.from.length - 4} more` : '');
  const fixed = controls.flatMap((c) => ('figure' in c.against ? [`${c.column} = ${c.against.figure.toLocaleString()}`] : []));
  const lines = [
    ...(waiting.length
      ? ['Add the files for:', ...waiting.map((t) => `${t.name}, with columns ${columns(t)}`)]
      : needs.length
        ? ['The files match. Check the names below, then register.']
        : [unsure.length ? 'The tables are ready, except for the points below.' : 'The tables are ready, with the saved cleaning steps applied. Run the query when you are.']),
    ...unsure,
    ...(fixed.length ? [`Your check ${fixed.join(' and ')} uses the figure you typed when you saved. If it has changed, add the new one under the result and remove the old one.`] : []),
  ];
  host.append(
    el('div', { class: 'stage-expects', role: 'status' }, [
      el('strong', {}, [`Using "${q.name}", saved ${savedOn(q)}`]),
      ...lines.map((l) => el('div', {}, [l])),
    ]),
  );
}

async function saveWork(root: HTMLElement, field: HTMLInputElement, sql: string): Promise<void> {
  const name = field.value.trim();
  if (!name) {
    toast('Give the query a name first.', 'warning');
    return field.focus();
  }
  if (!sql.trim()) return toast('Write the query first.', 'warning');
  // Saving without a table the query reads would drop how that table was cleaned.
  const absent = [...(work?.tables ?? []), ...(work?.made ?? [])].map((t) => t.name).filter((n) => !tables.some((t) => t.name === n));
  const needed = tablesInSql([sql, ...tables.map((t) => t.made?.sql ?? '')].join('\n'), absent);
  if (needed.length) return toast(`Not saved. The query reads ${needed.join(', ')}, which is not loaded, so its cleaning steps would be lost. Add it first.`, 'warning', 9000);
  if (name !== work?.name && savedQueries.load().some((q) => q.name === name) && !confirm(`Replace the saved query "${name}"?`)) return;
  try {
    // A table made with CREATE TABLE is known only to the engine.
    const duck = await import('../core/duckdb');
    const own = (await duck.describeTables()).map((t) => t.table).filter((t) => !tables.some((x) => x.name === t));
    const lost = tablesInSql([sql, ...tables.map((t) => t.made?.sql ?? '')].join('\n'), own);
    const q: SavedQuery = {
      name,
      savedAt: Date.now(),
      sql,
      tables: tables.filter((t) => !t.made).map((t) => ({ ...keepSetup(t), left: t.file?.left ?? [] })),
      made: tables.flatMap((t) => (t.made ? [{ ...keepSetup(t), ...t.made }] : [])),
      controls,
    };
    savedQueries.save(q);
    work = q;
    reused = false;
    sqlText = sql;
    renderSaved(root);
    renderWork(root);
    if (lost.length) toast(`"${name}" is saved, but it uses ${lost.join(', ')}, made with CREATE TABLE, which cannot be kept. Run that SELECT by itself and use Save as table, then save again.`, 'warning', 12000);
    else toast(`"${name}" saved in this browser, with its cleaning steps and checks.`, 'success', 4500);
  } catch (e) {
    toast(msg(e), 'error', 8000);
  }
}

/** Which drawing of the panel is the latest, so that two at once do not both stay. */
let schemaTurn = 0;

async function renderSchema(): Promise<void> {
  const turn = ++schemaTurn;
  // Left while the files were still being read: the panel now belongs to another tool.
  if (!document.querySelector('#manage + #editor')) return;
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
  if (turn !== schemaTurn || !document.querySelector('#manage + #editor')) return;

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

  const listed: ListedTable[] = (schemas.length
    ? schemas.map((x) => ({ name: x.table, rows: x.rows, columns: x.columns }))
    : tables.map((t) => ({ name: t.name, rows: t.sheet.totalRows, columns: t.sheet.headers.map((h) => ({ name: h, type: '' })) }))
  ).map((x) => ({ ...x, base: tables.find((t) => t.name === x.name) }));
  host.append(
    ...tableList(listed, { open: openColumns, onOpen: manage, onColumn: (c) => void (showColumn(c) || insertColumn(c)) }),
    copyButtons([
      {
        label: 'Copy schema for AI',
        title: 'Table names, column names and column types only — no cell values leave this panel',
        run: () => void copy(false, 'Copied: your table and column names, no data. Paste it into your AI assistant along with what you want.'),
      },
      {
        label: `Copy with first ${AI_SAMPLE_ROWS} rows`,
        title: `Adds the first ${AI_SAMPLE_ROWS} rows of each table, so the assistant can see how dates, amounts and codes are actually written`,
        run: () => void copy(true, `Copied, including the first ${AI_SAMPLE_ROWS} rows of each table — real data from your file. Check what you are pasting if the assistant is outside your firm.`),
      },
    ]),
  );
  markOpenTable();
}

/** Tables whose column names are showing in the panel. */
const openColumns = new Set<string>();

/** Type a column's name into the query, quoted when SQL needs that. */
function insertColumn(name: string): void {
  const ta = document.querySelector<HTMLTextAreaElement>('#editor .sql-editor');
  if (!ta) return;
  ta.focus();
  document.execCommand('insertText', false, /^[a-z_][a-z0-9_]*$/i.test(name) ? name : `"${name.replace(/"/g, '""')}"`);
}

function manage(name: string): void {
  const root = document.querySelector<HTMLElement>('#manage')?.parentElement;
  const table = tables.find((t) => t.name === name);
  if (!root || !table) return;
  const host = root.querySelector<HTMLElement>('#manage')!;
  const refresh = async (): Promise<void> => {
    staleResult(root);
    renderWork(root);
    await renderSchema();
    renderDropzone(root, !tables.length);
    if (!tables.length) renderEditor(root);
  };
  void import('../core/duckdb').then((duck) =>
    openTableManager(host, table, {
      keepNumbers: true,
      from: 'query',
      others: tables.filter((t) => t !== table),
      columnNames: (asked) => duck.distinctNames(asked),
      tableName: (asked) => (asked === name ? name : duck.tableIdent(asked, new Set(tables.map((t) => t.name).filter((n) => n !== name)))),
      apply: async (next) => {
        await duck.insertTable(next.name, next.sheet);
        // To SQL, "gls" and "GLs" are one table, and it has just been replaced.
        if (next.name.toLowerCase() !== name.toLowerCase()) await duck.dropTable(name);
        tables[tables.indexOf(table)] = { ...next, made: table.made, file: table.file };
        await remake(new Set([name, next.name]));
        await refresh();
        toast(`"${next.name}" updated. Run your query again.`, 'success', 5000);
      },
      remove: () => {
        if (!confirm(`Remove "${name}"? Queries that use it will stop working until you add it again.`)) return;
        void (async () => {
          await duck.dropTable(name);
          tables = tables.filter((t) => t !== table);
          closeTableView();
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
  const typed = host.querySelector<HTMLInputElement>('.query-name')?.value;
  host.innerHTML = '';
  if (!engineReady || !tables.length) return;

  const ta = el('textarea', { class: 'sql-editor', spellcheck: 'false', rows: '5' }) as HTMLTextAreaElement;
  ta.value = sqlText || `SELECT *\nFROM ${tables[0].name}\nLIMIT 100;`;
  ta.addEventListener('input', () => (sqlText = ta.value));

  const runBtn = button('Run query  (Ctrl/⌘+Enter)', () => run(root, ta.value));
  ta.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      run(root, ta.value);
    }
  });

  const name = el('input', { class: 'field-input query-name', placeholder: 'Monthly vendor totals', 'aria-label': 'Name for the saved query' });
  name.value = typed ?? work?.name ?? '';
  const saveBtn = button('Save query', () => void saveWork(root, name, ta.value), 'btn-ghost');
  saveBtn.title = 'Keep the SQL, cleaning steps and checks, to run on next month\'s files';

  host.append(
    el('div', { class: 'file-list-head' }, ['SQL']),
    ta,
    el('div', { class: 'config-bar' }, [runBtn, el('div', { class: 'save-table' }, [name, saveBtn])]),
    el('p', { class: 'sheet-meta save-note' }, ['Save query keeps the SQL, cleaning steps and checks in this browser, for next month. No rows are kept, but anything you typed is, such as a vendor name.']),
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

  const record = (old = false): Run => ({
    inputs: [sheet],
    results: [sheet],
    totals: true,
    sources: bases.filter((t) => !t.made).map((t) => t.raw),
    tallies: tableTallies(bases),
    findings: [{ label: 'Result', items: checkResult(sheet, bases, controls, limit) }],
    steps: [
      ...(work ? [`Used the saved query "${work.name}"`] : []),
      ...tableSteps(bases),
      ...bases.flatMap((t) => (t.made ? [`Table ${t.name} made by: ${t.made.sql}`] : [])),
      `Query: ${sql}`,
      ...(old ? ['Downloaded although the data changed after the query ran'] : []),
    ],
  });
  const pass = passOn(() => {
    if (host.querySelector('.nb-stale')) {
      toast('Your data has changed since this ran. Run it again first.', 'warning', 5000);
      return null;
    }
    return { name: (work?.name ?? 'Query result').replace(/\./g, '-'), run: record() };
  });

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
        record(Boolean(old)),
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

  host.append(meta, el('div', { class: 'config-bar' }, [dl.wrap, dlBtn, pass, el('div', { class: 'save-table' }, [keep, keepBtn])]), checks);
  if (sheet.rows.length) {
    const view: SheetData = sheet.rows.length > PREVIEW_ROWS ? { ...sheet, rows: sheet.rows.slice(0, PREVIEW_ROWS) } : sheet;
    host.append(sanityBlock({ result: sheet, bases, controls, limit, onChange: (next) => (controls = next) }), createDataGrid(view, { formatted: true, sortable: true }));
  } else {
    host.append(el('div', { class: 'empty' }, ['Query returned no rows.']));
  }
}

function msg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
