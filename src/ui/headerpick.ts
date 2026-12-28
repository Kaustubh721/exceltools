// "Which row holds the headings?" Shown on every tool that reads a sheet, with
// the app's own guess already chosen (see core/header.ts).
import { selectField } from './controls';
import { headerChoices, headerIndex, withHeader } from '../core/header';
import { rememberHeader } from '../core/workspace';
import type { SheetData } from '../core/types';

export function headerField(sheet: SheetData, onPick: (sheet: SheetData) => void, label = 'Header row'): HTMLElement {
  const choices = headerChoices(sheet);
  const { wrap, select } = selectField(label, choices, String(headerIndex(sheet)));
  select.classList.add('header-pick');
  select.setAttribute('aria-label', label);
  // The titles above it are easy to miss, so say what is happening to them.
  if (sheet.titleRows) wrap.title = `${sheet.titleRows} row(s) above the header are not counted as data.`;
  select.addEventListener('change', () => {
    const next = withHeader(sheet, Number(select.value));
    rememberHeader(sheet, next);
    onPick(next);
  });
  return wrap;
}
