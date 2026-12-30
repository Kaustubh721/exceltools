// Compare: diff two spreadsheets on one or more key columns. Shows rows only in A,
// only in B, changed (same key, different values, with the changed fields), and
// unchanged. The full diff can be downloaded as a report.
import { createDropzone, firstSteps } from '../ui/dropzone';
import { createDataGrid } from '../ui/datagrid';
import { toast } from '../ui/toast';
import { el, button, selectField } from '../ui/controls';
import { headerField } from '../ui/headerpick';
import { buildSheet } from '../ui/deliver';
import { handOver } from '../ui/checks';
import { passOn } from '../ui/passon';
import { dataNotes } from '../ui/datanotes';
import type { Run } from '../core/evidence';
import { openFile, onLeave } from '../core/workspace';
import { columnLabels, diffSheets, type DiffOptions, type DiffResult } from '../core/transform';
import type { Workbook, SheetData, ExportFormat } from '../core/types';

const PREVIEW_ROWS = 3000;

interface Side {
  fileName: string;
  wb: Workbook;
  idx: number; // sheet chosen
}

let A: Side | null = null;
let B: Side | null = null;

export function mountCompare(root: HTMLElement): void {
  A = null;
  B = null;
  onLeave(() => (A = B = null));
  root.innerHTML = `
    <div class="tool-body">
      <div class="compare-drops">
        <div class="compare-slot"><div class="slot-label">File A (baseline)</div><div id="dzA"></div></div>
        <div class="compare-slot"><div class="slot-label">File B (compared)</div><div id="dzB"></div></div>
      </div>
      <div id="config"></div>
      <div id="result"></div>
    </div>`;

  mountSlot(root, 'A');
  mountSlot(root, 'B');
  renderConfig(root);
}

function mountSlot(root: HTMLElement, side: 'A' | 'B'): void {
  const host = root.querySelector<HTMLElement>(`#dz${side}`)!;
  host.innerHTML = '';
  host.append(
    createDropzone({
      steps: false,
      onError: (m) => toast(m, 'error'),
      onWarning: (m) => toast(m, 'warning', 7000),
      onFiles: async (files) => {
        const file = files[0];
        try {
          const wb = await openFile(file);
          const loaded = { fileName: file.name, wb, idx: 0 };
          if (side === 'A') A = loaded;
          else B = loaded;
          renderLoaded(root, side, file.name);
          renderConfig(root);
        } catch (e) {
          toast(`Could not parse "${file.name}": ${msg(e)}`, 'error', 8000);
        }
      },
    }),
  );
}

function renderLoaded(root: HTMLElement, side: 'A' | 'B', fileName: string): void {
  const host = root.querySelector<HTMLElement>(`#dz${side}`)!;
  host.innerHTML = '';
  host.append(
    el('div', { class: 'slot-loaded' }, [
      el('span', { class: 'file-name' }, [fileName]),
      button('Change', () => mountSlot(root, side), 'btn-ghost'),
    ]),
  );
}

function renderConfig(root: HTMLElement): void {
  const host = root.querySelector<HTMLElement>('#config')!;
  host.innerHTML = '';
  root.querySelector<HTMLElement>('#result')!.innerHTML = '';
  if (!A || !B) return void host.append(firstSteps('compare'));
  const sides = { A, B };
  const sheetOf = (s: 'A' | 'B'): SheetData => sides[s].wb.sheets[sides[s].idx];

  const pickers = (['A', 'B'] as const).flatMap((s) => {
    const side = sides[s];
    const { wrap, select } = selectField(`Sheet ${s}`, side.wb.sheets.map((sh, i) => ({ value: String(i), label: sh.name })), String(side.idx));
    select.addEventListener('change', () => {
      side.idx = Number(select.value);
      renderConfig(root);
    });
    const head = headerField(sheetOf(s), (sh) => {
      side.wb.sheets[side.idx] = sh;
      renderConfig(root);
    }, `Header row ${s}`);
    return [wrap, head];
  });

  // Rows are matched on one or more pairs of columns, whatever each file calls them.
  const labels = { A: columnLabels(sheetOf('A').headers), B: columnLabels(sheetOf('B').headers) };
  const keys: { a: number; b: number }[] = [];
  const addKey = () => {
    const free = labels.A.findIndex((h, i) => labels.B.includes(h) && !keys.some((k) => k.a === i));
    keys.push(free === -1 ? { a: 0, b: 0 } : { a: free, b: labels.B.indexOf(labels.A[free]) });
  };
  addKey();
  const keyHost = el('div', { class: 'key-pairs' });
  const renderKeys = () => {
    keyHost.innerHTML = '';
    keys.forEach((k, n) => {
      const pick = (side: 'a' | 'b', names: string[]) => {
        const S = side.toUpperCase();
        const { wrap, select } = selectField(n ? `and in ${S}` : `Key in ${S}`, names.map((h, i) => ({ value: String(i), label: h })), String(k[side]));
        select.addEventListener('change', () => (k[side] = Number(select.value)));
        return wrap;
      };
      const drop = button('✕', () => {
        keys.splice(n, 1);
        renderKeys();
      }, 'btn-x');
      drop.setAttribute('aria-label', 'Remove this key column');
      keyHost.append(el('div', { class: 'key-pair' }, [pick('a', labels.A), pick('b', labels.B), ...(keys.length > 1 ? [drop] : [])]));
    });
  };
  renderKeys();
  const more = button('Add key column', () => {
    addKey();
    renderKeys();
  }, 'btn-ghost');

  const tolerance = el('input', { type: 'number', class: 'field-input', value: '0', min: '0', step: 'any' });
  const check = (label: string, hint: string) => {
    const input = el('input', { type: 'checkbox' });
    return { input, node: el('label', { class: 'clean-toggle' }, [input, el('span', { class: 'radio-label' }, [label]), el('span', { class: 'radio-hint' }, [hint])]) };
  };
  const looseKeys = check('Loose keys', '"INV-1 " matches "inv-1"');
  const looseText = check('Loose text', 'ignore capitals and extra spaces in other columns');

  const run = button('Compare', () => {
    const opts: DiffOptions = { tolerance: Math.max(0, Number(tolerance.value) || 0), looseKeys: looseKeys.input.checked, looseText: looseText.input.checked };
    const by = keys.map((k) => (labels.A[k.a] === labels.B[k.b] ? labels.A[k.a] : `${labels.A[k.a]} = ${labels.B[k.b]}`)).join(' + ');
    const step = [
      `Compared by ${by}`,
      opts.tolerance ? `figures within ${opts.tolerance} count as equal` : 'figures must be equal',
      opts.looseKeys && 'keys matched ignoring capitals and spaces',
      opts.looseText && 'text compared ignoring capitals and spaces',
    ].filter(Boolean).join('; ');
    const [a, b] = [sheetOf('A'), sheetOf('B')];
    renderResult(root, a, b, diffSheets(a, b, keys.map((k) => k.a), keys.map((k) => k.b), opts), step);
  });

  host.append(
    el('div', { class: 'config-bar' }, pickers),
    ...dataNotes((['A', 'B'] as const).map((s) => ({ label: `File ${s}`, sheet: sheetOf(s) }))),
    el('div', { class: 'options-panel' }, [
      el('div', { class: 'key-block' }, [keyHost, more]),
      el('div', { class: 'compare-rules' }, [
        el('label', { class: 'field' }, [el('span', { class: 'field-label' }, ['Allowed difference in figures']), tolerance]),
        looseKeys.node,
        looseText.node,
      ]),
    ]),
    el('div', { class: 'config-bar' }, [run]),
  );
}

/** Things about the keys that change how far the result can be relied on. */
function keyNotes(s: DiffResult['summary']): string[] {
  const n = (x: number): string => x.toLocaleString();
  return [
    ...(s.nearKeys ? [`${n(s.nearKeys)} unmatched row(s) in A would match a row in B if capitals and spaces were ignored. Turn on Loose keys to match them.`] : []),
    ...(s.dupKeysA || s.dupKeysB
      ? [`Some keys are on more than one row (extra rows: A ${n(s.dupKeysA)}, B ${n(s.dupKeysB)}). Every row was compared, pairing the most alike. Add a key column, such as a line number, to pair them exactly.`]
      : []),
    ...(s.blankKeysA || s.blankKeysB ? [`Some rows have a blank key (A ${n(s.blankKeysA)}, B ${n(s.blankKeysB)}). Blank matches blank, so look at these by hand.`] : []),
  ];
}

function renderResult(root: HTMLElement, a: SheetData, b: SheetData, result: DiffResult, step: string): void {
  const host = root.querySelector<HTMLElement>('#result')!;
  host.innerHTML = '';
  const { summary } = result;

  const chip = (label: string, n: number, cls: string) =>
    el('div', { class: `diff-chip ${cls}` }, [el('span', { class: 'chip-n' }, [String(n)]), el('span', {}, [label])]);

  const chips = el('div', { class: 'diff-summary' }, [
    chip('Only in A', summary.onlyA, 'c-a'),
    chip('Only in B', summary.onlyB, 'c-b'),
    chip('Changed', summary.changed, 'c-changed'),
    chip('Unchanged', summary.same, 'c-same'),
  ]);

  // Filter: hide unchanged by default (usually the noise).
  let hideSame = true;
  const toggle = el('input', { type: 'checkbox' });
  toggle.checked = hideSame;
  const filterLabel = el('label', { class: 'checkbox' }, [toggle, el('span', {}, ['Hide unchanged rows'])]);

  const gridHost = el('div', { class: 'grid-host' });
  const renderGrid = () => {
    const rows = hideSame ? result.sheet.rows.filter((r) => r[0] !== 'Same') : result.sheet.rows;
    const view: SheetData = { ...result.sheet, rows: rows.slice(0, PREVIEW_ROWS), totalRows: rows.length };
    gridHost.innerHTML = '';
    gridHost.append(
      el('div', { class: 'sheet-meta' }, [
        `${rows.length.toLocaleString()} row(s)` + (rows.length > PREVIEW_ROWS ? ` (showing first ${PREVIEW_ROWS.toLocaleString()})` : ''),
      ]),
    );
    if (rows.length) gridHost.append(createDataGrid(view, { formatted: true }));
    else gridHost.append(el('div', { class: 'empty' }, ['No differences to show.']));
  };
  toggle.addEventListener('change', () => {
    hideSame = toggle.checked;
    renderGrid();
  });

  const dl = selectField('Download report as', [
    { value: 'xlsx', label: 'Excel (.xlsx)' },
    { value: 'csv', label: 'CSV (.csv)' },
  ], 'xlsx');
  const side = (name: 'A' | 'B', rows: number, only: number) => ({
    title: `File ${name}`,
    lines: [{ label: 'Read', rows }, { label: `Only in ${name}`, rows: only }, { label: 'Changed', rows: summary.changed }, { label: 'Unchanged', rows: summary.same }],
    ok: rows === only + summary.changed + summary.same,
  });
  const record: Run = {
    inputs: [a, b],
    results: [result.sheet],
    tallies: [side('A', a.rows.length, summary.onlyA), side('B', b.rows.length, summary.onlyB)],
    steps: [step],
  };
  const dlBtn = button('Download diff', async () => {
    try {
      const out = await buildSheet(result.sheet, dl.select.value as ExportFormat, 'diff');
      toast(`Diff report downloaded → ${out.name}`, 'success', 3000);
      await handOver(checks, record, out);
    } catch (e) {
      toast(`Download failed: ${msg(e)}`, 'error', 8000);
    }
  });
  const checks = el('div');

  const notes = keyNotes(summary);
  host.append(
    chips,
    ...(notes.length ? [el('div', { class: 'stage-expects' }, notes.map((t) => el('div', {}, [t])))] : []),
    el('div', { class: 'config-bar' }, [filterLabel, dl.wrap, dlBtn, passOn(() => ({ name: 'Comparison', run: record }))]),
    checks,
    gridHost,
  );
  renderGrid();
}

function msg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
