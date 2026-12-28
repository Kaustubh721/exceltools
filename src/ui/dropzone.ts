// Reusable drag-and-drop + click-to-pick file zone. Validates each file and
// reports results back through callbacks; it does not parse anything itself.
import { pickFiles } from '../core/fileio';
import { validateFile, SUPPORTED_EXTENSIONS } from '../core/validation';
import { isUnchanged, onFilesChange, onLeave, openFiles, takeNext, type OpenFile } from '../core/workspace';
import { parseHash } from '../app/router';
import { button, el as make } from './controls';
import { describeFile } from './filesmenu';
import { toast } from './toast';
import { icon } from './icons';

export interface DropzoneOptions {
  multiple?: boolean;
  /** Extensions this tool can read. Defaults to the spreadsheet set; the PDF
   *  tool passes its own so a .pdf is accepted there and nowhere else. */
  extensions?: readonly string[];
  onFiles: (files: File[]) => void;
  onError: (message: string) => void;
  onWarning?: (message: string) => void;
}

/**
 * A single top row rather than a large empty box: the action sits on the left
 * where reading starts, and the promise that matters to the user — that the file
 * never leaves the machine — is stated on the right, large enough to be read
 * rather than skipped. The whole row is still the drop target.
 */
export function createDropzone(opts: DropzoneOptions): HTMLElement {
  const exts = opts.extensions ?? SUPPORTED_EXTENSIONS;
  const accept = exts.map((e) => `.${e}`).join(',');
  const label = `Add ${opts.multiple ? 'files' : 'a file'}`;
  const el = document.createElement('div');
  el.className = 'dropzone';
  el.tabIndex = 0;
  el.setAttribute('role', 'button');
  el.setAttribute('aria-label', `${label} — drop here or choose from this device`);
  el.innerHTML = `
    <span class="dropzone-action">
      <span class="dropzone-icon" aria-hidden="true">${icon('upload')}</span>
      <span class="dropzone-text">
        <span class="dropzone-title">${label}</span>
        <span class="dropzone-sub">Drop here, or click to choose</span>
      </span>
    </span>
    <span class="dropzone-privacy">Files stay on this device. Nothing is uploaded to cloud.</span>`;

  const handle = (files: File[]) => {
    if (!files.length) return;
    const accepted: File[] = [];
    for (const f of files) {
      const v = validateFile(f, exts);
      if (!v.ok) {
        opts.onError(v.error!);
        continue;
      }
      if (v.warning) opts.onWarning?.(v.warning);
      accepted.push(f);
    }
    if (accepted.length) opts.onFiles(opts.multiple ? accepted : accepted.slice(0, 1));
  };

  el.addEventListener('click', async () => handle(await pickFiles(accept, opts.multiple)));
  el.addEventListener('keydown', async (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      handle(await pickFiles(accept, opts.multiple));
    }
  });

  el.addEventListener('dragover', (e) => {
    e.preventDefault();
    el.classList.add('dragover');
  });
  el.addEventListener('dragleave', () => el.classList.remove('dragover'));
  el.addEventListener('drop', (e) => {
    e.preventDefault();
    el.classList.remove('dragover');
    if (e.dataTransfer?.files) handle(Array.from(e.dataTransfer.files));
  });

  const wrap = document.createElement('div');
  wrap.className = 'dropzone-wrap';
  wrap.append(el);
  // PDFs are read by one tool only, so there is nothing to share there.
  if (exts === SUPPORTED_EXTENSIONS) {
    wrap.append(loadedFiles(opts));
    const route = parseHash(location.hash);
    const sent = takeNext(route.name === 'tool' ? route.id : '');
    // Once the tool has finished putting itself on the screen.
    if (sent) queueMicrotask(() => opts.onFiles([sent]));
  }
  return wrap;
}

/** The files already added in this session, each one click away. */
function loadedFiles(opts: DropzoneOptions): HTMLElement {
  const host = make('div', { class: 'dz-loaded' });
  const use = async (files: OpenFile[]): Promise<void> => {
    const usable: File[] = [];
    for (const f of files) {
      if (await isUnchanged(f.file)) {
        usable.push(f.file);
        continue;
      }
      const what = `"${f.name}" was changed, moved or deleted on your computer after you added it.`;
      if (f.book) {
        usable.push(f.file);
        toast(`${what} You are using the older version. Add the file again to use the new one.`, 'warning', 12000);
      } else {
        toast(`${what} Add it again to use it.`, 'error', 12000);
      }
    }
    if (usable.length) opts.onFiles(usable);
  };
  const render = (): void => {
    const files = openFiles();
    host.hidden = !files.length;
    host.replaceChildren(
      make('span', { class: 'dz-loaded-label' }, ['Already added:']),
      ...files.map((f) => {
        const b = make('button', { class: f.trail ? 'dz-file is-result' : 'dz-file', type: 'button', title: `Use ${f.name}` }, [
          make('span', { class: 'dz-file-name' }, [f.name]),
          make('span', { class: 'dz-file-meta' }, [`${f.trail ? 'Result · ' : ''}${describeFile(f)}`]),
        ]);
        b.addEventListener('click', () => void use([f]));
        return b;
      }),
      // Apart, because a result and the file it was made from hold the same rows.
      ...(opts.multiple
        ? [
            { what: 'files', list: files.filter((f) => !f.trail) },
            { what: 'results', list: files.filter((f) => f.trail) },
          ].flatMap(({ what, list }) => (list.length > 1 ? [button(`Use all ${list.length} ${what}`, () => void use(list), 'btn-ghost')] : []))
        : []),
    );
  };
  render();
  const stop = onFilesChange(() => (host.isConnected ? render() : stop()));
  // Listening on would keep the whole screen, and the rows on it, in memory.
  onLeave(stop);
  return host;
}
