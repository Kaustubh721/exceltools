// The Checks panel: after a download, proof that nothing was lost on the way.
// Shown here only. It is never written into the file handed over.
import { el, button } from './controls';
import { groupDigits } from './datagrid';
import { toast } from './toast';
import { downloadBlob, sha256 } from '../core/fileio';
import { measureFiles } from '../core/parser';
import { formatBytes } from '../core/validation';
import { buildEvidence, type Evidence, type Run } from '../core/evidence';
import { findingList } from './sanity';
import { stageFacts, stageList } from './trailview';
import type { Delivery } from './deliver';

/** Reading back costs as much memory as the first reading; past this it risks the tab. */
const REOPEN_LIMIT = 40 * 1024 * 1024;

/** Which panel is current, so a slow check never overwrites a newer one. */
const latest = new WeakMap<HTMLElement, symbol>();

/** Save the download, then check it and show the result in `host`. */
export async function handOver(host: HTMLElement, run: Run, out: Delivery): Promise<void> {
  downloadBlob(out.blob, out.name);
  out.warnings.forEach((w) => toast(w, 'warning', 9000));

  const turn = Symbol();
  latest.set(host, turn);
  host.innerHTML = '';
  host.append(el('section', { class: 'checks' }, [el('div', { class: 'checks-head' }, [el('h2', {}, ['Checks']), el('span', { class: 'checks-wait' }, ['Opening the finished file to check it…'])])]));

  let note = '';
  let written = null;
  const size = out.files.reduce((n, f) => n + f.blob.size, 0);
  if (size > REOPEN_LIMIT) note = `The output is ${formatBytes(size)}, too large to open again here. The figures below are what was sent to it.`;
  else {
    try {
      written = await measureFiles(out.files);
      if (!written) note = 'This format is not opened again. The figures below are what was sent to it.';
    } catch (e) {
      note = `The output could not be opened again, so check it by hand: ${e instanceof Error ? e.message : String(e)}`;
    }
  }
  const hash = await sha256(await out.blob.arrayBuffer());
  if (latest.get(host) !== turn) return;

  const ev = buildEvidence(run, written);
  const failed = note.startsWith('The output could not');
  host.innerHTML = '';
  host.append(render(ev, { name: out.name, size: out.blob.size, hash, files: out.files.length }, note, failed, Boolean(written)));
}

interface Output {
  name: string;
  size: number;
  hash?: string;
  files: number;
}

const num = (n: number): string => groupDigits(n);

function render(ev: Evidence, out: Output, note: string, failed: boolean, reopened: boolean): HTMLElement {
  const good = ev.ok && !failed;
  const looks = ev.findings.reduce((n, f) => n + f.items.filter((i) => i.state === 'look').length, 0);
  const [cls, status] = !good ? ['is-bad', 'Needs a look'] : looks ? ['is-part', `The file is right, but ${looks} sanity check${looks === 1 ? ' needs' : 's need'} a look`] : reopened ? ['is-ok', 'All agree'] : ['is-part', 'Agree, but output not reopened'];
  const copy = button('Copy as text', async () => {
    try {
      await navigator.clipboard.writeText(asText(ev, out, note, status));
      toast('Checks copied.', 'success', 2500);
    } catch {
      toast('The browser did not allow copying.', 'error');
    }
  }, 'btn-ghost');

  const table = (heads: string[], rows: (string | HTMLElement)[][], cls = ''): HTMLElement =>
    el('div', { class: 'checks-scroll' }, [
      el('table', { class: `checks-table ${cls}` }, [
        el('thead', {}, [el('tr', {}, heads.map((h) => el('th', { scope: 'col' }, [h])))]),
        el('tbody', {}, rows.map((r) => el('tr', {}, r.map((c) => el('td', {}, [c]))))),
      ]),
    ]);

  const fromText = ev.totals.some((t) => t.fromText);
  const blocks: HTMLElement[] = ev.tallies.map((t) =>
    el('div', { class: `checks-block${t.ok ? '' : ' is-bad'}` }, [
      el('h3', {}, [t.title]),
      el('dl', { class: 'checks-lines' }, t.lines.flatMap((l) => [el('dt', {}, [l.label]), el('dd', {}, [num(l.rows)])])),
      ...(t.ok ? [] : [el('p', { class: 'checks-bad' }, ['These do not agree. Do not rely on this output until you know why.'])]),
    ]),
  );

  return el('section', { class: `checks ${cls}`, 'aria-label': 'Checks' }, [
    el('div', { class: 'checks-head' }, [el('h2', {}, ['Checks']), el('span', { class: 'checks-status', role: 'status' }, [status]), copy]),
    ...(note ? [el('p', { class: 'checks-note' }, [note])] : []),
    el('div', { class: 'checks-blocks' }, blocks),
    ...(ev.totals.length
      ? [
          el('h3', {}, ['Control totals']),
          table(['Column', 'In', ...(fromText ? ['Read from text'] : []), 'Removed', 'Out', 'Difference'], ev.totals.map((t) => [
            t.label,
            num(t.input),
            ...(fromText ? [t.fromText ? num(t.fromText) : '–'] : []),
            t.removed ? num(-t.removed) : '–',
            num(t.output),
            t.state === 'ok' ? 'None' : el('span', { class: `checks-${t.state}` }, [num(t.difference)]),
          ]), 'is-figures'),
        ]
      : []),
    ...totalsNotes(ev).map((n) => el('p', { class: 'checks-note' }, [n])),
    ...(ev.findings.length
      ? [el('h3', {}, ['Sanity checks']), ...ev.findings.flatMap((f) => [...(ev.findings.length > 1 ? [el('p', { class: 'sanity-name' }, [f.label])] : []), findingList(f.items)])]
      : []),
    ...(ev.earlier.length ? [el('h3', {}, ['Earlier steps']), stageList(ev.earlier)] : []),
    el('h3', {}, [ev.earlier.length ? 'Steps in this tool' : 'Steps']),
    el('ol', { class: 'checks-steps' }, ev.steps.map((s) => el('li', {}, [s]))),
    el('h3', {}, ['Files']),
    table(['', 'File', 'Rows', 'SHA-256 fingerprint'], [
      ...ev.sources.map((s) => ['In', sourceName(s), num(s.rows), print(s.file?.sha256)]),
      ['Out', `${out.name} (${formatBytes(out.size)}${out.files > 1 ? `, ${out.files} files` : ''})`, '', print(out.hash)],
    ]),
  ]);
}

function totalsNotes(ev: Evidence): string[] {
  const text = ev.totals.filter((t) => t.asText);
  const unread = ev.totals.filter((t) => t.unread);
  return [
    ...(ev.earlier.some((s) => s.agrees === false) ? ['Rows or totals did not agree in an earlier step. This output rests on it, so do not rely on it until you know why.'] : []),
    ...(ev.totals.some((t) => t.state === 'explained') ? ['A total moved by more than the figures read from text explain. Look at that column.'] : []),
    ...(ev.totals.some((t) => t.state === 'bad') ? ['A total does not agree. Do not rely on this output until you know why.'] : []),
    ...(text.length ? [`Some figures are stored as text, and Excel's SUM will skip them: ${text.map((t) => `${t.label} (${num(t.asText)})`).join(', ')}. They are counted here.`] : []),
    ...(unread.length ? [`Some cells look like figures but are text, such as "1,00,000": ${unread.map((t) => `${t.label} (${num(t.unread)})`).join(', ')}. They are in no total. Clean can turn them into numbers.`] : []),
    ...(ev.columnsChecked > ev.totals.length ? [`${ev.columnsChecked - ev.totals.length} more column(s) of numbers, such as codes and dates, were checked and agree.`] : []),
  ];
}

const sourceName = (s: Evidence['sources'][number]): string =>
  `${s.file?.fileName ?? 'Data'} › ${s.sheet}${s.titleRows ? ` (${s.titleRows} title row${s.titleRows === 1 ? '' : 's'} above the header not counted)` : ''}`;

const print = (hash?: string): HTMLElement =>
  hash ? el('code', { title: hash }, [`${hash.slice(0, 12)}…`]) : el('span', {}, ['Not available here']);

function asText(ev: Evidence, out: Output, note: string, status: string): string {
  return [
    `Checks: ${status}`,
    ...(note ? [note] : []),
    '',
    ...ev.sources.map((s) => `In: ${sourceName(s)}, ${num(s.rows)} rows, SHA-256 ${s.file?.sha256 ?? 'not available'}`),
    `Out: ${out.name}, SHA-256 ${out.hash ?? 'not available'}`,
    '',
    ...ev.tallies.flatMap((t) => [`${t.title}: ${t.ok ? 'agrees' : 'DOES NOT AGREE'}`, ...t.lines.map((l) => `  ${l.label}: ${num(l.rows)}`)]),
    ...(ev.totals.length ? ['', 'Control totals:'] : []),
    ...ev.totals.map((t) => `  ${t.label}: in ${num(t.input)}, ${t.fromText ? `read from text ${num(t.fromText)}, ` : ''}removed ${num(t.removed)}, out ${num(t.output)}, difference ${t.state === 'ok' ? 'none' : num(t.difference)}`),
    ...totalsNotes(ev),
    ...(ev.findings.length ? ['', 'Sanity checks:', ...ev.findings.flatMap((f) => f.items.map((i) => `  ${f.label}: ${i.state === 'ok' ? 'agrees' : i.state === 'look' ? 'LOOK AT THIS' : 'note'}: ${i.text}`))] : []),
    ...(ev.earlier.length ? ['', 'Earlier steps:', ...ev.earlier.flatMap((s) => [`  ${s.tool} made "${s.name}". ${stageFacts(s)}`, ...s.steps.map((t) => `    ${t}`)])] : []),
    '',
    ev.earlier.length ? 'Steps in this tool:' : 'Steps:',
    ...ev.steps.map((s, i) => `  ${i + 1}. ${s}`),
  ].join('\n');
}
