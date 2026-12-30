// Clean: normalise messy data so downstream lookups, joins and comparisons stop
// silently failing. Trims/collapses whitespace, fixes case, converts
// numbers-stored-as-text, and drops blank rows/columns. Each operation is an
// opt-in toggle; the result is previewed before download.
import { createDropzone } from '../ui/dropzone';
import { createDataGrid } from '../ui/datagrid';
import { toast } from '../ui/toast';
import { noticeIfPlain } from '../ui/formatnotice';
import { headerField } from '../ui/headerpick';
import { cleanControls, CLEAN_DEFAULTS } from '../ui/cleanrules';
import { buildSheet } from '../ui/deliver';
import { handOver } from '../ui/checks';
import { passOn } from '../ui/passon';
import { dataNotes } from '../ui/datanotes';
import { leaveOut, leftOutStep } from '../core/leftout';
import { resultName } from '../core/trail';
import type { Run } from '../core/evidence';
import { el, button, selectField } from '../ui/controls';
import { openFile, onLeave } from '../core/workspace';
import { describeClean } from '../core/recipe';
import { cleanSheet, type CleanResult } from '../core/transform';
import type { Workbook, SheetData, ExportFormat } from '../core/types';

const PREVIEW_ROWS = 3000;

let wb: Workbook | null = null;
let fileName = 'data';
let sheetIdx = 0;
let noTotals = false;
const opts = { ...CLEAN_DEFAULTS };

export function mountClean(root: HTMLElement): void {
  wb = null;
  onLeave(() => (wb = null));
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

  const { wrap: sheetWrap, select: sheetSel } = selectField(
    'Sheet',
    sheets.map((s, i) => ({ value: String(i), label: `${s.name} (${s.totalRows} rows)` })),
    String(sheetIdx),
  );
  sheetSel.addEventListener('change', () => {
    sheetIdx = Number(sheetSel.value);
    renderConfig(root);
  });
  const headWrap = headerField(sheets[sheetIdx], (s) => {
    sheets[sheetIdx] = s;
    renderConfig(root);
  });
  const { caseField, toggles } = cleanControls(opts);

  const run = button('Clean & preview', () => {
    // As it is now: the boxes may be changed before the download.
    const { numbersFromText } = opts;
    const { sheets: [rows], ...left } = leaveOut([sheets[sheetIdx]], noTotals);
    renderResult(root, sheets[sheetIdx], cleanSheet(rows, opts), { ...left, steps: [...leftOutStep(left.removed), describeClean(opts)] }, numbersFromText);
  });

  host.append(
    el('div', { class: 'workbook-bar' }, [
      el('span', { class: 'wb-name' }, [fileName]),
      button('Open another', () => mountClean(root), 'btn-ghost'),
    ]),
    el('div', { class: 'config-bar' }, [sheetWrap, headWrap, caseField]),
    ...dataNotes([{ label: fileName, sheet: sheets[sheetIdx] }], { leave: noTotals, onChange: setTotals }),
    el('div', { class: 'options-panel' }, [toggles]),
    el('div', { class: 'config-bar' }, [run]),
  );
}

function renderResult(root: HTMLElement, input: SheetData, result: CleanResult, done: Pick<Run, 'removed' | 'findings' | 'steps'>, readText: boolean): void {
  const host = root.querySelector<HTMLElement>('#result')!;
  host.innerHTML = '';

  const chip = (label: string, n: number, cls = '') =>
    el('div', { class: `diff-chip ${cls}` }, [el('span', { class: 'chip-n' }, [n.toLocaleString()]), el('span', {}, [label])]);

  host.append(
    el('div', { class: 'diff-summary' }, [
      chip('Cells changed', result.cellsChanged, result.cellsChanged ? 'c-changed' : ''),
      chip('Numbers converted', result.numbersConverted, 'c-b'),
      chip('Rows removed', result.rowsRemoved, result.rowsRemoved ? 'c-a' : ''),
      chip('Columns removed', result.colsRemoved, result.colsRemoved ? 'c-a' : ''),
    ]),
  );

  // A figure left as text is excluded from every later SUM without an error, so
  // the ones we could not read are worth more attention than the ones we could.
  if (result.numbersUnconverted > 0) {
    host.append(
      el('div', { class: 'stage-expects' }, [
        el('strong', {}, [`${result.numbersUnconverted.toLocaleString()} cells look like figures but stayed as text`]),
        el('div', {}, [
          `Totals will leave these out. Examples: ${result.unconvertedSamples.map((s) => `"${s}"`).join(', ')}.`,
        ]),
      ]),
    );
  }

  const { wrap: fmtWrap, select: fmtSel } = selectField(
    'Download as',
    [{ value: 'xlsx', label: 'Excel (.xlsx)' }, { value: 'csv', label: 'CSV (.csv)' }, { value: 'json', label: 'JSON (.json)' }],
    'xlsx',
  );
  const record: Run = {
    inputs: [input],
    results: [result.sheet],
    ...done,
    removed: [...(done.removed ?? []), { label: 'Removed as blank', count: result.rowsRemoved }],
    readText,
  };
  const dlBtn = button('Download cleaned', async () => {
    try {
      const out = await buildSheet(result.sheet, fmtSel.value as ExportFormat, `${fileName.replace(/\.[^.]+$/, '')}.cleaned`);
      if (fmtSel.value === 'xlsx') noticeIfPlain([{ fileName, sheet: result.sheet }]);
      toast(`Cleaned file downloaded → ${out.name}`, 'success', 3000);
      await handOver(checks, record, out);
    } catch (e) {
      toast(`Download failed: ${msg(e)}`, 'error', 8000);
    }
  });
  const checks = el('div');
  host.append(el('div', { class: 'config-bar' }, [fmtWrap, dlBtn, passOn(() => ({ name: resultName(fileName, 'cleaned'), run: record }))]), checks);

  const view: SheetData = { ...result.sheet, rows: result.sheet.rows.slice(0, PREVIEW_ROWS) };
  host.append(
    el('div', { class: 'sheet-meta' }, [
      `${result.sheet.totalRows.toLocaleString()} row(s) · ${result.sheet.headers.length} column(s)` +
        (result.sheet.totalRows > PREVIEW_ROWS ? ` (showing first ${PREVIEW_ROWS.toLocaleString()})` : ''),
    ]),
  );
  if (view.rows.length) host.append(createDataGrid(view, { formatted: true }));
}

function msg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
