// "Files" in the app bar: what is loaded in this session, and the way to let it go.
import { el, button } from './controls';
import { toast } from './toast';
import { trailView } from './trailview';
import { pickFiles } from '../core/fileio';
import { formatBytes, SUPPORTED_EXTENSIONS, validateFile } from '../core/validation';
import { onFilesChange, openFile, openFiles, removeAllFiles, removeFile, type OpenFile } from '../core/workspace';

const plural = (n: number, one: string): string => `${n.toLocaleString()} ${one}${n === 1 ? '' : 's'}`;
export const describeFile = (f: OpenFile): string => `${f.sheets > 1 ? `${plural(f.sheets, 'sheet')} · ` : ''}${plural(f.rows, 'row')}`;

export function wireFilesMenu(btn: HTMLButtonElement, pop: HTMLElement): void {
  let reading = '';

  const add = async (files: File[]): Promise<void> => {
    for (const file of files) {
      const v = validateFile(file);
      if (!v.ok) {
        toast(v.error!, 'error');
        continue;
      }
      reading = file.name;
      render();
      try {
        await openFile(file);
      } catch (e) {
        toast(`Could not read "${file.name}": ${e instanceof Error ? e.message : String(e)}`, 'error', 8000);
      }
    }
    reading = '';
    render();
  };

  const render = (): void => {
    const files = openFiles();
    btn.textContent = files.length ? `Files (${files.length})` : 'Files';
    if (pop.hidden) return;
    // Which paths are open, since the list is drawn again when it changes.
    const open = new Set([...pop.querySelectorAll<HTMLDetailsElement>('details[open]')].map((d) => d.dataset.id));
    const row = (f: OpenFile): HTMLElement => {
      const drop = button('Remove', () => removeFile(f.id), 'btn-ghost');
      drop.setAttribute('aria-label', `Remove ${f.name}`);
      const how = f.trail && el('details', { class: 'files-how', 'data-id': String(f.id) }, [el('summary', {}, ['How it was made']), trailView(f.trail)]);
      if (how) how.open = open.has(String(f.id));
      return el('div', { class: 'files-row' }, [
        el('span', { class: 'files-text' }, [
          el('span', { class: 'files-name', title: f.name }, [f.name]),
          el('span', { class: 'files-meta' }, [f.trail ? describeFile(f) : `${describeFile(f)} · ${formatBytes(f.size)}`]),
        ]),
        drop,
        ...(how ? [how] : []),
      ]);
    };
    const [added, results] = [files.filter((f) => !f.trail), files.filter((f) => f.trail)];
    const choose = button('Add files', async () => add(await pickFiles(SUPPORTED_EXTENSIONS.map((e) => `.${e}`).join(','), true)), 'btn-ghost');
    pop.replaceChildren(
      el('div', { class: 'files-head' }, [el('h3', {}, ['Files']), choose]),
      el('p', { class: 'help-blurb' }, [
        files.length
          ? 'Every tool offers these files below its Add files box. They stay in this tab only, and go when it is closed or reloaded.'
          : 'Add a file here, or in any tool, and it can be used in every tool without adding it again. It stays in this tab only.',
      ]),
      ...added.map(row),
      ...(results.length ? [el('h4', { class: 'files-group' }, ['Results']), ...results.map(row)] : []),
      ...(reading ? [el('div', { class: 'files-meta', role: 'status' }, [`Reading ${reading}…`])] : []),
      ...(files.length
        ? [el('div', { class: 'files-foot' }, [
            el('span', { class: 'files-meta' }, [`${results.length ? 'Results are not saved on your computer until you download them. ' : ''}Removing a file here does not touch the file on your computer. Tables already registered in Query or Python stay there.`]),
            ...(files.length > 1 ? [button('Remove all', removeAllFiles, 'btn-ghost')] : []),
          ])]
        : []),
    );
  };

  const close = (): void => {
    pop.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
  };
  btn.addEventListener('click', () => {
    if (!pop.hidden) return close();
    pop.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    render();
  });
  // By the path taken, not contains(): a Remove button is gone from the page by now.
  document.addEventListener('click', (e) => {
    const path = e.composedPath();
    if (!pop.hidden && !path.includes(pop) && !path.includes(btn)) close();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !pop.hidden) {
      close();
      btn.focus();
    }
  });
  window.addEventListener('hashchange', close);
  onFilesChange(render);
  render();
}
