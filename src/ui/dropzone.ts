// Reusable drag-and-drop + click-to-pick file zone. Validates each file and
// reports results back through callbacks; it does not parse anything itself.
import { pickFiles } from '../core/fileio';
import { validateFile, SUPPORTED_EXTENSIONS } from '../core/validation';
import { isEntry, isUnchanged, onFilesChange, onLeave, openFiles, takeNext, type OpenFile } from '../core/workspace';
import { findTool } from '../app/registry';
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
  onFiles: (files: File[]) => void | Promise<void>;
  /** Whether the tool has this file open. Left out where it has one file at a time. */
  isUsed?: (f: OpenFile) => boolean;
  /** Whether the tool has nothing in it, for tools that keep their work when left. */
  isEmpty?: () => boolean;
  /** False where the tool places its first steps itself. */
  steps?: false;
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

  const host = make('div', { class: 'dz-loaded' });
  let last: File | null = null;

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
    if (accepted.length) void give(opts.multiple ? accepted : accepted.slice(0, 1));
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

  const wrap = make('div', { class: 'dropzone-wrap' }, [el]);
  const route = parseHash(location.hash);
  const id = route.name === 'tool' ? route.id : '';
  const steps = firstSteps(id);
  steps.hidden = opts.steps === false || !empty();
  // PDFs are read by one tool only, so there is nothing to share there.
  if (exts === SUPPORTED_EXTENSIONS) {
    wrap.append(host);
    renderLoaded();
    const stop = onFilesChange(() => (host.isConnected ? renderLoaded() : stop()));
    // Listening on would keep the whole screen, and the rows on it, in memory.
    onLeave(stop);
    const sent = takeNext(id);
    // Once the tool has finished putting itself on the screen.
    queueMicrotask(() => {
      if (!wrap.isConnected) return;
      const arriving = !visited;
      if (arriving) {
        visited = true;
        onLeave(() => (visited = false));
      }
      const files = openFiles();
      if (sent) void give([sent]);
      // With one file there is nothing to choose. Only on arrival: "Open another" and
      // "Discard" also come here, and must not be answered with the same file.
      else if (arriving && empty() && files.length === 1) void use(files);
    });
  }
  wrap.append(steps);
  return wrap;

  function empty(): boolean {
    return opts.isEmpty?.() ?? true;
  }

  async function give(files: File[]): Promise<void> {
    last = files[0];
    steps.hidden = true;
    const done = opts.onFiles(files);
    renderLoaded(); // reading can take a while, so not offered again meanwhile
    await done;
    if (host.isConnected) renderLoaded();
  }

  /** Files from the list, less any that can no longer be read. */
  async function use(files: OpenFile[]): Promise<void> {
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
    if (usable.length && host.isConnected) await give(usable);
  }

  /** The files added in this session that this tool does not have open, each one click away. */
  function renderLoaded(): void {
    const inUse = opts.isUsed ?? ((f: OpenFile) => isEntry(last, f));
    const files = openFiles().filter((f) => !inUse(f));
    const some = files.length < openFiles().length || !empty();
    host.hidden = !files.length;
    host.replaceChildren(
      make('span', { class: 'dz-loaded-label' }, [some ? 'Open another:' : files.length > 1 ? 'Choose a file to use here:' : 'Use this file here:']),
      ...files.map((f) => {
        const b = make('button', { class: f.trail ? 'dz-file is-result' : 'dz-file', type: 'button', title: `Open ${f.name}` }, [
          make('span', { class: 'dz-file-name' }, [f.name]),
          make('span', { class: 'dz-file-meta' }, [`${f.trail ? 'Result · ' : ''}${describeFile(f)}`]),
          make('span', { class: 'dz-file-go' }, ['Open']),
        ]);
        b.addEventListener('click', () => void use([f]));
        return b;
      }),
      // Apart, because a result and the file it was made from hold the same rows.
      ...(opts.multiple
        ? [
            { what: 'files', list: files.filter((f) => !f.trail) },
            { what: 'results', list: files.filter((f) => f.trail) },
          ].flatMap(({ what, list }) => (list.length > 1 ? [button(`Open all ${list.length} ${what}`, () => void use(list), 'btn-ghost')] : []))
        : []),
    );
  }
}

/** The tool on the screen has shown its drop area since the user came to it. */
let visited = false;

/** What to do in a tool, for as long as there is no file in it. */
export function firstSteps(id: string): HTMLElement {
  return make('ol', { class: 'first-steps', 'aria-label': 'What to do here' }, (findTool(id)?.steps ?? []).map((s) => make('li', {}, [s])));
}
