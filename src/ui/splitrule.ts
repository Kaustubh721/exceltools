// The controls that say how a sheet is split. Shared by Split and Recipes, so a
// saved recipe can be opened, seen and changed with the same controls.
import { el, selectField, radioGroup } from './controls';
import { columnLabels, distinctValues, resolveColumns, type KeyRule, type SplitRule } from '../core/transform';
import type { SheetData } from '../core/types';

/** "By sheet" splits a workbook, not a sheet, so it is a choice only Split has. */
export type SplitChoice = SplitRule | { kind: 'sheet' };

// A column with thousands of distinct values makes an unusable assignment list.
// Show the commonest and let the rest fall through to the unassigned rule.
const GROUP_LIST_CAP = 300;

export interface SplitControlOptions {
  sheet: SheetData;
  /** How many tabs the file has; leave out to not offer "By sheet". */
  tabs?: number;
  start?: SplitChoice | { kind: SplitChoice['kind'] };
  /** After any change. Not called while the controls are being built. */
  onChange: () => void;
}

export function splitControls(o: SplitControlOptions): { nodes: HTMLElement[]; get: () => SplitChoice } {
  const host = el('div', { class: 'mode-host' });
  let get: () => SplitChoice;
  let kind = o.start?.kind ?? 'column';

  const render = () => {
    host.innerHTML = '';
    // A saved rule applies to its own mode only; the others start fresh.
    const start = o.start && o.start.kind === kind && Object.keys(o.start).length > 1 ? (o.start as SplitChoice) : null;
    if (kind === 'column') {
      const { wrap, select } = columnField(o.sheet, start?.kind === 'column' ? start.column : undefined);
      select.addEventListener('change', o.onChange);
      host.append(wrap);
      get = () => ({ kind: 'column', column: select.value });
    } else if (kind === 'rows') {
      const input = el('input', { type: 'number', class: 'field-input', value: String(start?.kind === 'rows' ? start.size : 1000), min: '1' });
      input.addEventListener('input', o.onChange);
      host.append(field('Rows per file', input));
      get = () => ({ kind: 'rows', size: Math.max(1, Math.floor(Number(input.value)) || 1000) });
    } else if (kind === 'sheet') {
      host.append(
        el('div', { class: 'sheet-meta' }, [
          `Every sheet in this workbook becomes its own file — ${o.tabs} tab${o.tabs === 1 ? '' : 's'}, named after the tab.`,
        ]),
      );
      get = () => ({ kind: 'sheet' });
    } else if (kind === 'derived') get = derivedControls(o.sheet, start?.kind === 'derived' ? start : null, host, o.onChange);
    else get = groupControls(o.sheet, start?.kind === 'group' ? start : null, host, o.onChange);
  };

  const modes = radioGroup(
    'split-mode',
    [
      { value: 'column', label: 'By column value', hint: 'one file per distinct value' },
      { value: 'rows', label: 'By row count', hint: 'fixed-size chunks' },
      ...(o.tabs === undefined ? [] : [{ value: 'sheet', label: 'By sheet', hint: 'one file per tab' }]),
      { value: 'derived', label: 'By part of a value', hint: 'cut, prefix or pattern' },
      { value: 'group', label: 'Custom grouping', hint: 'assign values to files' },
    ],
    kind,
    (v) => {
      kind = v as SplitChoice['kind'];
      render();
      o.onChange();
    },
  );
  render();
  return { nodes: [modes, host], get: () => get() };
}

const known = (sheet: SheetData, column: string): boolean => columnLabels(sheet.headers).includes(column);

/** A column picker. A saved column this file lacks stays selected and is marked,
 *  because quietly moving to another column would split on the wrong thing. */
function columnField(sheet: SheetData, column?: string): { wrap: HTMLElement; select: HTMLSelectElement } {
  const options = columnLabels(sheet.headers).map((h) => ({ value: h, label: h }));
  if (column !== undefined && !known(sheet, column)) options.unshift({ value: column, label: `${column} (not in these files)` });
  return selectField('Column', options, column);
}

/** A labelled input, matching the shape selectField() produces for selects. */
function field(label: string, input: HTMLElement): HTMLElement {
  return el('label', { class: 'field' }, [el('span', { class: 'field-label' }, [label]), input]);
}

/** "By part of a value": pick a column, then how to cut a key out of it. */
function derivedControls(sheet: SheetData, start: Extract<SplitRule, { kind: 'derived' }> | null, modeHost: HTMLElement, onChange: () => void): () => SplitRule {
  const { wrap: colWrap, select: colSel } = columnField(sheet, start?.column);
  const { wrap: ruleWrap, select: ruleSel } = selectField(
    'Key from',
    [
      { value: 'separator', label: 'Piece after a character' },
      { value: 'prefix', label: 'First N characters' },
      { value: 'pattern', label: 'Pattern (regex)' },
    ],
    start?.key.kind ?? 'separator',
  );
  const key = start?.key;
  const argHost = el('div', { class: 'mode-host' });

  const sepInput = el('input', { class: 'field-input', value: key?.kind === 'separator' ? key.sep : '-', maxlength: '8' });
  const pieceInput = el('input', { type: 'number', class: 'field-input', value: String(key?.kind === 'separator' ? key.piece : 1), min: '1' });
  const lenInput = el('input', { type: 'number', class: 'field-input', value: String(key?.kind === 'prefix' ? key.length : 3), min: '1' });
  const patInput = el('input', { class: 'field-input', value: key?.kind === 'pattern' ? key.source : '^(\\w+)' });
  for (const i of [sepInput, pieceInput, lenInput, patInput]) i.addEventListener('input', onChange);

  const rule = (): KeyRule => {
    switch (ruleSel.value) {
      case 'prefix':
        return { kind: 'prefix', length: Math.max(1, Number(lenInput.value) || 1) };
      case 'pattern':
        return { kind: 'pattern', source: patInput.value };
      default:
        return { kind: 'separator', sep: sepInput.value, piece: Math.max(1, Number(pieceInput.value) || 1) };
    }
  };

  const renderArgs = () => {
    argHost.innerHTML = '';
    if (ruleSel.value === 'prefix') argHost.append(field('How many characters', lenInput));
    else if (ruleSel.value === 'pattern') argHost.append(field('Pattern', patInput));
    else argHost.append(field('Split on', sepInput), field('Keep piece', pieceInput));
  };
  ruleSel.addEventListener('change', () => {
    renderArgs();
    onChange();
  });
  colSel.addEventListener('change', onChange);

  modeHost.append(colWrap, ruleWrap, argHost);
  renderArgs();
  return () => ({ kind: 'derived', column: colSel.value, key: rule() });
}

/** "Custom grouping": name the file each distinct value should land in. */
function groupControls(sheet: SheetData, start: Extract<SplitRule, { kind: 'group' }> | null, modeHost: HTMLElement, onChange: () => void): () => SplitRule {
  // Names already given stay put, including for values this month's file lacks.
  const names = new Map(start?.assign);
  const { wrap: colWrap, select: colSel } = columnField(sheet, start?.column);
  const { wrap: restWrap, select: restSel } = selectField(
    'Unassigned values',
    [
      { value: 'own', label: 'Each gets its own file' },
      { value: 'other', label: 'Collect into (other)' },
    ],
    start?.rest ?? 'own',
  );
  const listHost = el('div', { class: 'keys-host' });

  const rebuild = () => {
    listHost.innerHTML = '';
    const values = known(sheet, colSel.value) ? distinctValues(sheet, resolveColumns(sheet, [colSel.value])[0]) : [];
    const shown = values.slice(0, GROUP_LIST_CAP);
    const list = el('div', { class: 'checkbox-list' });
    for (const { value, count } of shown) {
      const input = el('input', { class: 'field-input', placeholder: 'own file', value: names.get(value) ?? '' });
      input.addEventListener('input', () => {
        if (input.value.trim()) names.set(value, input.value.trim());
        else names.delete(value);
        onChange();
      });
      list.append(
        el('div', { class: 'group-row' }, [
          el('span', { class: 'group-value', title: value }, [value]),
          el('span', { class: 'group-count' }, [`${count}`]),
          input,
        ]),
      );
    }
    listHost.append(el('span', { class: 'field-label' }, ['Send value to file']), list);
    if (values.length > shown.length) {
      listHost.append(
        el('div', { class: 'sheet-meta' }, [
          `Showing the ${shown.length} commonest of ${values.length} values — the rest follow the rule on the left.`,
        ]),
      );
    }
  };

  colSel.addEventListener('change', () => {
    names.clear();
    rebuild();
    onChange();
  });
  restSel.addEventListener('change', onChange);
  modeHost.append(colWrap, restWrap, listHost);
  rebuild();

  return () => ({ kind: 'group', column: colSel.value, assign: [...names], rest: restSel.value as 'own' | 'other' });
}
