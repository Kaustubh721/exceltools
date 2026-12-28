// The tables in the data panel, one short entry each: name, size, and whether
// anything needs a look. The detail is in the table view. The column names are
// one arrow away, because code and SQL have to spell them exactly.
import { el, button } from './controls';
import type { BaseTable } from '../core/prepare';

export interface ListedTable {
  /** What the table is called in the engine. */
  name: string;
  /** What to call it in code, if that differs. */
  label?: string;
  rows: number;
  columns: { name: string; type: string }[];
  /** Missing for a table that only the engine knows. */
  base?: BaseTable;
}

export interface TableListOptions {
  /** Names whose columns are showing. Kept by the caller between redraws. */
  open: Set<string>;
  onOpen: (name: string) => void;
  onColumn: (column: string) => void;
}

const plural = (n: number, one: string): string => `${n.toLocaleString()} ${one}${n === 1 ? '' : 's'}`;

/** A long name wraps after an underscore, not in the middle of a word. */
const breakable = (name: string): (Node | string)[] => name.split(/(?<=_)/).flatMap((part, i) => (i ? [el('wbr'), part] : [part]));

export function tableList(tables: ListedTable[], o: TableListOptions): HTMLElement[] {
  const blocks = tables.map((t) => {
    const removed = t.base ? t.base.raw.rows.length - t.base.sheet.rows.length : 0;
    const looks = t.base?.notes.length ?? 0;
    const text = [
      el('span', { class: 'schema-name' }, breakable(t.label ?? t.name)),
      el('span', { class: 'schema-meta' }, [`${plural(t.rows, 'row')} · ${plural(t.columns.length, 'column')}`]),
      ...(t.base?.steps.length ? [el('span', { class: 'schema-done' }, [`Cleaned${removed ? `, ${plural(removed, 'row')} removed` : ''}`])] : []),
      ...(looks ? [el('span', { class: 'schema-look' }, [`${looks} to check`])] : []),
    ];
    let head: HTMLElement;
    if (t.base) {
      head = el('button', { class: 'schema-open', type: 'button', title: `Open ${t.name}: columns, totals, cleaning and rows` }, text);
      head.addEventListener('click', (e) => {
        e.preventDefault(); // the arrow shows the columns; the name opens the table
        o.onOpen(t.name);
      });
    } else head = el('span', { class: 'schema-open' }, text);

    const columns = t.columns.map((c) => {
      const b = el('button', { class: 'schema-col', type: 'button', 'data-name': c.name.toLowerCase(), title: `Type ${c.name} where you are writing` }, [
        el('span', { class: 'schema-col-name' }, [c.name]),
        el('span', { class: 'schema-col-type' }, [c.type]),
      ]);
      // Keep the writing position: the name goes in where the cursor is.
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => o.onColumn(c.name));
      return b;
    });
    const block = el('details', { class: 'schema-block', 'data-table': t.name }, [
      el('summary', { title: 'Show column names', 'aria-label': `Columns of ${t.name}` }, [head]),
      el('div', { class: 'schema-cols-list' }, columns),
    ]) as HTMLDetailsElement;
    block.open = o.open.has(t.name);
    block.addEventListener('toggle', () => {
      if (filtering) return;
      if (block.open) o.open.add(t.name);
      else o.open.delete(t.name);
    });
    return block;
  });

  let filtering = false;
  const total = tables.reduce((n, t) => n + t.columns.length, 0);
  const find = el('input', { class: 'field-input rail-filter', type: 'search', placeholder: 'Find a column', 'aria-label': 'Find a column' });
  find.addEventListener('input', () => {
    const term = find.value.trim().toLowerCase();
    filtering = term !== '';
    for (const block of blocks) {
      let hits = 0;
      for (const col of block.querySelectorAll<HTMLElement>('.schema-col')) {
        col.hidden = filtering && !col.dataset.name!.includes(term);
        if (!col.hidden) hits++;
      }
      block.hidden = filtering && !hits;
      block.open = filtering || o.open.has(block.dataset.table!);
    }
  });
  return [...(total > 12 ? [find] : []), el('div', { class: 'schema-detail table-list' }, blocks)];
}

/** Copy buttons for an AI assistant, kept below the tables they describe. */
export function copyButtons(buttons: { label: string; title: string; run: () => void }[]): HTMLElement {
  return el('div', { class: 'schema-copy' }, buttons.map((b) => {
    const node = button(b.label, b.run, 'btn-ghost');
    node.title = b.title;
    return node;
  }));
}
