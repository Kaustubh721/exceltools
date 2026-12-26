// Python notebook worker (Pyodide). Loads core from self-hosted /pyodide/,
// enables pandas + matplotlib when their wheels are staged (CI builds; offline
// builds degrade gracefully), and runs notebook cells with Jupyter semantics:
// captured stdout/stderr, last-expression display, DataFrame → grid, matplotlib
// figures → PNG images. Globals persist across cells. All local. The Python half
// is runtime.py.
import RUNTIME from './runtime.py?raw';
import type { CellValue } from '../core/types';

interface InitMsg { kind: 'init'; indexURL: string }
interface RegisterMsg { kind: 'register'; name: string; headers: string[]; rows: CellValue[][]; dates: number[] }
interface RunCellMsg { kind: 'runCell'; id: number; code: string }
interface VarsMsg { kind: 'vars' }
interface DropMsg { kind: 'drop'; name: string }
interface ResetMsg { kind: 'reset' }
type InMsg = InitMsg | RegisterMsg | RunCellMsg | VarsMsg | DropMsg | ResetMsg;

export type CellOut =
  | { type: 'table'; headers: string[]; rows: CellValue[][] }
  | { type: 'image'; png: string }
  | { type: 'text'; text: string };

interface Pyodide {
  runPython(code: string): unknown;
  loadPackage(names: string[]): Promise<unknown>;
  globals: { set(name: string, value: unknown): void };
}

let py: Pyodide | null = null;
let pandasReady = false;
let chartsReady = false;

self.onmessage = async (ev: MessageEvent<InMsg>) => {
  const msg = ev.data;
  try {
    if (msg.kind === 'init') {
      const mod = await import(/* @vite-ignore */ msg.indexURL + 'pyodide.mjs');
      py = (await mod.loadPyodide({ indexURL: msg.indexURL })) as Pyodide;
      try {
        await py.loadPackage(['pandas']);
        py.runPython('import pandas');
        pandasReady = true;
      } catch { pandasReady = false; }
      try {
        await py.loadPackage(['matplotlib']);
        py.runPython('import matplotlib; matplotlib.use("Agg")');
        chartsReady = true;
      } catch { chartsReady = false; }
      py.runPython(RUNTIME);
      self.postMessage({ kind: 'ready', pandas: pandasReady, charts: chartsReady });
    } else if (msg.kind === 'register') {
      if (!py) throw new Error('engine not initialised');
      // As JSON text, by column. Handed over value by value, a blank arrives as
      // JavaScript's null, which pandas does not count as missing: isna() found
      // nothing and sum() failed on any column with a gap.
      const columns = msg.headers.map((_, i) => msg.rows.map((r) => r[i] ?? null));
      py.globals.set('_xt_name', msg.name);
      py.globals.set('_xt_payload', JSON.stringify([msg.headers, columns, msg.dates]));
      const loaded = py.runPython('_xt_register(_xt_name, _xt_payload)') as number;
      py.runPython('del _xt_payload');
      if (msg.headers.length && loaded !== msg.rows.length) throw new Error(`Python received ${loaded} rows of ${msg.rows.length}`);
      self.postMessage({ kind: 'registered', name: msg.name });
    } else if (msg.kind === 'drop') {
      if (!py) throw new Error('engine not initialised');
      py.globals.set('_xt_name', msg.name);
      py.runPython('_xt_drop(_xt_name)');
      self.postMessage({ kind: 'dropped', name: msg.name });
    } else if (msg.kind === 'reset') {
      if (!py) throw new Error('engine not initialised');
      py.runPython('_xt_reset()');
      self.postMessage({ kind: 'reset' });
    } else if (msg.kind === 'runCell') {
      if (!py) throw new Error('engine not initialised');
      py.globals.set('_xt_code', msg.code);
      const started = performance.now();
      const raw = py.runPython('_xt_run_cell(_xt_code)') as string;
      const parsed = JSON.parse(raw) as { ok: boolean; outputs: CellOut[]; stdout: string; error?: string; etype?: string };
      self.postMessage({
        kind: 'cellResult',
        id: msg.id,
        ok: parsed.ok,
        stdout: parsed.stdout,
        outputs: parsed.outputs,
        error: parsed.error,
        etype: parsed.etype,
        elapsedMs: performance.now() - started,
      });
    } else if (msg.kind === 'vars') {
      if (!py) throw new Error('engine not initialised');
      self.postMessage({ kind: 'vars', vars: JSON.parse(py.runPython('_xt_vars()') as string) });
    }
  } catch (e) {
    const base = { ok: false, error: e instanceof Error ? e.message : String(e) };
    if (msg.kind === 'runCell') {
      self.postMessage({ kind: 'cellResult', id: msg.id, stdout: '', outputs: [], ...base });
    } else if (msg.kind === 'vars') {
      self.postMessage({ kind: 'vars', vars: [] });
    } else {
      self.postMessage({ kind: 'error', ...base });
    }
  }
};
