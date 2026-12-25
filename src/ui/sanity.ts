// The sanity checks under a result, and the form to add one of your own.
import { el, button } from './controls';
import { figure } from '../core/prepare';
import { checkResult, isAmount, type Base, type Control, type Finding } from '../core/sanity';
import { numberFromText } from '../core/numtext';
import { toast } from './toast';
import type { CellValue } from '../core/types';

export interface SanityInput {
  result: { headers: string[]; rows: CellValue[][] };
  bases: Base[];
  controls: Control[];
  limit?: number;
  onChange: (controls: Control[]) => void;
}

const WORD: Record<Finding['state'], string> = { ok: 'Agrees', look: 'Look at this', info: 'Note' };

export function findingList(items: Finding[]): HTMLElement {
  return el('ul', { class: 'sanity-list' }, items.map((f) => el('li', { class: `is-${f.state}` }, [el('strong', {}, [WORD[f.state]]), ` ${f.text}`])));
}

/** "1 to look at · 2 agree" */
export function summarise(items: Finding[]): string {
  const n = (s: Finding['state']): number => items.filter((f) => f.state === s).length;
  const parts = [n('look') && `${n('look')} to look at`, n('ok') && `${n('ok')} agree${n('ok') === 1 ? 's' : ''}`, n('info') && `${n('info')} note${n('info') === 1 ? '' : 's'}`];
  return parts.filter(Boolean).join(' · ') || 'nothing to compare yet';
}

export function sanityBlock(input: SanityInput, open = false): HTMLElement {
  const box = el('details', { class: 'sanity' });
  box.open = open;
  let controls = input.controls;

  const draw = (): void => {
    const items = checkResult(input.result, input.bases, controls, input.limit);
    box.classList.toggle('needs-look', items.some((f) => f.state === 'look'));
    const change = (next: Control[]): void => {
      controls = next;
      input.onChange(next);
      draw();
    };

    const column = el('select', { class: 'field-select', 'aria-label': 'Column in the result' });
    input.result.headers.forEach((h, c) => {
      if (input.result.rows.some((r) => typeof r[c] === 'number')) column.append(el('option', { value: h }, [h]));
    });
    const amount = [...column.options].findIndex((o) => isAmount(o.value));
    if (amount > 0) column.selectedIndex = amount;
    const target = el('select', { class: 'field-select', 'aria-label': 'Should equal' });
    target.append(el('option', { value: 'figure' }, ['a figure I know']));
    const choices = input.bases.flatMap((b) => b.sheet.headers.flatMap((h, i) => (b.sheet.types?.[i] === 'number' ? [{ table: b.name, column: h }] : [])));
    choices.forEach((c, i) => target.append(el('option', { value: String(i) }, [`${c.table}: ${c.column}`])));
    const known = el('input', { class: 'field-input', placeholder: 'Figure, e.g. from the trial balance', 'aria-label': 'Figure', inputmode: 'decimal' });
    target.addEventListener('change', () => (known.hidden = target.value !== 'figure'));
    const add = button('Add check', () => {
      if (target.value !== 'figure') return change([...controls, { column: column.value, against: choices[Number(target.value)] }]);
      const n = numberFromText(known.value);
      if (!n) return toast('Type a figure, such as 12,34,567.', 'warning');
      change([...controls, { column: column.value, against: { figure: n.value } }]);
    }, 'btn-ghost');

    box.replaceChildren(
      el('summary', {}, [el('span', { class: 'sanity-title' }, ['Sanity checks']), ` ${summarise(items)}`]),
      ...(items.length ? [findingList(items)] : []),
      ...(controls.length
        ? [el('div', { class: 'sanity-own' }, controls.map((k, i) => {
            const to = 'figure' in k.against ? figure(k.against.figure) : `${k.against.table} ${k.against.column}`;
            const b = button('Remove', () => change(controls.filter((_, j) => j !== i)), 'btn-ghost');
            b.setAttribute('aria-label', `Remove the check of ${k.column}`);
            return el('span', { class: 'sanity-chip' }, [`${k.column} = ${to}`, b]);
          }))]
        : []),
      ...(column.options.length ? [el('div', { class: 'sanity-add' }, [el('span', {}, ['Total of']), column, el('span', {}, ['should equal']), target, known, add])] : []),
    );
  };
  draw();
  return box;
}
