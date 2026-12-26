// The health check in the table view: one line for each thing found, the rows
// behind it a click away, and a plain list of what was clear or not checked.
import { el, button } from './controls';
import { createDataGrid } from './datagrid';
import { tableActions } from './resultactions';
import { healthChecks, type HealthOptions, type Outcome } from '../core/health';
import type { PrepStep } from '../core/prepare';
import type { SheetData } from '../core/types';

export interface HealthPanel {
  el: HTMLElement;
  /** Check this table. A check still running for an earlier version stops. */
  run: (sheet: SheetData, opts?: HealthOptions) => void;
}

export function healthPanel(name: () => string, addSteps: (steps: PrepStep[]) => void): HealthPanel {
  const sum = el('span', { role: 'status' });
  const body = el('div', { class: 'health' });
  const open = new Set<string>(); // findings whose rows are showing
  let turn = 0;

  function line(o: Outcome): HTMLElement {
    const rows = el('div', { class: 'health-rows' });
    const what = /rows?$/.test(o.count) ? 'rows' : 'list';
    const toggle = button('', () => {
      if (open.has(o.id)) open.delete(o.id);
      else open.add(o.id);
      draw();
    }, 'btn-ghost');
    const draw = (): void => {
      const on = open.has(o.id);
      toggle.textContent = `${on ? 'Hide' : 'Show'} ${what}`;
      toggle.setAttribute('aria-expanded', String(on));
      rows.replaceChildren(...(on && o.detail ? [tableActions(o.detail, `${name()}_${o.title.toLowerCase().replace(/ /g, '_')}`), createDataGrid(o.detail, { formatted: true, sortable: true })] : []));
    };
    draw();
    return el('div', { class: 'health-item', 'data-check': o.id }, [
      el('div', { class: 'health-what' }, [el('h4', {}, [o.title]), el('span', { class: 'health-count' }, [o.count]), el('p', {}, [o.text])]),
      el('div', { class: 'health-do' }, [...(o.steps.length ? [button('Add a cleaning step', () => addSteps(o.steps), 'btn-ghost')] : []), toggle]),
      rows,
    ]);
  }

  async function run(sheet: SheetData, opts: HealthOptions = {}): Promise<void> {
    const mine = ++turn;
    const looks: HTMLElement[] = [];
    const clear: Outcome[] = [];
    const skipped: Outcome[] = [];
    sum.textContent = 'Checking…';
    const checks = healthChecks(sheet, opts);
    for (;;) {
      // Let the page draw, and typing through, between one check and the next.
      await new Promise((r) => setTimeout(r));
      if (mine !== turn || !body.isConnected) return;
      const { value: o, done } = checks.next();
      if (done) break;
      if (o.state === 'look') looks.push(line(o));
      else (o.state === 'clear' ? clear : skipped).push(o);
    }
    sum.textContent = looks.length ? `${looks.length} ${looks.length === 1 ? 'thing' : 'things'} to look at. Each may be right.` : sheet.rows.length ? 'Nothing found.' : 'No rows to check.';
    const rest = (label: string, set: Outcome[], joined: (o: Outcome) => string): HTMLElement[] =>
      set.length ? [el('p', { class: 'health-rest' }, [el('b', {}, [label]), ` ${set.map(joined).join('; ')}.`])] : [];
    body.replaceChildren(
      ...looks,
      ...rest('Nothing found:', clear, (o) => `${o.title.toLowerCase()}${o.text ? ` (${o.text})` : ''}`),
      ...rest('Not checked:', skipped, (o) => `${o.title.toLowerCase()} (${o.text})`),
    );
  }

  return {
    el: el('section', { 'aria-label': 'Health check' }, [el('div', { class: 'tv-section' }, [el('h3', {}, ['Health check']), sum]), body]),
    run: (sheet, opts) => void run(sheet, opts),
  };
}
