// The cleaning choices, shared by Clean and Recipes. Writes straight into `opts`.
import { el, selectField } from './controls';
import type { CaseMode, CleanOptions } from '../core/transform';

// Sensible defaults: the safe, near-always-wanted fixes are on; case change and
// number coercion (which alter values) start off.
export const CLEAN_DEFAULTS: CleanOptions = {
  trim: true,
  collapseSpaces: true,
  caseMode: 'none',
  numbersFromText: false,
  removeBlankRows: true,
  removeBlankCols: false,
};

export function cleanControls(opts: CleanOptions): { caseField: HTMLElement; toggles: HTMLElement } {
  const toggle = (key: Exclude<keyof CleanOptions, 'caseMode'>, label: string, hint: string): HTMLElement => {
    const input = el('input', { type: 'checkbox' });
    input.checked = opts[key];
    input.addEventListener('change', () => (opts[key] = input.checked));
    return el('label', { class: 'clean-toggle' }, [
      input,
      el('span', { class: 'radio-label' }, [label]),
      el('span', { class: 'radio-hint' }, [hint]),
    ]);
  };

  const { wrap: caseField, select: caseSel } = selectField(
    'Text case',
    [
      { value: 'none', label: 'Leave as-is' },
      { value: 'lower', label: 'lowercase' },
      { value: 'upper', label: 'UPPERCASE' },
      { value: 'title', label: 'Title Case' },
    ],
    opts.caseMode,
  );
  caseSel.addEventListener('change', () => (opts.caseMode = caseSel.value as CaseMode));

  const toggles = el('div', { class: 'clean-toggles' }, [
    toggle('trim', 'Trim whitespace', 'remove leading/trailing spaces'),
    toggle('collapseSpaces', 'Collapse inner spaces', 'multiple spaces → one'),
    toggle('numbersFromText', 'Numbers from text', '"1,00,000", "(1,000)", "1000-", "₹500" → real numbers'),
    toggle('removeBlankRows', 'Remove blank rows', 'drop fully empty rows'),
    toggle('removeBlankCols', 'Remove blank columns', 'drop empty, unnamed columns'),
  ]);

  return { caseField, toggles };
}
