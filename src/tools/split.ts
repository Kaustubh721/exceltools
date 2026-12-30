// Split: break one sheet into many files (delivered as a single .zip), or into
// many sheets of one workbook. How it is split lives in ui/splitrule.ts and
// core/transform.ts; how the files are built, in ui/deliver.ts.
import { createDropzone } from '../ui/dropzone';
import { toast } from '../ui/toast';
import { noticeIfPlain } from '../ui/formatnotice';
import { headerField } from '../ui/headerpick';
import { splitControls, type SplitChoice } from '../ui/splitrule';
import { buildSplit, confirmSize, SPLIT_OUTPUTS, type SplitOutput } from '../ui/deliver';
import { handOver } from '../ui/checks';
import { passOn } from '../ui/passon';
import { dataNotes } from '../ui/datanotes';
import { leaveOut, leftOutStep } from '../core/leftout';
import { resultName } from '../core/trail';
import type { Run } from '../core/evidence';
import { el, button, selectField } from '../ui/controls';
import { openFile, onLeave } from '../core/workspace';
import { applySplit, describeSplit, splitBySheet, UNMATCHED_KEY, type SplitPart } from '../core/transform';
import type { Workbook } from '../core/types';

let wb: Workbook | null = null;
let fileName = 'data';
let baseName = 'data';
let sheetIdx = 0;
let noTotals = false;
let output: SplitOutput = 'xlsx';
let choice: SplitChoice | { kind: SplitChoice['kind'] } = { kind: 'column' };

export function mountSplit(root: HTMLElement): void {
  wb = null;
  onLeave(() => (wb = null));
  output = 'xlsx';
  choice = { kind: 'column' };
  root.innerHTML = `
    <div class="tool-body"><div id="dz"></div><div id="config"></div><div id="checks"></div></div>`;
  root.querySelector('#dz')!.append(
    createDropzone({
      onError: (m) => toast(m, 'error'),
      onWarning: (m) => toast(m, 'warning', 7000),
      onFiles: async (files) => {
        const file = files[0];
        fileName = file.name;
        baseName = file.name.replace(/\.[^.]+$/, '') || 'data';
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
  const host = root.querySelector<HTMLElement>('#config')!;
  host.innerHTML = '';
  root.querySelector<HTMLElement>('#checks')!.innerHTML = '';
  if (!wb) return;
  const { sheets } = wb;
  const sheet = sheets[sheetIdx];

  const { wrap: sheetWrap, select: sheetSel } = selectField(
    'Sheet',
    sheets.map((s, i) => ({ value: String(i), label: `${s.name} (${s.totalRows} rows)` })),
    String(sheetIdx),
  );
  // A different sheet or header means different columns: keep the kind of split
  // chosen, and start its settings again.
  const reload = () => {
    choice = { kind: choice.kind };
    renderConfig(root);
  };
  sheetSel.addEventListener('change', () => {
    sheetIdx = Number(sheetSel.value);
    reload();
  });
  const headWrap = headerField(sheet, (s) => {
    sheets[sheetIdx] = s;
    reload();
  });

  const { wrap: outWrap, select: outSel } = selectField('Split into', SPLIT_OUTPUTS, output);
  const rule = splitControls({ sheet, tabs: sheets.length, start: choice, onChange: () => update() });
  const estimate = el('div', { class: 'sheet-meta' });
  const notes = el('div', {}, dataNotes([{ label: fileName, sheet }], {
    leave: noTotals,
    onChange: (leave) => {
      noTotals = leave;
      update();
    },
  }));
  const goBtn = button('Split & download .zip', () => runSplit(root, getParts));

  const getParts = (): SplitPart[] => (choice.kind === 'sheet' ? splitBySheet(sheets) : applySplit(leaveOut([sheet], noTotals).sheets[0], choice as Exclude<SplitChoice, { kind: 'sheet' }>));

  const update = () => {
    choice = rule.get();
    const bySheet = choice.kind === 'sheet';
    // `hidden` loses to .field's display:flex, so drive display directly.
    for (const w of [sheetWrap, headWrap, notes]) w.style.display = bySheet ? 'none' : '';
    // Splitting tabs into tabs would hand back the same workbook.
    outSel.querySelector<HTMLOptionElement>('[value="sheets"]')!.disabled = bySheet;
    if (bySheet && output === 'sheets') outSel.value = output = 'xlsx';
    goBtn.textContent = output === 'sheets' ? 'Split & download workbook' : 'Split & download .zip';

    // A rule the user is midway through typing (an unfinished regex, say) throws.
    // Report it on the estimate line instead of on the console, and keep the
    // button live so a corrected rule needs no reload.
    let parts: SplitPart[];
    try {
      parts = getParts();
    } catch (e) {
      estimate.textContent = `Cannot split: ${msg(e)}`;
      return;
    }
    const n = parts.length;
    const stray = parts.find((p) => p.key === UNMATCHED_KEY);
    const unit = output === 'sheets' ? 'sheet' : 'file';
    estimate.textContent =
      `Will produce ${n} ${unit}${n === 1 ? '' : 's'}${unit === 'sheet' ? ' in one workbook' : ''}.` +
      (stray ? ` ${stray.sheet.rows.length} row(s) had no usable key — collected in ${UNMATCHED_KEY}.` : '');
  };
  outSel.addEventListener('change', () => {
    output = outSel.value as SplitOutput;
    update();
  });

  host.append(
    el('div', { class: 'workbook-bar' }, [
      el('span', { class: 'wb-name' }, [baseName]),
      button('Open another', () => mountSplit(root), 'btn-ghost'),
    ]),
    el('div', { class: 'config-bar' }, [sheetWrap, headWrap, outWrap]),
    notes,
    el('div', { class: 'options-panel' }, rule.nodes),
    estimate,
    el('div', { class: 'config-bar' }, [
      goBtn,
      passOn(() => {
        const parts = getParts();
        if (!parts.length || !confirmSize(parts.length, 'sheets')) return null;
        return { name: resultName(fileName, 'split'), run: recordOf(parts, 'sheets'), sheets: parts.map((p) => ({ ...p.sheet, name: p.key })) };
      }),
    ]),
  );
  update();
}

function recordOf(parts: SplitPart[], into: SplitOutput): Run {
  const bySheet = choice.kind === 'sheet';
  const how = bySheet ? 'Split by sheet' : describeSplit(choice as Exclude<SplitChoice, { kind: 'sheet' }>);
  const unit = into === 'sheets' ? 'sheets in one workbook' : `${into === 'csv' ? 'CSV' : 'Excel'} files`;
  const inputs = bySheet ? wb!.sheets : [wb!.sheets[sheetIdx]];
  const { removed, findings } = bySheet ? { removed: [], findings: [] } : leaveOut(inputs, noTotals);
  return { inputs, results: parts.map((p) => p.sheet), removed, findings, steps: [...leftOutStep(removed), `${how}, into ${parts.length} ${unit}`] };
}

async function runSplit(root: HTMLElement, getParts: () => SplitPart[]): Promise<void> {
  try {
    const parts = getParts();
    if (!parts.length) return toast('Nothing to split.', 'warning');
    if (!confirmSize(parts.length, output)) return;
    const bySheet = choice.kind === 'sheet';
    const out = await buildSplit(parts, output, `${baseName}_split`, bySheet);
    toast(`Split into ${parts.length} ${output === 'sheets' ? 'sheet' : 'file'}(s) → ${out.name}`, 'success', 3500);
    if (output !== 'csv') noticeIfPlain(parts.map((p) => ({ fileName, sheet: p.sheet })));
    await handOver(root.querySelector<HTMLElement>('#checks')!, recordOf(parts, output), out);
  } catch (e) {
    toast(`Split failed: ${msg(e)}`, 'error', 8000);
  }
}

function msg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
