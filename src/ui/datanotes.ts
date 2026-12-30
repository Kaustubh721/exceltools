// What to know about the rows before working on them: cells that hold an error, and rows
// that are totals rather than data. Shown before the result, not only in the checks.
import { el } from './controls';
import { errorFinding } from '../core/errors';
import { extraRows } from '../core/health';
import { extraText, hasExtra } from '../core/leftout';
import type { SheetData } from '../core/types';

const SHOWN = 3;

export function errorNote(sheets: SheetData[]): HTMLElement[] {
  const found = errorFinding(sheets);
  return found ? [el('div', { class: 'stage-expects', role: 'status' }, [el('strong', {}, ['Some cells hold an error']), el('div', {}, [found.text])])] : [];
}

export interface TotalsChoice {
  leave: boolean;
  onChange: (leave: boolean) => void;
}

/** Both notes. Without a choice, only the errors: the tool has no use for the other. */
export function dataNotes(items: { label: string; sheet: SheetData }[], totals?: TotalsChoice): HTMLElement[] {
  const sheets = items.map((i) => i.sheet);
  const notes = errorNote(sheets);
  if (!totals || !hasExtra(sheets)) return notes;

  const hits = items.flatMap(({ label, sheet }) =>
    extraRows(sheet).hits.map((h) => `${items.length > 1 ? `${label}, row` : 'Row'} ${sheet.fileRows?.[h.row] ?? h.row + 1}: ${h.why}`),
  );
  const box = el('input', { type: 'checkbox' });
  box.checked = totals.leave;
  box.addEventListener('change', () => totals.onChange(box.checked));
  notes.push(
    el('div', { class: 'stage-expects totals-note', role: 'status' }, [
      el('strong', {}, [extraText(sheets)]),
      ...hits.slice(0, SHOWN).map((h) => el('div', {}, [h])),
      ...(hits.length > SHOWN ? [el('details', {}, [el('summary', {}, [`Show ${(hits.length - SHOWN).toLocaleString()} more`]), ...hits.slice(SHOWN, 200).map((h) => el('div', {}, [h])), ...(hits.length > 200 ? [el('div', {}, [`And ${(hits.length - 200).toLocaleString()} more.`])] : [])])] : []),
      el('label', { class: 'checkbox' }, [box, el('span', {}, ['Leave these rows out'])]),
    ]),
  );
  return notes;
}
