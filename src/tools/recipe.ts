// Recipes: set up a monthly job once (clean, stack, remove duplicates, split),
// save the settings, and run them again on next month's files. The work itself is
// in core/recipe.ts; this file is the screen.
import { createDropzone } from '../ui/dropzone';
import { toast } from '../ui/toast';
import { noticeIfPlain } from '../ui/formatnotice';
import { headerField } from '../ui/headerpick';
import { cleanControls, CLEAN_DEFAULTS } from '../ui/cleanrules';
import { splitControls } from '../ui/splitrule';
import { buildSheet, buildSplit, confirmSize, SPLIT_OUTPUTS } from '../ui/deliver';
import { handOver } from '../ui/checks';
import { passOn } from '../ui/passon';
import { overlapNote } from '../ui/overlap';
import { dataNotes } from '../ui/datanotes';
import { savedList } from '../ui/saved';
import { el, button, selectField, checkboxList, radioGroup } from '../ui/controls';
import { isFrom, isSameFile, openFile, onLeave } from '../core/workspace';
import { columnLabels, type SplitRule } from '../core/transform';
import {
  columnChange,
  columnsOf,
  deleteRecipe,
  describeSteps,
  fitSheet,
  loadRecipes,
  runRecipe,
  saveRecipe,
  type Recipe,
  type RecipeOutput,
  type RecipeSteps,
} from '../core/recipe';
import type { SheetData } from '../core/types';

interface Input {
  file: string;
  source: string; // file, plus the tab when it has several
  sheet: SheetData;
  use: boolean;
  fits: boolean;
}

let inputs: Input[] = [];
let recipe: Recipe | null = null;
let steps: RecipeSteps = freshSteps();
// Settings of a step that is switched off, kept in case it is switched on again.
let cleanOpts = { ...CLEAN_DEFAULTS };
let dedupeOpts: NonNullable<RecipeSteps['dedupe']> = { keys: [], keep: 'first' };
let splitRule: SplitRule | null = null;

function freshSteps(): RecipeSteps {
  return { clean: undefined, addSource: true, output: 'xlsx' };
}

const chosen = (): Input[] => inputs.filter((i) => i.use);

export function mountRecipe(root: HTMLElement): void {
  inputs = [];
  onLeave(() => (inputs = []));
  adopt(null);
  root.innerHTML = `
    <div class="tool-body">
      <div id="saved"></div>
      <div id="dz"></div>
      <div id="files"></div>
      <div id="steps"></div>
      <div id="run"></div>
      <div id="checks"></div>
    </div>`;
  part(root, 'dz').append(
    createDropzone({
      multiple: true,
      onError: (m) => toast(m, 'error'),
      onWarning: (m) => toast(m, 'warning', 7000),
      onFiles: (files) => addFiles(root, files),
      isUsed: (f) => inputs.some((i) => isFrom(i.sheet.source, f)),
    }),
  );
  render(root);
}

const part = (root: HTMLElement, id: string): HTMLElement => root.querySelector<HTMLElement>(`#${id}`)!;

/** Take on a saved recipe's settings, or go back to a blank one. */
function adopt(r: Recipe | null): void {
  recipe = r;
  steps = r ? structuredClone(r.steps) : freshSteps();
  cleanOpts = { ...CLEAN_DEFAULTS, ...steps.clean };
  if (steps.clean) steps.clean = cleanOpts;
  dedupeOpts = steps.dedupe ?? { keys: [], keep: 'first' };
  splitRule = steps.split ?? null;
}

async function addFiles(root: HTMLElement, files: File[]): Promise<void> {
  for (const file of files) {
    try {
      const wb = await openFile(file);
      // The same rows twice would double every total.
      const fresh = wb.sheets.filter((s) => !inputs.some((i) => i.sheet.name === s.name && isSameFile(i.sheet.source, s.source)));
      if (wb.sheets.length && !fresh.length) toast(`"${file.name}" is already in the list, so it was not added again.`, 'info', 5000);
      for (const sheet of fresh) {
        const source = wb.sheets.length > 1 ? `${file.name}#${sheet.name}` : file.name;
        inputs.push(fit({ file: file.name, source, sheet, use: sheet.rows.length > 0, fits: true }));
      }
    } catch (e) {
      toast(`Skipped "${file.name}": ${msg(e)}`, 'error', 7000);
    }
  }
  render(root);
}

/** Line an input up with the recipe in use: find its header, set aside what does not match. */
function fit(i: Input): Input {
  if (!recipe) return i;
  const { sheet, fits } = fitSheet(recipe, i.sheet);
  return { ...i, sheet, fits, use: fits && sheet.rows.length > 0 };
}

function render(root: HTMLElement): void {
  renderSaved(root);
  renderFiles(root);
  renderSteps(root);
}

function renderSaved(root: HTMLElement): void {
  part(root, 'saved').replaceChildren(
    ...savedList<Recipe>({
      title: 'Saved recipes',
      what: 'recipe',
      items: loadRecipes(),
      active: recipe?.name,
      describe: (r) => describeSteps(r.steps),
      onUse: (r) => {
        adopt(r);
        inputs = inputs.map(fit);
        render(root);
      },
      onDelete: (r) => {
        deleteRecipe(r.name);
        if (r.name === recipe?.name) recipe = null;
        render(root);
      },
    }),
  );
}

function renderFiles(root: HTMLElement): void {
  const host = part(root, 'files');
  host.innerHTML = '';
  if (!inputs.length) {
    if (recipe) host.append(el('p', { class: 'sheet-meta' }, [`"${recipe.name}" is ready. Add the new files to run it.`]));
    return;
  }
  host.append(
    el('div', { class: 'file-list-head' }, [`${chosen().length} of ${inputs.length} sheet(s) in use`]),
    el('div', { class: 'file-list' }, inputs.map((i, n) => {
      const use = el('input', { type: 'checkbox' });
      use.checked = i.use;
      use.addEventListener('change', () => {
        i.use = use.checked;
        render(root);
      });
      const drop = button('✕', () => {
        inputs.splice(n, 1);
        render(root);
      }, 'btn-x');
      drop.setAttribute('aria-label', `Remove ${i.source}`);
      return el('div', { class: 'file-row' }, [
        el('label', { class: 'checkbox file-name' }, [use, el('span', {}, [i.source])]),
        el('span', { class: 'file-meta' }, [i.fits ? `${i.sheet.headers.length} cols · ${i.sheet.totalRows} rows` : 'Columns do not match this recipe']),
        headerField(i.sheet, (s) => {
          i.sheet = s;
          render(root);
        }, `Header row in ${i.source}`),
        drop,
      ]);
    })),
  );
}

/** How this month's columns differ from the recipe's, in plain words. */
function changes(): string[] {
  if (!recipe) return [];
  const names = (list: string[]): string => list.map((c) => `"${c}"`).join(', ');
  return chosen().flatMap((i) => {
    const { missing, added } = columnChange(recipe!, i.sheet);
    return [...(missing.length ? [`${i.source} has no ${names(missing)}`] : []), ...(added.length ? [`${i.source} has new ${names(added)}`] : [])];
  });
}

/** The rows as they stand after cleaning and stacking: what later steps choose from. */
const staged = (): SheetData => runRecipe(chosen(), { ...steps, dedupe: undefined, split: undefined }).parts[0].sheet;

function renderSteps(root: HTMLElement): void {
  const host = part(root, 'steps');
  // Rebuilding replaces the control in use; put the keyboard back where it was.
  const controls = () => [...host.querySelectorAll<HTMLElement>('input, select')];
  const at = controls().indexOf(document.activeElement as HTMLElement);
  host.innerHTML = '';
  part(root, 'checks').innerHTML = '';
  part(root, 'run').innerHTML = '';
  if (!chosen().length) return;

  const sheet = staged();
  const labels = columnLabels(sheet.headers);
  const step = (title: string, on: boolean, setOn: ((on: boolean) => void) | null, body: () => HTMLElement[]): HTMLElement => {
    const box = el('input', { type: 'checkbox' });
    box.checked = on;
    box.disabled = !setOn;
    box.addEventListener('change', () => {
      setOn?.(box.checked);
      renderSteps(root);
    });
    return el('section', { class: `recipe-step${on ? '' : ' is-off'}` }, [
      el('label', { class: 'recipe-step-head' }, [box, el('span', { class: 'radio-label' }, [title])]),
      ...(on ? [el('div', { class: 'recipe-step-body' }, body())] : []),
    ]);
  };

  host.append(
    ...dataNotes(chosen().map((i) => ({ label: i.source, sheet: i.sheet })), {
      leave: Boolean(steps.leaveTotals),
      onChange: (leave) => {
        steps.leaveTotals = leave;
        renderSteps(root);
      },
    }),
    el('div', { class: 'recipe-steps' }, [
      step('Clean each file', Boolean(steps.clean), (on) => (steps.clean = on ? cleanOpts : undefined), () => {
        const { caseField, toggles } = cleanControls(cleanOpts);
        const body = el('div', { class: 'recipe-clean' }, [toggles, caseField]);
        // Cleaning can change which values the later steps see.
        body.addEventListener('change', () => renderSteps(root));
        return [body];
      }),
      step('Stack into one sheet', true, null, () => {
        const src = el('input', { type: 'checkbox' });
        src.checked = steps.addSource;
        src.addEventListener('change', () => {
          steps.addSource = src.checked;
          renderSteps(root);
        });
        return [el('label', { class: 'checkbox' }, [src, el('span', {}, ['Add "Source" column'])])];
      }),
      step('Remove duplicates', Boolean(steps.dedupe), (on) => (steps.dedupe = on ? dedupeOpts : undefined), () => {
        // Saved keys these files lack stay listed and ticked, so the gap is seen.
        const all = [...labels, ...dedupeOpts.keys.filter((k) => !labels.includes(k))];
        const list = checkboxList('Duplicate key columns', all.map((c) => (labels.includes(c) ? c : `${c} (not in these files)`)), (i) => dedupeOpts.keys.includes(all[i]));
        list.wrap.addEventListener('change', () => {
          dedupeOpts.keys = list.getChecked().map((i) => all[i]);
          renderRun(root);
        });
        return [
          list.wrap,
          radioGroup('recipe-keep', [
            { value: 'first', label: 'Keep first', hint: 'leave all columns unticked to match whole rows' },
            { value: 'last', label: 'Keep last' },
          ], dedupeOpts.keep, (v) => {
            dedupeOpts.keep = v as 'first' | 'last';
            renderRun(root);
          }),
        ];
      }),
      step('Split', Boolean(steps.split), (on) => (steps.split = on ? splitRule ?? { kind: 'column', column: labels[0] } : undefined), () => {
        const rule = splitControls({
          sheet,
          start: steps.split,
          onChange: () => {
            steps.split = splitRule = rule.get() as SplitRule;
            renderRun(root);
          },
        });
        return rule.nodes;
      }),
    ]),
  );
  if (at !== -1) controls()[at]?.focus({ preventScroll: true });
  renderRun(root);
}

function renderRun(root: HTMLElement): void {
  const host = part(root, 'run');
  const typed = host.querySelector<HTMLInputElement>('.recipe-name')?.value;
  host.innerHTML = '';
  part(root, 'checks').innerHTML = '';

  const outputs = steps.split ? SPLIT_OUTPUTS : [{ value: 'xlsx', label: 'Excel (.xlsx)' }, { value: 'csv', label: 'CSV (.csv)' }];
  if (!steps.split && steps.output === 'sheets') steps.output = 'xlsx';
  const { wrap: outWrap, select: outSel } = selectField('Output', outputs, steps.output);
  outSel.addEventListener('change', () => (steps.output = outSel.value as RecipeOutput));

  let estimate: string;
  try {
    const { parts } = runRecipe(chosen(), steps);
    const rows = parts.reduce((n, p) => n + p.sheet.rows.length, 0);
    estimate = `Will produce ${rows.toLocaleString()} row(s)${steps.split ? ` in ${parts.length.toLocaleString()} part(s)` : ''}.`;
  } catch (e) {
    estimate = `Cannot run: ${msg(e)}`;
  }

  const name = el('input', { class: 'field-input recipe-name', placeholder: 'Monthly purchase register' });
  name.value = typed ?? recipe?.name ?? '';
  const save = button('Save recipe', () => {
    const title = name.value.trim();
    if (!title) {
      toast('Give the recipe a name first.', 'warning');
      name.focus();
      return;
    }
    if (title !== recipe?.name && loadRecipes().some((r) => r.name === title) && !confirm(`Replace the saved recipe "${title}"?`)) return;
    try {
      const saved: Recipe = { name: title, savedAt: Date.now(), steps: structuredClone(steps), ...columnsOf(chosen().map((i) => i.sheet)) };
      saveRecipe(saved);
      recipe = saved;
      toast(`Recipe "${title}" saved in this browser.`, 'success', 3500);
      renderSaved(root);
      renderRun(root);
    } catch (e) {
      toast(msg(e), 'error', 8000);
    }
  }, 'btn-ghost');

  const moved = changes();
  host.append(
    ...(moved.length
      ? [el('div', { class: 'stage-expects', role: 'status' }, [
          el('strong', {}, ['The columns have changed since this recipe was saved']),
          ...moved.map((m) => el('div', {}, [`${m}.`])),
          el('div', {}, ['Check the steps above before you run it. Saving the recipe again accepts the new columns.']),
        ])]
      : []),
    ...overlapNote(chosen().map((i) => ({ label: i.source, sheet: i.sheet }))),
    el('div', { class: 'sheet-meta recipe-estimate' }, [estimate]),
    el('div', { class: 'config-bar' }, [
      outWrap,
      button('Run & download', () => run(root)),
      passOn(() => {
        const { parts, record } = work();
        if (steps.split && !confirmSize(parts.length, 'sheets')) return null;
        return { name: (recipe?.name ?? 'Recipe result').replace(/\./g, '-'), run: record, sheets: parts.map((p) => ({ ...p.sheet, name: p.key })) };
      }),
      el('label', { class: 'field recipe-save' }, [el('span', { class: 'field-label' }, ['Recipe name']), name]),
      save,
    ]),
    ...(steps.split?.kind === 'group'
      ? [el('p', { class: 'sheet-meta' }, ['Custom grouping saves the values you gave a file name to, such as vendor names, in this browser.'])]
      : []),
  );
}

/** Run it, and note what someone reading the steps needs to know. */
function work(): { parts: ReturnType<typeof runRecipe>['parts']; record: ReturnType<typeof runRecipe>['run'] } {
  const { parts, run: record } = runRecipe(chosen(), steps);
  const moved = changes();
  if (moved.length) record.steps.unshift(`Columns differ from the saved recipe: ${moved.join('; ')}`);
  if (recipe) record.steps.unshift(`Used the settings of recipe "${recipe.name}"`);
  return { parts, record };
}

async function run(root: HTMLElement): Promise<void> {
  try {
    const { parts, record } = work();
    if (!parts.length || !parts.some((p) => p.sheet.rows.length)) return toast('No rows are left to write.', 'warning');
    if (steps.split && !confirmSize(parts.length, steps.output)) return;
    const base = (recipe?.name ?? 'result').replace(/[<>:"/\\|?*]/g, '_');
    const out = steps.split ? await buildSplit(parts, steps.output, base) : await buildSheet(parts[0].sheet, steps.output === 'csv' ? 'csv' : 'xlsx', base);
    toast(`Done → ${out.name}`, 'success', 3500);
    if (steps.output !== 'csv') noticeIfPlain(chosen().map((i) => ({ fileName: i.file, sheet: i.sheet })), chosen().length > 1 || steps.addSource);
    await handOver(part(root, 'checks'), record, out);
  } catch (e) {
    toast(`Could not run: ${msg(e)}`, 'error', 8000);
  }
}

function msg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
