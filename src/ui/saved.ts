// The list of work saved in this browser, with Use and delete on each.
import { el, button } from './controls';
import type { Kept } from '../core/keep';

export interface SavedList<T> {
  title: string;
  /** One of them, in a sentence: "recipe". */
  what: string;
  items: T[];
  active?: string;
  describe: (item: T) => string;
  /** Given null when the one in use is to be stopped. */
  onUse: (item: T | null) => void;
  onDelete: (item: T) => void;
}

export function savedList<T extends Kept>(o: SavedList<T>): HTMLElement[] {
  if (!o.items.length) return [];
  return [
    el('div', { class: 'file-list-head' }, [o.title]),
    el('div', { class: 'file-list' }, o.items.map((item) => {
      const active = item.name === o.active;
      const use = button(active ? 'In use' : 'Use', () => o.onUse(active ? null : item), active ? 'btn' : 'btn-ghost');
      use.title = active ? `Stop using this ${o.what}` : `Use this ${o.what}`;
      const drop = button('✕', () => {
        if (confirm(`Delete the ${o.what} "${item.name}"?`)) o.onDelete(item);
      }, 'btn-x');
      drop.setAttribute('aria-label', `Delete ${o.what} ${item.name}`);
      return el('div', { class: 'file-row recipe-row' }, [
        el('span', { class: 'file-name' }, [item.name]),
        el('span', { class: 'file-meta' }, [`${o.describe(item)} · saved ${savedOn(item)}`]),
        use,
        drop,
      ]);
    })),
  ];
}

export const savedOn = (item: Kept): string => new Date(item.savedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
