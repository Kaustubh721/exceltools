// How a table came to be: the files it started from, and what each tool did to it.
//
// It travels with the rows from one tool to the next, so that the last result can
// still say which file it rests on. Text only: no rows are kept in it.
import { buildEvidence, type Run } from './evidence';
import type { SheetData, SourceFile } from './types';

/** A sheet read from a file on the computer. */
export interface TrailFile {
  file?: SourceFile;
  sheet: string;
  rows: number;
  titleRows: number;
}

/** One tool's work. */
export interface Stage {
  tool: string;
  /** What its result was called, and what it was made from. */
  name: string;
  from: string[];
  rowsIn: number;
  rowsOut: number;
  steps: string[];
  /** Whether rows and totals agreed. Absent where the tool makes a new table, such as
   *  a pivot, whose rows cannot be counted against those that went in. */
  agrees?: boolean;
  /** Sanity checks that asked for a look. */
  looks?: number;
}

export interface Trail {
  files: TrailFile[];
  stages: Stage[];
}

const sameSource = (a?: SourceFile, b?: SourceFile): boolean =>
  !!a && !!b && (a === b || (a.sha256 !== undefined && a.sha256 === b.sha256 && a.fileName === b.fileName));
const sameStart = (a: TrailFile, b: TrailFile): boolean => a === b || (sameSource(a.file, b.file) && a.sheet === b.sheet && a.titleRows === b.titleRows);

export const trailOf = (s: SheetData): Trail =>
  s.trail ?? { files: [{ file: s.source, sheet: s.name, rows: s.rows.length, titleRows: s.titleRows ?? 0 }], stages: [] };

/** Several sheets' trails as one, naming each file and each stage once. */
export function joinTrails(sheets: SheetData[]): Trail {
  const out: Trail = { files: [], stages: [] };
  for (const { files, stages } of sheets.map(trailOf)) {
    for (const f of files) if (!out.files.some((x) => sameStart(x, f))) out.files.push(f);
    for (const s of stages) if (!out.stages.includes(s)) out.stages.push(s);
  }
  return out;
}

const total = (sheets: SheetData[]): number => sheets.reduce((n, s) => n + s.rows.length, 0);

/** The trail of a result: that of its inputs, and the work just done. */
export function extendTrail(tool: string, name: string, run: Run): Trail {
  const inputs = run.sources ?? run.inputs;
  const before = joinTrails(inputs);
  const { ok } = buildEvidence(run, null);
  const looks = (run.findings ?? []).reduce((n, f) => n + f.items.filter((i) => i.state === 'look').length, 0);
  const stage: Stage = {
    tool,
    name,
    from: [...new Set(inputs.map((s) => s.source?.fileName ?? s.name))],
    rowsIn: total(inputs),
    rowsOut: total(run.results),
    steps: run.steps,
    // Tools with counts of their own say what was counted. Only a failure is theirs to pass on.
    ...((!run.tallies || !ok) && { agrees: ok }),
    ...(looks && { looks }),
  };
  return { files: before.files, stages: [...before.stages, stage] };
}

/**
 * Pairs that rest on the same sheet of the same file, one of them at least being a
 * result. Stacked together, a row in both is counted twice.
 */
export function sharedStarts(sheets: { label: string; sheet: SheetData }[]): { a: string; b: string; file: string }[] {
  const out: { a: string; b: string; file: string }[] = [];
  sheets.forEach((a, i) => {
    for (const b of sheets.slice(i + 1)) {
      // The parts of one split are one result, and share no rows.
      if ((!a.sheet.trail && !b.sheet.trail) || (a.sheet.trail && a.sheet.trail === b.sheet.trail)) continue;
      const other = trailOf(b.sheet).files;
      const both = trailOf(a.sheet).files.find((f) => other.some((g) => sameSource(f.file, g.file) && f.sheet === g.sheet));
      if (both) out.push({ a: a.label, b: b.label, file: both.file!.fileName });
    }
  });
  return out;
}

// ---- Names -------------------------------------------------------------------

const FILE_TYPE = /\.(xlsx|xlsm|xltx|xlsb|xls|ods|csv|tsv|txt|pdf)$/i;

/**
 * "bills.xlsx" cleaned is "bills – cleaned"; that with duplicates removed is
 * "bills – duplicates removed". The whole path is in the trail, not in the name.
 * No dots, or the tools would take what follows one for a file type.
 */
export const resultName = (from: string, what: string): string => `${from.replace(FILE_TYPE, '').split(' – ')[0].replace(/\./g, '-')} – ${what}`;
