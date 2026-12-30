// Dedupe: remove duplicate rows, keyed on chosen columns (not just whole-row
// exact match — "same invoice number" is what people usually mean). Reports how
// many rows and duplicate groups were removed, previews the result, downloads.
import { createDropzone } from '../ui/dropzone';
import { createDataGrid } from '../ui/datagrid';
import { toast } from '../ui/toast';
import { noticeIfPlain } from '../ui/formatnotice';
import { el, button, selectField, radioGroup, checkboxList } from '../ui/controls';
import { openFile, onLeave } from '../core/workspace';
import { headerField } from '../ui/headerpick';
import { buildSheet } from '../ui/deliver';
import { handOver } from '../ui/checks';
import { passOn } from '../ui/passon';
import { dataNotes } from '../ui/datanotes';
import { leaveOut, leftOutStep } from '../core/leftout';
import { resultName } from '../core/trail';
import type { Run } from '../core/evidence';
import { columnLabels, dedupeByKeys, type DedupeResult } from '../core/transform';
import type { Workbook, SheetData, ExportFormat } from '../core/types';

const PREVIEW_ROWS = 3000;
const FORMATS = [
  { value: 'xlsx', label: 'Excel (.xlsx)' },
  { value: 'csv', label: 'CSV (.csv)' },
  { value: 'json', label: 'JSON (.json)' },
];

let wb: Workbook | null = null;
let fileName = 'data';
let sheetIdx = 0;
let noTotals = false;
let keep: 'first' | 'last' = 'first';

export function mountDedupe(root: HTMLElement): void {
  wb = null;
  onLeave(() => (wb = null));
  keep = 'first';
  root.innerHTML = `
    <div class="tool-body"><div id="dz"></div><div id="config"></div><div id="result"></div></div>`;
  root.querySelector('#dz')!.append(
    createDropzone({
      onError: (m) => toast(m, 'error'),
      onWarning: (m) => toast(m, 'warning', 7000),
      onFiles: async (files) => {
        const file = files[0];
        fileName = file.name;
        try {
          wb = await openFile(file);
          sheetIdx = 0;
          noTotals = false;
          renderConfig(root);
        } catch (e) {
          toast(`Could not parse "${file.name}": ${msg(e)}`, 'error', 8000);
        }
      },
    }),
  );
}

function renderConfig(root: HTMLElement): void {
  // The result on the screen was made the other way.
  const setTotals = (leave: boolean): void => {
    noTotals = leave;
    root.querySelector<HTMLElement>('#result')!.innerHTML = '';
  };
  const host = root.querySelector<HTMLElement>('#config')!;
  host.innerHTML = '';
  root.querySelector<HTMLElement>('#result')!.innerHTML = '';
  if (!wb) return;
  const { sheets } = wb;
  const sheet = sheets[sheetIdx];

  const { wrap: sheetWrap, select: sheetSel } = selectField(
    'Sheet',
    sheets.map((s, i) => ({ value: String(i), label: `${s.name} (${s.totalRows} rows)` })),
    String(sheetIdx),
  );
  sheetSel.addEventListener('change', () => {
    sheetIdx = Number(sheetSel.value);
    renderConfig(root);
  });
  const headWrap = headerField(sheet, (s) => {
    sheets[sheetIdx] = s;
    renderConfig(root);
  });

  const labels = columnLabels(sheet.headers);
  const { wrap: keysWrap, getChecked: getKeys } = checkboxList('Duplicate key columns', labels);

  const keepCtrl = radioGroup(
    'dedupe-keep',
    [
      { value: 'first', label: 'Keep first', hint: 'first occurrence of each group survives' },
      { value: 'last', label: 'Keep last', hint: 'last occurrence survives' },
    ],
    keep,
    (v) => (keep = v as typeof keep),
  );

  const { wrap: fmtWrap, select: fmtSel } = selectField('Download as', FORMATS, 'xlsx');

  const run = button('Remove duplicates', () => {
    const keys = getKeys();
    const by = keys.length ? keys.map((k) => labels[k]).join(' + ') : 'whole row';
    const { sheets: [rows], ...left } = leaveOut([sheet], noTotals);
    renderResult(root, sheet, dedupeByKeys(rows, keys, keep), fmtSel.value as ExportFormat, { ...left, steps: [...leftOutStep(left.removed), `Removed duplicates by ${by}, keeping the ${keep}`] });
  });

  host.append(
    el('div', { class: 'workbook-bar' }, [
      el('span', { class: 'wb-name' }, [fileName]),
      button('Open another', () => mountDedupe(root), 'btn-ghost'),
    ]),
    el('div', { class: 'config-bar' }, [sheetWrap, headWrap]),
    ...dataNotes([{ label: fileName, sheet }], { leave: noTotals, onChange: setTotals }),
    el('div', { class: 'options-panel' }, [keysWrap, keepCtrl]),
    el('div', { class: 'config-bar' }, [fmtWrap, run]),
  );
}

function renderResult(root: HTMLElement, input: SheetData, result: DedupeResult, format: ExportFormat, done: Pick<Run, 'removed' | 'findings' | 'steps'>): void {
  const host = root.querySelector<HTMLElement>('#result')!;
  host.innerHTML = '';

  const chip = (label: string, n: number, cls = '') =>
    el('div', { class: `diff-chip ${cls}` }, [el('span', { class: 'chip-n' }, [n.toLocaleString()]), el('span', {}, [label])]);

  host.append(
    el('div', { class: 'diff-summary' }, [
      chip('Kept', result.kept, 'c-b'),
      chip('Removed', result.removed, result.removed ? 'c-a' : ''),
      chip('Duplicate groups', result.duplicateGroups, 'c-changed'),
    ]),
  );

  const record: Run = {
    inputs: [input],
    results: [result.sheet],
    ...done,
    removed: [...(done.removed ?? []), { label: 'Removed as duplicates', count: result.removed, rows: { headers: input.headers, rows: result.removedRows } }],
  };
  const dlBtn = button('Download result', async () => {
    try {
      const out = await buildSheet(result.sheet, format, `${fileName.replace(/\.[^.]+$/, '')}.deduped`);
      if (format === 'xlsx') noticeIfPlain([{ fileName, sheet: result.sheet }]);
      toast(`Deduped file downloaded → ${out.name}`, 'success', 3000);
      await handOver(checks, record, out);
    } catch (e) {
      toast(`Download failed: ${msg(e)}`, 'error', 8000);
    }
  });
  const checks = el('div');
  host.append(el('div', { class: 'config-bar' }, [dlBtn, passOn(() => ({ name: resultName(fileName, 'duplicates removed'), run: record }))]), checks);

  const view: SheetData = { ...result.sheet, rows: result.sheet.rows.slice(0, PREVIEW_ROWS) };
  host.append(
    el('div', { class: 'sheet-meta' }, [
      `${result.sheet.totalRows.toLocaleString()} row(s) remain` +
        (result.sheet.totalRows > PREVIEW_ROWS ? ` (showing first ${PREVIEW_ROWS.toLocaleString()})` : ''),
    ]),
  );
  if (view.rows.length) host.append(createDataGrid(view, { formatted: true }));

  toast(`Removed ${result.removed.toLocaleString()} duplicate row(s).`, result.removed ? 'success' : 'info', 4000);
}

function msg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
