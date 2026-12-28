// How a result was made, step by step. Shown under Files and in the Checks panel.
import { el } from './controls';
import type { Stage, Trail } from '../core/trail';

const n = (x: number): string => `${x.toLocaleString()} row${x === 1 ? '' : 's'}`;

/** "From bills.xlsx. 120 rows in, 118 rows out. Rows and totals agree." */
export function stageFacts(s: Stage): string {
  const from = s.from.length > 4 ? `${s.from.slice(0, 3).join(', ')} and ${s.from.length - 3} more` : s.from.join(', ');
  return [
    `From ${from}.`,
    `${n(s.rowsIn)} in, ${n(s.rowsOut)} out.`,
    ...(s.agrees === undefined ? [] : [s.agrees ? 'Rows and totals agree.' : 'Rows or totals did not agree.']),
    ...(s.looks ? [`${s.looks} sanity check${s.looks === 1 ? '' : 's'} needed a look.`] : []),
  ].join(' ');
}

export function stageList(stages: Stage[]): HTMLElement {
  return el('ol', { class: 'trail' }, stages.map((s) =>
    el('li', {}, [
      el('div', { class: 'trail-head' }, [el('strong', {}, [s.tool]), ` made "${s.name}"`]),
      el('div', { class: `trail-facts${s.agrees === false || s.looks ? ' needs-look' : ''}` }, [stageFacts(s)]),
      el('ul', { class: 'trail-steps' }, s.steps.map((t) => el('li', {}, [t]))),
    ]),
  ));
}

export function trailView(trail: Trail): HTMLElement {
  return el('div', { class: 'trail-view' }, [
    el('div', { class: 'trail-facts' }, [
      `Starts from ${trail.files.map((f) => `${f.file?.fileName ?? 'data'} › ${f.sheet} (${n(f.rows)})`).join(', ')}.`,
    ]),
    stageList(trail.stages),
  ]);
}
