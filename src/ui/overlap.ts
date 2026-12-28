// A result stacked with the file it was made from counts the same rows twice.
import { el } from './controls';
import { sharedStarts } from '../core/trail';
import type { SheetData } from '../core/types';

export function overlapNote(sheets: { label: string; sheet: SheetData }[]): HTMLElement[] {
  const pairs = sharedStarts(sheets);
  if (!pairs.length) return [];
  const more = pairs.length - 3;
  return [
    el('div', { class: 'stage-expects', role: 'status' }, [
      el('strong', {}, ['Some rows may be counted twice']),
      ...pairs.slice(0, 3).map((p) => el('div', {}, [`"${p.a}" and "${p.b}" both rest on ${p.file}.`])),
      ...(more > 0 ? [el('div', {}, [`And ${more} more pair${more === 1 ? '' : 's'}.`])] : []),
      el('div', {}, ['A row that is in both is added twice. Keep one of them, unless you know they hold different rows.']),
    ]),
  ];
}
