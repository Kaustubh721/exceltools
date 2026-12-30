// Convert: one spreadsheet → CSV / TSV / JSON / Markdown / HTML / XLSX.
// Reuses the worker's per-sheet serializer; picks a sheet, picks a format,
// downloads locally.
import { createDropzone } from '../ui/dropzone';
import { createDataGrid } from '../ui/datagrid';
import { toast } from '../ui/toast';
import { selectField, button, el, escapeHtml } from '../ui/controls';
import { tableSetupCard, type SourceSetup } from '../ui/source-setup';
import { renderSheetPanel } from '../ui/datapanel';
import { openDataPanel, closeDataPanel, setCrumb } from '../app/shell';
import { openFile } from '../core/workspace';
import { headerField } from '../ui/headerpick';
import { buildSheet } from '../ui/deliver';
import { handOver } from '../ui/checks';
import { errorNote } from '../ui/datanotes';
import { resolveSource } from '../core/source';
import type { Workbook, ExportFormat, SheetData } from '../core/types';

const FORMATS: { value: ExportFormat; label: string }[] = [
  { value: 'csv', label: 'CSV (.csv)' },
  { value: 'tsv', label: 'TSV (.tsv)' },
  { value: 'json', label: 'JSON (.json)' },
  { value: 'md', label: 'Markdown (.md)' },
  { value: 'html', label: 'HTML (.html)' },
  { value: 'xlsx', label: 'Excel (.xlsx)' },
];

const PREVIEW_ROWS = 2000;

export function mountConverter(root: HTMLElement): void {
  root.innerHTML = `
    <div class="tool-body" id="body"></div>`;
  const body = root.querySelector<HTMLElement>('#body')!;
  reset(body);
}

function reset(body: HTMLElement): void {
  body.innerHTML = '';
  closeDataPanel();
  setCrumb('');
  body.append(
    createDropzone({
      onError: (m) => toast(m, 'error'),
      onWarning: (m) => toast(m, 'warning', 7000),
      onFiles: async (files) => {
        const file = files[0];
        body.innerHTML = `<div class="loading">Parsing <strong>${escapeHtml(file.name)}</strong>…</div>`;
        try {
          const wb = await openFile(file);
          if (!body.isConnected) return; // left while it was being read
          renderConfig(body, file.name, wb);
        } catch (e) {
          toast(`Could not parse "${file.name}": ${msg(e)}`, 'error', 8000);
          reset(body);
        }
      },
    }),
  );
}

const sheetLabel = (s: SheetData): string => `Sheet: ${s.name} (${s.totalRows} rows)`;

function renderConfig(body: HTMLElement, fileName: string, wb: Workbook): void {
  body.innerHTML = '';

  // Sources = plain sheets + any native Excel Tables (which get a column setup).
  const sourceOpts = [
    ...wb.sheets.map((s, i) => ({ value: `s${i}`, label: sheetLabel(s) })),
    ...wb.tables.map((t, i) => ({ value: `t${i}`, label: `Table: ${t.name} (${t.grid.length - 1} rows)` })),
  ];
  const { wrap: srcWrap, select: srcSel } = selectField('Source', sourceOpts, 's0');
  const { wrap: fmtWrap, select: fmtSel } = selectField('Output format', FORMATS.map((f) => ({ value: f.value, label: f.label })), 'csv');

  const setupHost = el('div', { class: 'setup-cards' });
  const headHost = el('span');
  const checks = el('div');
  const gridHost = el('div', { class: 'grid-host' });
  let setup: SourceSetup | null = null;

  // Resolve the current selection to a SheetData (live, honouring table edits).
  const currentSheet = (): SheetData =>
    setup ? resolveSource(setup.def, setup.getSpec()) : wb.sheets[Number(srcSel.value.slice(1))];

  const renderPreview = () => {
    const all = currentSheet();
    const sheet = previewSheet(all);
    gridHost.replaceChildren(...errorNote([all]), sheet.rows.length ? createDataGrid(sheet) : el('div', { class: 'empty' }, ['No data rows.']));
  };

  const showPanel = () => {
    // Sheets are the pickable sources; an Excel Table's columns are edited in
    // its own card, so listing them twice would be two places to change one.
    if (!wb.sheets.length) return closeDataPanel();
    const idx = srcSel.value.startsWith('s') ? Number(srcSel.value.slice(1)) : -1;
    renderSheetPanel(openDataPanel({ title: 'Your data', label: 'Sheets and columns in this file' }), {
      fileName,
      sheets: wb.sheets,
      activeIndex: idx,
      onPick: (i) => {
        srcSel.value = `s${i}`;
        onSourceChange();
      },
    });
  };

  const onSourceChange = () => {
    const v = srcSel.value;
    setupHost.innerHTML = headHost.innerHTML = checks.innerHTML = '';
    if (v.startsWith('t')) {
      setup = tableSetupCard(wb.tables[Number(v.slice(1))]);
      setupHost.append(setup.el);
    } else {
      setup = null;
      const i = Number(v.slice(1));
      headHost.append(
        headerField(wb.sheets[i], (s) => {
          wb.sheets[i] = s;
          srcSel.selectedOptions[0].textContent = sheetLabel(s);
          onSourceChange();
        }),
      );
    }
    renderPreview();
    showPanel();
  };
  srcSel.addEventListener('change', onSourceChange);

  const convertBtn = button('Convert & download', async () => {
    try {
      const sheet = currentSheet();
      const format = fmtSel.value as ExportFormat;
      const out = await buildSheet(sheet, format, fileName.replace(/\.[^.]+$/, ''));
      toast(`Converted "${sheet.name}" → ${out.name}`, 'success', 3500);
      // A table's columns can be renamed, dropped or retyped in its setup card,
      // so its rows are what that card resolved to, not the sheet as read.
      await handOver(checks, { inputs: [sheet], results: [sheet], steps: [`Converted ${setup ? 'table' : 'sheet'} "${sheet.name}" to ${format.toUpperCase()}`] }, out);
    } catch (e) {
      toast(`Conversion failed: ${msg(e)}`, 'error', 8000);
    }
  });

  const openAnother = button('Open another', () => reset(body), 'btn-ghost');
  const head = el('div', { class: 'workbook-bar' }, [
    el('span', { class: 'wb-name' }, [fileName]),
    el('span', { class: 'wb-meta' }, [
      `${wb.sheets.length} sheet${wb.sheets.length === 1 ? '' : 's'}` + (wb.tables.length ? ` · ${wb.tables.length} table${wb.tables.length === 1 ? '' : 's'}` : ''),
    ]),
    openAnother,
  ]);

  setCrumb(fileName);
  body.append(head, el('div', { class: 'config-bar' }, [srcWrap, headHost, fmtWrap, convertBtn]), checks, setupHost, gridHost);
  onSourceChange();
}

function previewSheet(sheet: SheetData): SheetData {
  return sheet.rows.length > PREVIEW_ROWS ? { ...sheet, rows: sheet.rows.slice(0, PREVIEW_ROWS) } : sheet;
}

function msg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
