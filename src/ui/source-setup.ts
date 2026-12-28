// Setup card for one detected Excel Table: rename the table, include/rename/type
// each column, or skip type detection (import as text). Emits a live SourceSpec.
import { claim, type Naming } from '../core/tablename';
import { el } from './controls';
import { buildDefaultSpec } from '../core/source';
import type { TableDef, SourceSpec, ColType } from '../core/types';

// No "Auto" here on purpose: detection has already run in buildDefaultSpec, so
// the dropdown opens on the answer. Showing "Auto" made the user register the
// table and then go looking for what it had decided.
const TYPES: { value: ColType; label: string }[] = [
  { value: 'text', label: 'Text' },
  { value: 'number', label: 'Number' },
  { value: 'date', label: 'Date' },
  { value: 'dmy', label: 'Date, day first' },
  { value: 'mdy', label: 'Date, month first' },
  { value: 'boolean', label: 'Boolean' },
];

export const typeOptions = (): { value: ColType; label: string }[] => TYPES;

export interface SourceSetup {
  el: HTMLElement;
  def: TableDef;
  getSpec: () => SourceSpec;
  /** False when the user has unticked this whole table. Excel Tables used to
   *  register unconditionally, so a workbook with six of them gave you six
   *  whether you wanted them or not. */
  isIncluded: () => boolean;
  nameInput: HTMLInputElement;
}

/** Build an editable setup card for a table. Reads live values via getSpec(). */
export function tableSetupCard(def: TableDef, name = def.name): SourceSetup {
  const spec = buildDefaultSpec(def);

  const nameInput = el('input', { class: 'field-input', value: name, 'aria-label': `Table name for ${def.name}` }) as HTMLInputElement;

  const skip = el('input', { type: 'checkbox', class: 'stage-skip' }) as HTMLInputElement;
  const skipLabel = el('label', { class: 'checkbox' }, [skip, el('span', {}, ['Skip type detection — import as text'])]);

  const colRows = spec.columns.map((c) => {
    const include = el('input', { type: 'checkbox' }) as HTMLInputElement;
    include.checked = c.include;
    const rename = el('input', { class: 'field-input col-name', value: c.name }) as HTMLInputElement;
    const typeSel = el('select', { class: 'field-select col-type' }) as HTMLSelectElement;
    for (const t of TYPES) {
      const o = el('option', { value: t.value }, [t.label]);
      if (t.value === c.type) (o as HTMLOptionElement).selected = true;
      typeSel.append(o);
    }
    const row = el('div', { class: 'col-row' }, [
      el('label', { class: 'checkbox' }, [include, el('span', { class: 'col-src' }, [c.source])]),
      rename,
      typeSel,
    ]);
    return { source: c.source, include, rename, typeSel, row };
  });

  const applySkip = () => {
    colRows.forEach((r) => (r.typeSel.disabled = skip.checked));
  };
  skip.addEventListener('change', applySkip);

  const includeTable = el('input', { type: 'checkbox', class: 'stage-include' }) as HTMLInputElement;
  includeTable.checked = true;
  const card = el('div', { class: 'source-card' }, [
    el('div', { class: 'source-card-head' }, [
      el('label', { class: 'checkbox', title: 'Untick to leave this table out' }, [
        includeTable,
        el('span', { class: 'field-label' }, ['Include']),
      ]),
      el('span', { class: 'field-label' }, ['Table name']),
      nameInput,
      skipLabel,
    ]),
    el('div', { class: 'col-editor' }, [
      el('div', { class: 'col-row col-row-head' }, [
        el('span', {}, ['Include']),
        el('span', {}, ['Column name']),
        el('span', {}, ['Type']),
      ]),
      ...colRows.map((r) => r.row),
    ]),
  ]);

  const getSpec = (): SourceSpec => ({
    name: nameInput.value.trim() || name,
    skipTypeDetection: skip.checked,
    columns: colRows.map((r) => ({
      source: r.source,
      name: r.rename.value.trim() || r.source,
      include: r.include.checked,
      type: r.typeSel.value as ColType,
    })),
  });

  // Dim the card when it is excluded, so a glance down the list shows what is
  // actually about to be registered.
  const applyInclude = () => card.classList.toggle('is-excluded', !includeTable.checked);
  includeTable.addEventListener('change', applyInclude);

  return { el: card, def, nameInput, getSpec, isIncluded: () => includeTable.checked };
}

/**
 * Keep each box showing the name its table will be registered under. What is
 * typed is put into the form the language takes, and made different from the
 * others, as soon as the box is left.
 */
export function keepNames(inputs: HTMLInputElement[], naming: Naming, taken: string[]): void {
  for (const input of inputs) {
    const first = input.value;
    input.addEventListener('change', () => {
      const others = inputs.filter((x) => x !== input).map((x) => x.value);
      input.value = claim(naming(input.value.trim() || first), new Set([...taken, ...others]));
    });
  }
}
