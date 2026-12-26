// The table view: one table over the whole work area, with a line of summary
// figures for each column, the health check, the cleaning steps, and the rows. Names and types are
// changed in the same line that shows their effect. Shared by the notebook and
// the SQL tool, so the same file gets the same treatment in both.
import { el, button, checkboxList } from './controls';
import { createDataGrid } from './datagrid';
import { toast } from './toast';
import { typeOptions } from './source-setup';
import { healthPanel } from './healthpanel';
import { buildBase, type BaseTable, type PrepStep } from '../core/prepare';
import { columnStats, gatherDates, typeClash } from '../core/colstats';
import type { CellValue, ColType, ColumnKind, SheetData } from '../core/types';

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
  /** The other tables here, to compare columns with. */
  others: { name: string; sheet: SheetData }[];
  /** Where Back goes: "notebook". */
  from: string;
  /** Put the changed table in place. Throws if it cannot. */
  apply: (next: BaseTable) => Promise<void>;
  remove: () => void;
}

// ---- Showing figures ----------------------------------------------------------

const whole = (n: number): string => n.toLocaleString();
const amount = (n: number, paise: boolean): string => n.toLocaleString(undefined, paise ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : { maximumFractionDigits: 2 });

function show(v: CellValue, kind: ColumnKind): string {
  if (v === null) return '–';
  if (typeof v === 'number') return v.toLocaleString(undefined, { maximumFractionDigits: 6 });
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  const m = kind === 'date' ? /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}:\d{2}))?/.exec(v) : null;
  if (!m) return v;
  const day = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  return m[4] && m[4] !== '00:00' ? `${day} ${m[4]}` : day;
}

const HEADS: [string, string, string][] = [
  ['Column', '', ''],
  ['Type', '', ''],
  ['Filled', 'is-num', 'Cells with a value'],
  ['Blank', 'is-num', 'Cells with no value'],
  ['Unique', 'is-num', 'Different values. "all" means no value repeats'],
  ['Minimum', 'is-num', 'Lowest figure, earliest date, or first number in a series'],
  ['Maximum', 'is-num', 'Highest figure, latest date, or last number in a series'],
  ['Total', 'is-num', 'Sum, for amounts and quantities'],
  ['Most common', '', 'The value seen most often, and how many times'],
];

// ---- Open and close -------------------------------------------------------------

let current: { host: HTMLElement; table: string; changed: () => boolean; scroll: number } | null = null;

/** Highlight the open table in the panel. */
export function markOpenTable(): void {
  for (const b of document.querySelectorAll<HTMLElement>('.table-list .schema-block')) b.classList.toggle('is-active', b.dataset.table === current?.table);
}

export function closeTableView(): void {
  if (!current) return;
  const { host, scroll } = current;
  current = null;
  host.innerHTML = '';
  host.classList.remove('is-view');
  host.parentElement?.classList.remove('is-viewing');
  const scroller = host.closest('.app-work') ?? document.scrollingElement;
  if (scroller) scroller.scrollTop = scroll;
  markOpenTable();
}

/** Leave the table view, asking first if that would lose changes. True if left. */
export function leaveTableView(): boolean {
  if (current?.host.isConnected && current.changed() && !confirm(`Leave ${current.table} without applying your changes?`)) return false;
  closeTableView();
  return true;
}

/** Show a column of the open table. False if no table is open. */
export function showColumn(name: string): boolean {
  if (!current?.host.isConnected) return false;
  const row = [...current.host.querySelectorAll<HTMLElement>('[data-column]')].find((r) => r.dataset.column === name);
  row?.scrollIntoView({ block: 'center' });
  row?.querySelector('input')?.focus({ preventScroll: true });
  return true;
}

export function openTableManager(host: HTMLElement, table: BaseTable, act: ManagerActions): void {
  if (!leaveTableView()) return;
  const headers = table.raw.headers;
  let steps: PrepStep[] = structuredClone(table.steps);

  const nameInput = el('input', { class: 'field-input tv-name', value: table.name, 'aria-label': 'Table name' });
  const size = el('span', { class: 'tv-size', role: 'status' });
  const gridHost = el('div');
  const general = el('div', { class: 'tv-notes' });
  const stepsHost = el('div', { class: 'prep-steps' });

  // A type the user chose stays put. The rest follow the values, so replacing
  // "N/A" with a blank turns the column into numbers by itself.
  const wide = Math.min(36, Math.max(16, ...headers.map((h) => h.length)));
  const rows = headers.map((h, i) => {
    const rename = el('input', { class: 'field-input col-name', value: h, 'aria-label': `Name for ${h}` });
    rename.style.width = `${Math.round(wide * 0.85) + 3}ch`;
    const type = el('select', { class: 'field-select col-type', 'aria-label': `Type of ${h}` });
    for (const t of typeOptions()) type.append(el('option', { value: t.value }, [t.label]));
    type.value = table.types[i];
    const cells = HEADS.slice(2).map(([, cls]) => el('td', { class: cls }));
    const note = el('div', { class: 'tv-note', role: 'note' });
    const line = el('tr', { class: 'col-stat', 'data-column': h }, [
      el('td', {}, [rename, ...(table.from[i] === h ? [] : [el('div', { class: 'tv-was' }, [`${table.from[i]} in the file`])]), note]),
      el('td', {}, [type]),
      ...cells,
    ]);
    const row = { rename, type, cells, note, line, chosen: table.types[i] !== table.found[i] };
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

  // Said when the table was set up, such as a column that has gone. Building it
  // again does not find these out again. Its own notes open with a column name.
  const aboutColumn = (n: string): boolean => n.startsWith('"');
  const extra = table.notes.filter((n) => !aboutColumn(n));
  const known = table.info.filter((n) => !aboutColumn(n));
  let ready: BaseTable | null = { ...table, notes: table.notes.filter(aboutColumn), info: table.info.filter(aboutColumn) };

  const state = (): string => JSON.stringify([nameInput.value.trim(), steps, rows.map((r) => [r.rename.value.trim(), r.type.value])]);
  const start = state();
  const changed = (): boolean => state() !== start;

  const health = healthPanel(
    () => nameInput.value.trim() || table.name,
    (more) => {
      steps.push(...structuredClone(more));
      drawSteps();
      stepsHost.scrollIntoView({ block: 'center' });
      toast('Cleaning step added. Press Apply changes to keep it.', 'info', 5000);
    },
  );

  const effects: HTMLElement[] = [];
  function refresh(): void {
    const t = ready ?? build();
    ready = null;
    size.textContent =
      t.raw.rows.length === t.sheet.rows.length
        ? `${t.sheet.rows.length.toLocaleString()} rows · ${headers.length} columns`
        : `${t.raw.rows.length.toLocaleString()} rows in the file · ${t.sheet.rows.length.toLocaleString()} after cleaning`;
    t.log.forEach((l, i) => {
      effects[i].textContent = l.text;
      effects[i].classList.toggle('is-idle', !l.removed && !l.changed);
    });
    const said = new Set<string>();
    rows.forEach((r, i) => {
      r.type.value = t.types[i];
      const c = columnStats(t.sheet, i);
      const paise = c.total !== null && !Number.isInteger(c.total);
      const [filled, blank, unique, min, max, total, top] = r.cells;
      filled.textContent = whole(c.filled);
      blank.textContent = c.blank ? whole(c.blank) : '–';
      blank.classList.toggle('is-look', c.blank > 0);
      unique.replaceChildren(whole(c.unique), ...(c.unique === c.filled && c.filled > 1 ? [el('span', { class: 'tv-all' }, [' all'])] : []));
      min.textContent = show(c.min, c.kind);
      max.textContent = show(c.max, c.kind);
      total.textContent = c.total === null ? '–' : amount(c.total, paise);
      top.replaceChildren(...(c.top ? [el('span', { class: 'tv-top', title: show(c.top.value, c.kind) }, [show(c.top.value, c.kind)]), el('span', { class: 'tv-all' }, [` × ${whole(c.top.count)}`])] : ['–']));
      for (const cell of r.cells) cell.classList.toggle('is-none', cell.textContent === '–');

      // What needs a look sits with the column it is about.
      const mine = t.notes.filter((n) => n.startsWith(`"${headers[i]}"`));
      mine.forEach((n) => said.add(n));
      const clash = typeClash(headers[i], c.kind, act.others);
      r.note.replaceChildren(...[...mine, ...(clash ? [clash] : [])].map((n) => el('p', {}, [n])));
      r.line.classList.toggle('has-note', mine.length > 0 || clash !== null);
    });
    // The column may be far down the list, so name it here too.
    const look = headers.filter((_, i) => rows[i].line.classList.contains('has-note'));
    const links = look.flatMap((h, i) => {
      const b = el('button', { type: 'button' }, [h]);
      b.addEventListener('click', () => void showColumn(h));
      return i ? [', ', b] : [b];
    });
    general.replaceChildren(
      ...(look.length ? [el('p', { class: 'tv-look' }, ['To check: ', ...links])] : []),
      ...[...extra, ...t.notes.filter((n) => !said.has(n))].map((n) => el('p', { class: 'schema-notes' }, [n])),
      ...gatherDates([...t.info, ...known]).map((n) => el('p', { class: 'schema-info' }, [n])),
    );
    gridHost.replaceChildren(createDataGrid(t.sheet, { formatNumbers: true, sortable: true }));
    health.run(t.sheet, { from: table.from });
    apply.disabled = !changed();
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

  const apply: HTMLButtonElement = button('Apply changes', async () => {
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
      closeTableView();
    } catch (e) {
      apply.disabled = false;
      toast(`Could not update the table: ${e instanceof Error ? e.message : String(e)}`, 'error', 8000);
    }
  });

  const back = button(`Back to ${act.from}`, () => void leaveTableView(), 'btn-ghost');
  const work = host.closest('.app-work') ?? document.scrollingElement;
  current = { host, table: table.name, changed, scroll: work?.scrollTop ?? 0 };
  host.classList.add('is-view');
  host.parentElement?.classList.add('is-viewing');
  host.replaceChildren(
    el('section', { class: 'table-manager', 'aria-label': `Table ${table.name}` }, [
      el('div', { class: 'tv-head' }, [back, nameInput, size, button('Remove table', act.remove, 'btn-ghost nb-del'), apply]),
      general,
      el('div', { class: 'tv-scroll' }, [
        el('table', { class: 'col-stats' }, [
          el('thead', {}, [el('tr', {}, HEADS.map(([h, cls, tip]) => el('th', { scope: 'col', class: cls, ...(tip && { title: tip }) }, [h])))]),
          el('tbody', {}, rows.map((r) => r.line)),
        ]),
      ]),
      health.el,
      el('div', { class: 'tv-section' }, [
        el('h3', {}, ['Cleaning steps']),
        el('span', {}, ['Run in this order, on a copy. Your file is not changed.']),
        button('Add a step', () => {
          steps.push(newStep('tidy'));
          drawSteps();
        }, 'btn-ghost prep-add'),
      ]),
      stepsHost,
      el('div', { class: 'tv-section' }, [el('h3', {}, ['Rows']), el('span', {}, ['After cleaning. Click a heading to sort.'])]),
      gridHost,
    ]),
  );
  for (const input of [nameInput, ...rows.map((r) => r.rename)]) input.addEventListener('input', () => (apply.disabled = !changed()));
  drawSteps();
  if (work) work.scrollTop = 0;
  markOpenTable();
}
