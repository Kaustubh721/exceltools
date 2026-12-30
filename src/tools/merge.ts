// Merge: combine several files into one. Two modes —
//  • Stack rows: append all rows into a single sheet, aligning columns by
//    header name (great for splitting-then-recombining, monthly exports, etc.)
//  • Separate sheets: each input sheet becomes a tab in one .xlsx workbook.
import { createDropzone } from '../ui/dropzone';
import { createDataGrid } from '../ui/datagrid';
import { toast } from '../ui/toast';
import { noticeIfPlain } from '../ui/formatnotice';
import { el, button, selectField, radioGroup } from '../ui/controls';
import { headerField } from '../ui/headerpick';
import { buildBook, buildSheet } from '../ui/deliver';
import { handOver } from '../ui/checks';
import { passOn } from '../ui/passon';
import { overlapNote } from '../ui/overlap';
import { dataNotes } from '../ui/datanotes';
import { leaveOut, leftOutStep } from '../core/leftout';
import type { Run } from '../core/evidence';
import { fileReleased, isFrom, isSameFile, openFile, onLeave } from '../core/workspace';
import { mergeStack, sourceHeaders, stackColumns, type NamedSheet } from '../core/transform';
import type { ExportFormat, SheetData } from '../core/types';

const PREVIEW_ROWS = 2000;
const STACK_FORMATS: { value: ExportFormat; label: string }[] = [
  { value: 'xlsx', label: 'Excel (.xlsx)' },
  { value: 'csv', label: 'CSV (.csv)' },
  { value: 'json', label: 'JSON (.json)' },
  { value: 'md', label: 'Markdown (.md)' },
];

let loaded: NamedSheet[] = [];
let mode: 'stack' | 'sheets' = 'stack';
let addSource = true;
let noTotals = false;

export function mountMerge(root: HTMLElement): void {
  loaded = [];
  onLeave(() => (loaded = []));
  mode = 'stack';
  addSource = true;
  noTotals = false;
  root.innerHTML = `
    <div class="tool-body">
      <div id="dz"></div>
      <div id="files"></div>
      <div id="options"></div>
      <div id="checks"></div>
      <div id="preview"></div>
    </div>`;

  root.querySelector('#dz')!.append(
    createDropzone({
      multiple: true,
      onError: (m) => toast(m, 'error'),
      onWarning: (m) => toast(m, 'warning', 7000),
      onFiles: (files) => addFiles(root, files),
      isUsed: (f) => loaded.filter((ns) => isFrom(ns.sheet.source, f)).length >= f.sheets,
    }),
  );
  renderFiles(root);
  renderOptions(root);
}

async function addFiles(root: HTMLElement, files: File[]): Promise<void> {
  for (const file of files) {
    try {
      const wb = await openFile(file);
      // The same rows twice would double every total.
      const fresh = wb.sheets.filter((s) => !loaded.some((ns) => ns.sheet.name === s.name && isSameFile(ns.sheet.source, s.source)));
      if (wb.sheets.length && !fresh.length) toast(`"${file.name}" is already in the list, so it was not added again.`, 'info', 5000);
      fresh.forEach((sheet) => {
        const source = wb.sheets.length > 1 ? `${file.name}#${sheet.name}` : file.name;
        loaded.push({ source, file: file.name, sheet });
      });
    } catch (e) {
      toast(`Skipped "${file.name}": ${msg(e)}`, 'error', 7000);
    }
  }
  renderFiles(root);
  renderPreview(root);
}

function renderFiles(root: HTMLElement): void {
  const host = root.querySelector<HTMLElement>('#files')!;
  host.innerHTML = '';
  if (!loaded.length) return;
  const list = el('div', { class: 'file-list' });
  loaded.forEach((ns, i) => {
    const remove = button('✕', () => {
      loaded.splice(i, 1);
      fileReleased();
      renderFiles(root);
      renderPreview(root);
    }, 'btn-x');
    list.append(
      el('div', { class: 'file-row' }, [
        el('span', { class: 'file-name' }, [ns.source]),
        el('span', { class: 'file-meta' }, [`${ns.sheet.headers.length} cols · ${ns.sheet.totalRows} rows`]),
        headerField(ns.sheet, (s) => {
          ns.sheet = s;
          renderFiles(root);
          renderPreview(root);
        }, `Header row in ${ns.source}`),
        remove,
      ]),
    );
  });
  host.append(el('div', { class: 'file-list-head' }, [`${loaded.length} sheet(s) loaded`]), list);
}

function renderOptions(root: HTMLElement): void {
  const host = root.querySelector<HTMLElement>('#options')!;
  host.innerHTML = '';

  const modeCtrl = radioGroup(
    'merge-mode',
    [
      { value: 'stack', label: 'Stack rows', hint: 'append all rows into one sheet, aligned by column name' },
      { value: 'sheets', label: 'Separate sheets', hint: 'each input becomes a tab in one .xlsx' },
    ],
    mode,
    (v) => {
      mode = v as typeof mode;
      renderOptions(root);
      renderPreview(root);
    },
  );

  const controls = el('div', { class: 'config-bar' }, []);
  let getFormat: () => ExportFormat = () => 'xlsx';

  if (mode === 'stack') {
    const { wrap, select } = selectField('Output format', STACK_FORMATS.map((f) => ({ value: f.value, label: f.label })), 'xlsx');
    getFormat = () => select.value as ExportFormat;

    const srcToggle = el('input', { type: 'checkbox' });
    srcToggle.checked = addSource;
    srcToggle.addEventListener('change', () => {
      addSource = srcToggle.checked;
      renderPreview(root);
    });
    const srcLabel = el('label', { class: 'checkbox' }, [srcToggle, el('span', {}, ['Add source file, sheet and row'])]);
    controls.append(wrap, srcLabel);
  }

  const go = button('Merge & download', () => runMerge(root, getFormat()));
  controls.append(go, passOn(() => {
    if (!loaded.length) {
      toast('Add at least one file first.', 'warning');
      return null;
    }
    return { name: mode === 'stack' ? 'Merged' : 'Merged workbook', run: recordOf(mergedSheets()) };
  }));
  host.append(el('div', { class: 'options-panel' }, [modeCtrl, controls]));
}

function renderPreview(root: HTMLElement): void {
  const host = root.querySelector<HTMLElement>('#preview')!;
  host.innerHTML = '';
  root.querySelector<HTMLElement>('#checks')!.innerHTML = '';
  if (loaded.length < 1) return;

  if (mode === 'stack') {
    host.append(...overlapNote(loaded.map((ns) => ({ label: ns.source, sheet: ns.sheet }))));
    host.append(...dataNotes(loaded.map((ns) => ({ label: ns.source, sheet: ns.sheet })), {
      leave: noTotals,
      onChange: (leave) => {
        noTotals = leave;
        renderPreview(root);
      },
    }));
    const merged = stacked();
    host.append(el('div', { class: 'sheet-meta' }, [
      `Preview — ${merged.headers.length} columns · ${merged.totalRows.toLocaleString()} rows` +
        (merged.totalRows > PREVIEW_ROWS ? ` (showing first ${PREVIEW_ROWS.toLocaleString()})` : ''),
    ]));
    host.append(createDataGrid(limit(merged), { formatted: true }));
  } else {
    host.append(...dataNotes(loaded.map((ns) => ({ label: ns.source, sheet: ns.sheet }))));
    host.append(el('div', { class: 'sheet-meta' }, [
      `Will produce one .xlsx with ${loaded.length} sheet(s).`,
    ]));
  }
}

/** The rows to stack: all of them, or all but the totals. */
const kept = () => leaveOut(loaded.map((ns) => ns.sheet), noTotals);
const sourceColumns = () => (addSource ? 'rows' : false);
const stacked = (): SheetData => mergeStack(kept().sheets.map((sheet, i) => ({ ...loaded[i], sheet })), sourceColumns());

const mergedSheets = (): SheetData[] =>
  mode === 'stack' ? [stacked()] : loaded.map((ns, i) => ({ ...ns.sheet, name: sheetName(ns.source, i) }));

function recordOf(results: SheetData[]): Run {
  const { removed, findings } = mode === 'stack' ? kept() : { removed: [], findings: [] };
  return {
    inputs: loaded.map((ns) => ns.sheet),
    results,
    removed,
    findings,
    added: mode === 'stack' ? sourceHeaders(sourceColumns(), stackColumns(loaded).headers) : [],
    steps: [
      ...leftOutStep(removed),
      mode === 'stack'
        ? `Stacked ${loaded.length} sheet(s) into one, matching columns by name${addSource ? ', with the source file, sheet and row' : ''}`
        : `Put ${loaded.length} sheet(s) into one workbook, a tab each`,
    ],
  };
}

async function runMerge(root: HTMLElement, format: ExportFormat): Promise<void> {
  if (!loaded.length) {
    toast('Add at least one file first.', 'warning');
    return;
  }
  // Inputs without readable formatting (CSV, .xls) still merge; they go in plain.
  try {
    const stack = mode === 'stack';
    const results = mergedSheets();
    const record = recordOf(results);
    const out = stack ? await buildSheet(results[0], format, 'merged') : await buildBook(results, 'merged', true);
    toast(`Merged ${loaded.length} sheet(s) → ${out.name}`, 'success', 3500);
    if (!stack || format === 'xlsx') noticeIfPlain(loaded.map((ns) => ({ fileName: ns.source.replace(/#.*$/, ''), sheet: ns.sheet })), stack);
    await handOver(root.querySelector<HTMLElement>('#checks')!, record, out);
  } catch (e) {
    toast(`Merge failed: ${msg(e)}`, 'error', 8000);
  }
}

function sheetName(source: string, i: number): string {
  const base = source.replace(/\.[^.]+$/, '').replace(/.*[#/]/, '');
  return base.slice(0, 31) || `Sheet${i + 1}`;
}

function limit(sheet: SheetData): SheetData {
  return sheet.rows.length > PREVIEW_ROWS ? { ...sheet, rows: sheet.rows.slice(0, PREVIEW_ROWS) } : sheet;
}

function msg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
