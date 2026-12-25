// Manage a base table: clean it, rename columns, set types, or take it out.
// Shared by the notebook and the SQL tool, so the same file gets the same
// treatment in both.
import { el, button, checkboxList } from './controls';
import { createDataGrid } from './datagrid';
import { toast } from './toast';
import { typeOptions } from './source-setup';
import { buildBase, detectTypes, runSteps, type BaseTable, type PrepStep } from '../core/prepare';
import { profileColumn, describeColumn } from '../core/schema';
import type { ColType } from '../core/types';

type Kind = 'tidy' | 'blankRows' | 'remove' | 'keep' | 'replace' | 'fill' | 'capitals' | 'dedupe';
const KINDS: [Kind, string][] = [
  ['tidy', 'Take out extra spaces'],
  ['blankRows', 'Remove blank rows'],
  ['remove', 'Remove rows where'],
  ['keep', 'Keep only rows where'],
  ['replace', 'Replace a value'],
  ['fill', 'Fill blanks from the row above'],
  ['capitals', 'Change to capitals'],
  ['dedupe', 'Remove repeated rows'],
];
const kindOf = (s: PrepStep): Kind => (s.do === 'rows' ? (s.keep ? 'keep' : 'remove') : s.do);

function newStep(k: Kind): PrepStep {
  if (k === 'remove' || k === 'keep') return { do: 'rows', keep: k === 'keep', col: 0, test: 'contains', value: '' };
  if (k === 'replace') return { do: 'replace', col: 0, from: '', to: '' };
  if (k === 'dedupe') return { do: 'dedupe', cols: [] };
  if (k === 'fill' || k === 'capitals') return { do: k, col: 0 };
  return { do: k };
}

export interface ManagerActions {
  /** Final names for the columns, given what was typed. */
  columnNames: (asked: string[]) => string[];
  tableName: (asked: string) => string;
  keepNumbers?: boolean;
  /** Put the changed table in place. Throws if it cannot. */
  apply: (next: BaseTable) => Promise<void>;
  remove: () => void;
}

export function openTableManager(host: HTMLElement, table: BaseTable, act: ManagerActions): void {
  const headers = table.raw.headers;
  let steps: PrepStep[] = structuredClone(table.steps);
  const close = (): void => void (host.innerHTML = '');

  const nameInput = el('input', { class: 'field-input', value: table.name, 'aria-label': 'Table name' });
  const size = el('span', { class: 'file-meta', role: 'status' });
  const gridHost = el('div');
  const stepsHost = el('div', { class: 'prep-steps' });

  // A type the user chose stays put. The rest follow the values, so replacing
  // "N/A" with a blank turns the column into numbers by itself.
  const first = detectTypes(runSteps(table.raw, table.steps).sheet, act.keepNumbers);
  const rows = headers.map((h, i) => {
    const rename = el('input', { class: 'field-input col-name', value: h, 'aria-label': `Name for ${h}` });
    const type = el('select', { class: 'field-select col-type', 'aria-label': `Type of ${h}` });
    for (const t of typeOptions()) type.append(el('option', { value: t.value }, [t.label]));
    type.value = table.types[i];
    const now = el('span', { class: 'file-meta' });
    const row = { rename, type, now, chosen: table.types[i] !== first[i].type };
    type.addEventListener('change', () => {
      row.chosen = true;
      refresh();
    });
    return row;
  });

  const build = (): BaseTable =>
    buildBase(table.name, table.raw, {
      steps,
      from: table.from,
      keepNumbers: act.keepNumbers,
      types: rows.map((r): ColType => (r.chosen ? (r.type.value as ColType) : 'auto')),
    });

  const effects: HTMLElement[] = [];
  function refresh(): void {
    const t = build();
    size.textContent =
      t.raw.rows.length === t.sheet.rows.length
        ? `${t.sheet.rows.length.toLocaleString()} rows · ${headers.length} columns`
        : `${t.raw.rows.length.toLocaleString()} rows in the file · ${t.sheet.rows.length.toLocaleString()} after cleaning`;
    t.log.forEach((l, i) => {
      effects[i].textContent = l.text;
      effects[i].classList.toggle('is-idle', !l.removed && !l.changed);
    });
    rows.forEach((r, i) => {
      r.type.value = t.types[i];
      r.now.textContent = describeColumn(profileColumn(t.sheet, i));
    });
    // Five rows is enough to see that a date became a number or an ID lost its
    // leading zeros, and short enough to sit above the work.
    gridHost.replaceChildren(createDataGrid({ ...t.sheet, rows: t.sheet.rows.slice(0, 5) }, { formatNumbers: true }));
  }
  let timer = 0;
  const soon = (): void => {
    clearTimeout(timer);
    timer = window.setTimeout(refresh, 250);
  };

  function drawSteps(): void {
    effects.length = 0;
    stepsHost.replaceChildren(...steps.map((s, i) => stepRow(s, i)));
    refresh();
  }

  function stepRow(s: PrepStep, i: number): HTMLElement {
    const set = (next: PrepStep, redraw = false): void => {
      steps[i] = s = next;
      if (redraw) drawSteps();
      else soon();
    };
    const pick = (label: string, options: [string, string][], value: string, on: (v: string) => void): HTMLSelectElement => {
      const sel = el('select', { class: 'field-select', 'aria-label': label });
      for (const [v, t] of options) sel.append(el('option', { value: v }, [t]));
      sel.value = value;
      sel.addEventListener('change', () => on(sel.value));
      return sel;
    };
    const type = (label: string, value: string, on: (v: string) => void): HTMLInputElement => {
      const input = el('input', { class: 'field-input', value, placeholder: label, 'aria-label': label });
      input.addEventListener('input', () => on(input.value));
      return input;
    };

    const parts: HTMLElement[] = [pick('Cleaning step', KINDS, kindOf(s), (v) => set(newStep(v as Kind), true))];
    if ('col' in s) {
      parts.push(pick('Column', headers.map((h, c) => [String(c), h]), String(s.col), (v) => set({ ...s, col: Number(v) } as PrepStep)));
    }
    if (s.do === 'rows') {
      const cur = (): PrepStep & { do: 'rows' } => s as PrepStep & { do: 'rows' };
      parts.push(pick('Test', [['contains', 'contains'], ['is', 'is'], ['blank', 'is blank']], s.test, (v) => set({ ...cur(), test: v as 'is' }, true)));
      if (s.test !== 'blank') parts.push(type('Value', s.value, (v) => set({ ...cur(), value: v })));
    }
    if (s.do === 'replace') {
      const cur = (): PrepStep & { do: 'replace' } => s as PrepStep & { do: 'replace' };
      parts.push(type('Value in the file', s.from, (v) => set({ ...cur(), from: v })), type('New value (empty = blank)', s.to, (v) => set({ ...cur(), to: v })));
    }
    if (s.do === 'dedupe') {
      const list = checkboxList('Same in these columns (none ticked = all)', headers, (c) => s.do === 'dedupe' && s.cols.includes(c));
      list.wrap.addEventListener('change', () => set({ do: 'dedupe', cols: list.getChecked() }));
      parts.push(list.wrap);
    }
    const drop = button('Remove step', () => {
      steps.splice(i, 1);
      drawSteps();
    }, 'btn-ghost');
    const effect = el('p', { class: 'prep-effect', role: 'status' });
    effects.push(effect);
    return el('div', { class: 'prep-step' }, [el('span', { class: 'prep-num' }, [`${i + 1}.`]), el('div', { class: 'prep-parts' }, parts), drop, effect]);
  }

  const apply = button('Apply changes', async () => {
    const asked = rows.map((r, i) => r.rename.value.trim() || headers[i]);
    const names = act.columnNames(asked);
    // Renaming onto a name that is taken gets a suffix rather than overwriting
    // the other column, but silently ending up with "Party 2" is a surprise.
    const moved = asked.flatMap((a, i) => (a === names[i] ? [] : [`"${a}" → "${names[i]}"`]));
    if (moved.length) toast(`Renamed to keep every column distinct: ${moved.join(', ')}.`, 'warning', 7000);
    apply.disabled = true;
    try {
      const t = build();
      const next = buildBase(act.tableName(nameInput.value.trim() || table.name), { ...table.raw, headers: names }, {
        steps,
        types: t.types,
        from: table.from,
        keepNumbers: act.keepNumbers,
      });
      await act.apply(next);
      close();
    } catch (e) {
      apply.disabled = false;
      toast(`Could not update the table: ${e instanceof Error ? e.message : String(e)}`, 'error', 8000);
    }
  });

  close();
  host.append(
    el('div', { class: 'source-card table-manager' }, [
      el('div', { class: 'source-card-head' }, [el('span', { class: 'field-label' }, ['Table name']), nameInput, size]),
      el('div', { class: 'file-list-head' }, ['First 5 rows']),
      gridHost,
      el('div', { class: 'file-list-head' }, ['Cleaning steps']),
      el('p', { class: 'checks-note' }, ['Run in this order, on a copy. Your file and the rows read from it are not changed.']),
      stepsHost,
      button('Add a step', () => {
        steps.push(newStep('tidy'));
        drawSteps();
      }, 'btn-ghost prep-add'),
      el('div', { class: 'file-list-head' }, ['Columns']),
      el('div', { class: 'col-editor' }, [
        el('div', { class: 'col-row col-row-head' }, ['In the file', 'Name', 'Type', 'Now'].map((h) => el('span', {}, [h]))),
        ...rows.map((r, i) => el('div', { class: 'col-row' }, [el('span', { class: 'col-src' }, [table.from[i]]), r.rename, r.type, r.now])),
      ]),
      el('div', { class: 'config-bar' }, [apply, button('Cancel', close, 'btn-ghost'), button('Remove this table', act.remove, 'btn-ghost nb-del')]),
    ]),
  );
  drawSteps();
  host.scrollIntoView({ block: 'nearest' });
}

/** What was done to a table and what to look at, for the data panel. */
export function tableNotes(t: BaseTable, manage: () => void): HTMLElement[] {
  const removed = t.raw.rows.length - t.sheet.rows.length;
  return [
    ...(t.notes.length
      ? [el('div', { class: 'schema-notes', role: 'note' }, [...t.notes.map((n) => el('p', {}, [n])), button('Clean or change types', manage, 'btn-ghost schema-manage')])]
      : []),
    ...(t.log.length
      ? [el('div', { class: 'schema-done' }, [
          el('p', {}, [`Cleaned in ${t.log.length} step${t.log.length === 1 ? '' : 's'}${removed ? `: ${t.raw.rows.length.toLocaleString()} rows in the file, ${t.sheet.rows.length.toLocaleString()} used` : ''}.`]),
          el('ol', {}, t.log.map((l) => el('li', {}, [l.text]))),
        ])]
      : []),
    ...t.info.map((n) => el('p', { class: 'schema-info' }, [n])),
  ];
}
