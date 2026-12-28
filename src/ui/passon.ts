// "Use in another tool": hand a result to the next tool without a download between.
import { el, button } from './controls';
import { toast } from './toast';
import { TOOLS } from '../app/registry';
import { navigate, parseHash } from '../app/router';
import { keepResult, openNext, resultsAreLarge } from '../core/workspace';
import type { Run } from '../core/evidence';
import type { SheetData } from '../core/types';

export interface PassOn {
  /** What the result is called, before any number is added. */
  name: string;
  run: Run;
  /** The sheets to hand over, where they are not the results as they stand. */
  sheets?: SheetData[];
}

/** SQL and Python keep their tables while you are away, and save a result as a table of
 *  their own, so they are not offered their own results. */
const KEEPS_ITS_TABLES = ['query', 'python'];

/**
 * @param get the result as it stands when a tool is chosen; null if it cannot be used,
 *            once the user has been told why.
 */
export function passOn(get: () => PassOn | null | Promise<PassOn | null>, cls = ''): HTMLElement {
  const route = parseHash(location.hash);
  const here = route.name === 'tool' ? route.id : '';
  const title = TOOLS.find((t) => t.id === here)?.title ?? 'Tool';

  const box = el('details', { class: `pass-on ${cls}` });
  const send = async (tool: string | null): Promise<void> => {
    box.open = false;
    try {
      const result = await get();
      if (!result) return;
      const sheets = result.sheets ?? result.run.results;
      if (!sheets.some((s) => s.rows.length)) return toast('There are no rows to pass on.', 'warning');
      const kept = keepResult(title, result.name, result.run, sheets);
      if (resultsAreLarge()) toast('The results you have kept are large, and may slow this tab down. Remove the ones you no longer need under Files.', 'warning', 9000);
      if (!tool) return toast(`Kept as "${kept.name}". Every tool offers it, and Files shows how it was made.`, 'success', 6000);
      openNext(kept.file, tool);
      toast(`Opened "${kept.name}". It is also kept under Files.`, 'success', 5000);
      // The tool you are in opens afresh, though the address does not change.
      if (tool === here) window.dispatchEvent(new HashChangeEvent('hashchange'));
      else navigate({ name: 'tool', id: tool });
    } catch (e) {
      toast(`Could not pass the result on: ${e instanceof Error ? e.message : String(e)}`, 'error', 8000);
    }
  };

  const tools = TOOLS.filter((t) => t.status === 'ready' && t.id !== 'pdf' && !(t.id === here && KEEPS_ITS_TABLES.includes(here)));
  box.append(
    el('summary', {}, ['Use in another tool']),
    el('div', { class: 'pass-menu' }, [
      ...tools.map((t) => button(t.id === here ? `${t.title} again` : t.title, () => void send(t.id), 'pass-item')),
      button('Keep it for later', () => void send(null), 'pass-item pass-keep'),
    ]),
  );
  const shut = (e: Event): void => {
    if (!box.isConnected) return document.removeEventListener('click', shut);
    if (!e.composedPath().includes(box)) box.open = false;
  };
  // Listening only while open, so that a screen that is gone is not held on to.
  box.addEventListener('toggle', () => {
    if (!box.open) return document.removeEventListener('click', shut);
    document.addEventListener('click', shut);
    box.querySelector('.pass-menu')!.scrollIntoView({ block: 'nearest' });
  });
  box.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !box.open) return;
    box.open = false;
    box.querySelector('summary')!.focus();
  });
  return box;
}
