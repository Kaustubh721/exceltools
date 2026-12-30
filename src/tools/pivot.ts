// Pivot — intermediate tier. Group-by + aggregate summaries (the 80% of what a
// spreadsheet pivot table is used for) built on DuckDB-WASM. Pick group columns,
// a value column and an aggregation; get a summary table you can download.
import { createDropzone } from '../ui/dropzone';
import { createDataGrid } from '../ui/datagrid';
import { toast } from '../ui/toast';
import { el, button, selectField, checkboxList, escapeHtml } from '../ui/controls';
import { headerField } from '../ui/headerpick';
import { buildSheet } from '../ui/deliver';
import { handOver } from '../ui/checks';
import { dataNotes } from '../ui/datanotes';
import { findingList } from '../ui/sanity';
import { leaveOut, leftOutStep } from '../core/leftout';
import { figureNotes, figuresIn, sumFinding, type Figures } from '../core/pivotvalues';
import type { Run } from '../core/evidence';
import type { Finding } from '../core/sanity';
import { openFile, onLeave } from '../core/workspace';
import { passOn } from '../ui/passon';
import { resultName } from '../core/trail';
import type { SheetData, ExportFormat } from '../core/types';

const PREVIEW_ROWS = 5000;
/** The value column read as figures, beside the column as the file has it. */
const FIGURES = '__figures';
const AGGS = [
  { value: 'SUM', label: 'Sum' },
  { value: 'AVG', label: 'Average' },
  { value: 'COUNT', label: 'Count' },
  { value: 'COUNT_DISTINCT', label: 'Count (distinct)' },
  { value: 'MIN', label: 'Min' },
  { value: 'MAX', label: 'Max' },
];

let headers: string[] = [];
let sheets: SheetData[] = [];
let sheetIdx = 0;
let noTotals = false;
/** The rows in the engine: a sheet, with or without its totals and a column of figures. */
let inEngine: { rows: SheetData; col: number } | null = null;
let fileBase = 'data';
let fileName = 'data';

export function mountPivot(root: HTMLElement): void {
  headers = [];
  noTotals = false;
  inEngine = null;
  onLeave(() => {
    // Nothing was loaded, so do not fetch the engine just to clear it.
    if (sheets.length) void import('../core/duckdb').then((duck) => duck.dropTable(duck.PIVOT_TABLE));
    sheets = [];
    inEngine = null;
  });
  root.innerHTML = `
    <div class="tool-body"><div id="dz"></div><div id="config"></div><div id="result"></div></div>`;
  root.querySelector('#dz')!.append(
    createDropzone({
      onError: (m) => toast(m, 'error'),
      onWarning: (m) => toast(m, 'warning', 7000),
      onFiles: async (files) => {
        const file = files[0];
        fileName = file.name;
        fileBase = file.name.replace(/\.[^.]+$/, '') || 'data';
        const cfg = root.querySelector<HTMLElement>('#config')!;
        cfg.innerHTML = `<div class="loading">Loading the engine and reading "${escapeHtml(file.name)}"…</div>`;
        try {
          const read = await openFile(file);
          if (!root.isConnected) return; // left while it was being read
          sheets = read.sheets;
          noTotals = false;
          await useSheet(root, 0);
        } catch (e) {
          cfg.innerHTML = '';
          toast(`Could not load "${file.name}": ${msg(e)}`, 'error', 8000);
        }
      },
    }),
  );
}

/** Load a sheet into the engine and offer its columns. */
async function useSheet(root: HTMLElement, i: number): Promise<void> {
  const duck = await import('../core/duckdb');
  if (!root.isConnected) return;
  headers = duck.distinctNames(sheets[i].headers);
  inEngine = null;
  sheetIdx = i;
  renderConfig(root);
}

function renderConfig(root: HTMLElement): void {
  const host = root.querySelector<HTMLElement>('#config')!;
  host.innerHTML = '';

  root.querySelector<HTMLElement>('#result')!.innerHTML = '';
  const reload = (i: number) => useSheet(root, i).catch((e) => toast(`Could not load the sheet: ${msg(e)}`, 'error', 8000));
  const { wrap: sheetWrap, select: sheetSel } = selectField('Sheet', sheets.map((s, i) => ({ value: String(i), label: `${s.name} (${s.totalRows} rows)` })), String(sheetIdx));
  sheetSel.addEventListener('change', () => void reload(Number(sheetSel.value)));
  const headWrap = headerField(sheets[sheetIdx], (s) => {
    sheets[sheetIdx] = s;
    void reload(sheetIdx);
  });

  const groupPick = checkboxList('Group by (rows)', headers);
  const { wrap: valWrap, select: valSel } = selectField('Value column', headers.map((h) => ({ value: h, label: h })), headers[0]);
  const { wrap: aggWrap, select: aggSel } = selectField('Aggregation', AGGS, 'SUM');

  const run = button('Build pivot', () => {
    const groups = groupPick.getChecked().map((i) => headers[i]);
    runPivot(root, groups, valSel.value, aggSel.value);
  });

  host.append(
    el('div', { class: 'workbook-bar' }, [
      el('span', { class: 'wb-name' }, [fileBase]),
      button('Open another', () => mountPivot(root), 'btn-ghost'),
    ]),
    el('div', { class: 'config-bar' }, [sheetWrap, headWrap]),
    ...dataNotes([{ label: fileName, sheet: sheets[sheetIdx] }], {
      leave: noTotals,
      onChange: (leave) => {
        noTotals = leave;
        root.querySelector<HTMLElement>('#result')!.innerHTML = '';
      },
    }),
    el('div', { class: 'options-panel' }, [groupPick.wrap]),
    el('div', { class: 'config-bar' }, [valWrap, aggWrap, run]),
  );
}

async function runPivot(root: HTMLElement, groups: string[], value: string, agg: string): Promise<void> {
  const host = root.querySelector<HTMLElement>('#result')!;
  if (!groups.length) {
    toast('Pick at least one Group by column.', 'warning');
    return;
  }
  host.innerHTML = `<div class="loading">Aggregating…</div>`;

  const input = sheets[sheetIdx];
  const duck = await import('../core/duckdb');
  const q = (id: string) => `"${id.replace(/"/g, '""')}"`;
  const groupList = groups.map(q).join(', ');
  const col = headers.indexOf(value);
  const { sheets: [rows], ...left } = leaveOut([input], noTotals);

  // Sums need figures. The smallest and largest of a column of dates or names do not.
  const adds = agg === 'SUM' || agg === 'AVG';
  let figures: Figures | null = adds || agg === 'MIN' || agg === 'MAX' ? figuresIn(rows, col) : null;
  if (figures && !adds && figures.figures <= figures.unread) figures = null;
  if (figures && adds && !figures.figures) {
    host.innerHTML = '';
    host.append(el('div', { class: 'stage-expects' }, [`"${value}" holds no figures, so there is nothing to add up. Choose another value column, or Count.`]));
    return;
  }
  // The engine keeps the column as it is for grouping, and has the figures beside it.
  const mixed = figures && (figures.fromText || figures.unread || figures.errors) ? figures : null;
  const source = mixed ? FIGURES : value;
  const aggExpr = agg === 'COUNT' ? `COUNT(${q(value)})` : agg === 'COUNT_DISTINCT' ? `COUNT(DISTINCT ${q(value)})` : `${agg}(${q(source)})`;
  const label = `${agg === 'COUNT_DISTINCT' ? 'COUNT DISTINCT' : agg} of ${value}`;
  const sql =
    `SELECT ${groupList}, ${aggExpr} AS ${q(label)} ` +
    `FROM ${duck.PIVOT_TABLE} GROUP BY ${groupList} ORDER BY ${groupList}`;

  try {
    const want = mixed ? col : -1;
    if (inEngine?.rows !== rows || inEngine.col !== want) {
      inEngine = null;
      await duck.registerSheet(duck.PIVOT_TABLE, mixed ? { ...rows, headers: [...rows.headers, FIGURES], rows: rows.rows.map((r, i) => [...r, mixed.values[i]]) } : rows);
      if (!root.isConnected) return;
      inEngine = { rows, col: want };
    }
    const { sheet, elapsedMs } = await duck.runQuery(sql);
    if (!root.isConnected) return;
    const notes = figures ? figureNotes(value, figures) : [];
    // Every group together should come to the column's own total.
    const agrees = agg === 'SUM' && figures ? [sumFinding(label, sheet.rows.map((r) => r[groups.length]), figures.values)] : [];
    renderResult(host, sheet, elapsedMs, notes, {
      inputs: [input],
      results: [sheet],
      tallies: [],
      findings: [...left.findings, { label: 'Pivot', items: [...agrees, ...(figures?.unread ? [{ state: 'look', text: notes[notes.length - 1] } satisfies Finding] : [])] }],
      steps: [...leftOutStep(left.removed), ...notes, `Pivot: ${label}, grouped by ${groups.join(' and ')}`],
    });
  } catch (e) {
    host.innerHTML = '';
    host.append(el('div', { class: 'sql-error' }, [`Pivot failed: ${msg(e)}`]));
  }
}

function renderResult(host: HTMLElement, sheet: SheetData, elapsedMs: number, notes: string[], record: Run): void {
  host.innerHTML = '';
  host.append(
    el('div', { class: 'sheet-meta' }, [
      `${sheet.totalRows.toLocaleString()} group(s) · ${elapsedMs.toFixed(0)} ms` +
        (sheet.totalRows > PREVIEW_ROWS ? ` (showing first ${PREVIEW_ROWS.toLocaleString()})` : ''),
    ]),
    ...(notes.length ? [el('div', { class: 'stage-expects', role: 'status' }, notes.map((n) => el('div', {}, [n])))] : []),
    ...record.findings!.filter((f) => f.label === 'Pivot').flatMap((f) => (f.items.some((i) => i.state === 'ok') ? [findingList(f.items.filter((i) => i.state === 'ok'))] : [])),
  );

  const dl = selectField('Download as', [
    { value: 'xlsx', label: 'Excel (.xlsx)' },
    { value: 'csv', label: 'CSV (.csv)' },
    { value: 'json', label: 'JSON (.json)' },
  ], 'xlsx');
  const checks = el('div');
  const dlBtn = button('Download pivot', async () => {
    try {
      const out = await buildSheet(sheet, dl.select.value as ExportFormat, `${fileBase}_pivot`);
      toast(`Pivot downloaded → ${out.name}`, 'success', 3000);
      await handOver(checks, record, out);
    } catch (e) {
      toast(`Download failed: ${msg(e)}`, 'error', 8000);
    }
  });
  host.append(el('div', { class: 'config-bar' }, [dl.wrap, dlBtn, passOn(() => ({ name: resultName(fileName, 'pivot'), run: record }))]), checks);

  if (sheet.rows.length) {
    const view: SheetData = sheet.rows.length > PREVIEW_ROWS ? { ...sheet, rows: sheet.rows.slice(0, PREVIEW_ROWS) } : sheet;
    host.append(createDataGrid(view, { formatted: true }));
  } else {
    host.append(el('div', { class: 'empty' }, ['No groups produced.']));
  }
}

function msg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
