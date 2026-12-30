// Formatted .xlsx output. SheetJS community reads values but not styles, so a
// workbook rebuilt from its data comes out bare: dates turn into serial numbers,
// widths, fills and borders vanish. This module works on the .xlsx package
// itself instead: it copies the wanted <row>/<c> elements out of the source
// sheet, renumbers them, and carries the style sheet and theme across.
//
// Output packages are always built from scratch, never by editing a copy of the
// source. That is a privacy rule, not a style choice: a split file is often sent
// to one party, and a copied package would still hold every other party's text
// in sharedStrings.xml, pivot caches and comments. Only strings that a copied
// cell uses are written.
//
// Like core/tables.ts this uses targeted regex: workers have no DOMParser, and
// a DOM of a large sheet would not fit in memory anyway.
import { unzipSync, zipSync, strToU8 } from 'fflate';
import { uniqueSheetName } from './sheetname';
import { errorCode, isError } from './errors';
import { isoToSerial, DATE_FMT_ID, DATETIME_FMT_ID } from './dates';
import type { SheetPlan, StackBlock } from './styleplan';
import type { CellValue } from './types';

const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const NS_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CT = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
const DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

const DEFAULT_STYLES =
  `${DECL}<styleSheet xmlns="${NS}"><fonts count="1"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts>` +
  `<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>` +
  `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
  `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
  `<cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>` +
  `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

// ---- XML helpers -----------------------------------------------------------

const attr = (tag: string, name: string): string | undefined =>
  tag.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`))?.slice(1).find((v) => v !== undefined);

const escXml = (s: string): string =>
  s
    // Control characters are illegal in XML 1.0; one would make the file unreadable.
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

function unescXml(s: string): string {
  return s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(lt|gt|quot|apos|amp));/gi, (_, hex, dec, name) => {
    if (hex) return String.fromCodePoint(parseInt(hex, 16));
    if (dec) return String.fromCodePoint(Number(dec));
    return { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }[(name as string).toLowerCase()]!;
  });
}

/** First element with this tag name, whole (opening tag to closing tag). */
function element(xml: string, tag: string): string {
  return xml.match(new RegExp(`<${tag}(?=[\\s/>])(?:[^>]*/>|[^>]*>[\\s\\S]*?</${tag}>)`))?.[0] ?? '';
}
function elements(xml: string, tag: string): string[] {
  return xml.match(new RegExp(`<${tag}(?=[\\s/>])(?:[^>]*/>|[^>]*>[\\s\\S]*?</${tag}>)`, 'g')) ?? [];
}
const openTag = (el: string): string => el.match(/^<[^>]*>/)?.[0] ?? '';
const inner = (el: string): string => (/^<[^>]*\/>/.test(el) ? '' : el.slice(el.indexOf('>') + 1, el.lastIndexOf('</')));

/** Attributes of a tag as written, minus the named ones and any prefixed ones
 *  (x14ac:dyDescent, r:id…), whose namespaces or targets are not carried over. */
function attrsExcept(tag: string, drop: string[] = []): string {
  let out = '';
  for (const m of tag.matchAll(/\s([\w:]+)\s*=\s*("[^"]*"|'[^']*')/g)) {
    if (!m[1].includes(':') && m[1] !== 'xmlns' && !drop.includes(m[1])) out += ` ${m[1]}=${m[2]}`;
  }
  return out;
}

/** Some writers prefix every element (<x:row>), some use the Strict namespace.
 *  Normalise both, so everything below can assume one spelling. */
function normalise(xml: string): string {
  const prefix = xml.slice(0, 4000).match(/<(\w+):(?:worksheet|styleSheet|sst|workbook|table)\b/)?.[1];
  if (prefix) {
    xml = xml.replace(new RegExp(`<(/?)${prefix}:`, 'g'), '<$1').replace(`xmlns:${prefix}=`, 'xmlns=');
  }
  if (xml.slice(0, 4000).includes('purl.oclc.org')) {
    xml = xml
      .replace(/http:\/\/purl\.oclc\.org\/ooxml\/spreadsheetml\/main/g, NS)
      .replace(/http:\/\/purl\.oclc\.org\/ooxml\/drawingml\/main/g, 'http://schemas.openxmlformats.org/drawingml/2006/main');
  }
  return xml;
}

// ---- Cell references -------------------------------------------------------

export function colToNum(letters: string): number {
  let n = 0;
  for (let i = 0; i < letters.length; i++) n = n * 26 + letters.charCodeAt(i) - 64;
  return n - 1;
}
const colNames: string[] = [];
export function numToCol(n: number): string {
  if (colNames[n]) return colNames[n];
  let s = '';
  for (let i = n + 1; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s;
  return (colNames[n] = s);
}

interface Range {
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}
const MAX_ROW = 1048576;
const MAX_COL = 16383;
function parseRange(ref: string): Range | null {
  const m = ref.replace(/\$/g, '').match(/^([A-Z]+)?(\d+)?(?::([A-Z]+)?(\d+)?)?$/);
  if (!m) return null;
  const single = !ref.includes(':');
  const c1 = m[1] ? colToNum(m[1]) : 0;
  const r1 = m[2] ? Number(m[2]) : 1;
  return {
    c1,
    r1,
    c2: single ? c1 : m[3] ? colToNum(m[3]) : MAX_COL,
    r2: single ? r1 : m[4] ? Number(m[4]) : MAX_ROW,
  };
}
const rangeRef = (r: Range): string => {
  const a = `${numToCol(r.c1)}${r.r1}`;
  const b = `${numToCol(r.c2)}${r.r2}`;
  return a === b ? a : `${a}:${b}`;
};

// ---- Reading a source package ----------------------------------------------

const dec = new TextDecoder();

/** Is this an OOXML workbook whose formatting we can read? (Not .xls, .xlsb, .csv.) */
export function isStyledWorkbook(bytes: Uint8Array): boolean {
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return false;
  let found = false;
  try {
    // Listing names only: the filter declines every entry, so nothing inflates.
    unzipSync(bytes, {
      filter: (f) => {
        if (/^xl\/workbook\d*\.xml$/i.test(f.name)) found = true;
        return false;
      },
    });
  } catch {
    return false;
  }
  return found;
}

interface RowRef {
  tag: string;
  from: number; // body offsets into the sheet XML
  to: number;
}

interface TableSrc {
  xml: string;
  name: string;
  range: Range;
  totals: number;
}

interface SheetSrc {
  xml: string;
  head: string; // before <sheetData>
  tail: string; // after </sheetData>
  rows: Map<number, RowRef>;
  tables: TableSrc[];
}

class Source {
  private files: Record<string, Uint8Array>;
  private sheets = new Map<string, SheetSrc>();
  private paths = new Map<string, string>();
  private strings: string[] | null = null;
  private stringsPath = '';
  styles = DEFAULT_STYLES;
  theme = '';
  date1904 = false;

  constructor(
    bytes: Uint8Array,
    readonly fileName: string,
  ) {
    this.files = unzipSync(bytes, {
      filter: (f) => /\.(xml|rels)$/i.test(f.name) && !/\/(pivot\w*|drawings|charts|externalLinks|customXml)\//i.test(f.name),
    });
    const wbPath = Object.keys(this.files).find((n) => /^xl\/workbook\d*\.xml$/i.test(n));
    if (!wbPath) throw new Error(`"${fileName}" is not a workbook whose formatting can be read.`);
    const wb = normalise(this.text(wbPath));
    this.date1904 = /^(1|true)$/.test(attr(openTag(element(wb, 'workbookPr')), 'date1904') ?? '');
    const targets = new Map<string, string>();
    for (const rel of this.rels(wbPath)) {
      targets.set(rel.id, rel.path);
      if (rel.type === 'styles' && this.files[rel.path]) this.styles = normalise(this.text(rel.path));
      if (rel.type === 'theme' && this.files[rel.path]) this.theme = normalise(this.text(rel.path));
      if (rel.type === 'sharedStrings') this.stringsPath = rel.path;
    }
    for (const m of wb.matchAll(/<sheet\s[^>]*>/g)) {
      const path = targets.get(m[0].match(/\s\w+:id\s*=\s*["']([^"']*)/)?.[1] ?? '');
      if (path) this.paths.set(unescXml(attr(m[0], 'name') ?? ''), path);
    }
  }

  private text(path: string): string {
    return this.files[path] ? dec.decode(this.files[path]) : '';
  }

  private rels(part: string): { id: string; type: string; path: string }[] {
    const slash = part.lastIndexOf('/') + 1;
    const dir = part.slice(0, slash);
    const xml = this.text(`${dir}_rels/${part.slice(slash)}.rels`);
    return [...xml.matchAll(/<(?:\w+:)?Relationship\s[^>]*>/g)].map((m) => {
      const target = attr(m[0], 'Target') ?? '';
      const segs: string[] = [];
      for (const s of (target.startsWith('/') ? target : dir + target).split('/')) {
        if (s === '..') segs.pop();
        else if (s && s !== '.') segs.push(s);
      }
      return { id: attr(m[0], 'Id') ?? '', type: (attr(m[0], 'Type') ?? '').replace(/.*\//, ''), path: segs.join('/') };
    });
  }

  /** Content of each <si>, raw: rich-text runs inside a cell survive as they are. */
  string(i: number): string {
    if (!this.strings) {
      const xml = normalise(this.text(this.stringsPath));
      this.strings = [];
      for (const m of xml.matchAll(/<si(?:\s[^>]*)?(?:\/>|>([\s\S]*?)<\/si>)/g)) this.strings.push(m[1] ?? '');
    }
    return this.strings[i] ?? '';
  }

  sheet(name: string): SheetSrc {
    const hit = this.sheets.get(name);
    if (hit) return hit;
    const path = this.paths.get(name);
    if (!path) throw new Error(`Sheet "${name}" was not found in "${this.fileName}".`);
    const xml = normalise(this.text(path));
    const rows = new Map<number, RowRef>();
    const open = xml.search(/<sheetData[\s/>]/);
    let head = '';
    let tail = '';
    if (open !== -1) {
      head = xml.slice(0, open);
      const bodyAt = xml.indexOf('>', open) + 1;
      const empty = xml[bodyAt - 2] === '/';
      const end = empty ? bodyAt : xml.indexOf('</sheetData>', bodyAt);
      // Saved per-user views repeat the filter and page elements; not ours to read.
      tail = xml.slice(end).replace(/<customSheetViews>[\s\S]*?<\/customSheetViews>/, '');
      const re = /<row(?=[\s/>])[^>]*>/g;
      re.lastIndex = bodyAt;
      let num = 0;
      for (let m = empty ? null : re.exec(xml); m && m.index < end; m = re.exec(xml)) {
        num = Number(attr(m[0], 'r')) || num + 1; // `r` is optional in the spec
        const from = re.lastIndex;
        const to = m[0].endsWith('/>') ? from : xml.indexOf('</row>', from);
        rows.set(num, { tag: m[0], from, to });
        re.lastIndex = to;
      }
    }
    const tables: TableSrc[] = [];
    for (const rel of this.rels(path)) {
      if (rel.type !== 'table') continue;
      const t = normalise(this.text(rel.path));
      const tag = openTag(element(t, 'table'));
      const range = parseRange(attr(tag, 'ref') ?? '');
      if (!range || attr(tag, 'headerRowCount') === '0') continue;
      tables.push({
        xml: t,
        name: unescXml(attr(tag, 'displayName') ?? attr(tag, 'name') ?? 'Table1'),
        range,
        totals: Number(attr(tag, 'totalsRowCount')) || 0,
      });
    }
    const src = { xml, head, tail, rows, tables };
    this.sheets.set(name, src);
    return src;
  }
}

// ---- Styles ----------------------------------------------------------------

/** How one source's style indexes and colours translate into the output's. */
interface StyleMap {
  xf(i: number): number;
  dxf(i: number): number;
  /** Rewrites colours that only mean something against the source's own theme. */
  colour(xml: string): string;
}
interface Styles {
  xml: string;
  theme: string;
  maps: Map<Source, StyleMap>;
  /** Style index for an otherwise unstyled cell showing this built-in format. */
  plain(numFmtId: number): number;
}

const SECTIONS = ['numFmts', 'fonts', 'fills', 'borders', 'cellStyleXfs', 'cellXfs', 'cellStyles', 'dxfs', 'tableStyles', 'colors', 'extLst'];

function setSection(xml: string, tag: string, items: string[]): string {
  const next = `<${tag} count="${items.length}">${items.join('')}</${tag}>`;
  const cur = element(xml, tag);
  if (cur) return xml.replace(cur, () => next);
  if (!items.length) return xml;
  for (const later of SECTIONS.slice(SECTIONS.indexOf(tag) + 1)) {
    const at = xml.search(new RegExp(`<${later}(?=[\\s/>])`));
    if (at !== -1) return xml.slice(0, at) + next + xml.slice(at);
  }
  return xml.replace(/<\/styleSheet>/, () => `${next}</styleSheet>`);
}

/** Theme palette in the order the `theme="n"` attribute counts it. */
function themeColours(theme: string): string[] {
  const scheme = theme.match(/<(?:\w+:)?clrScheme[\s\S]*?<\/(?:\w+:)?clrScheme>/)?.[0] ?? '';
  return ['lt1', 'dk1', 'lt2', 'dk2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink'].map((n) => {
    const slot = scheme.match(new RegExp(`<(?:\\w+:)?${n}>([\\s\\S]*?)</(?:\\w+:)?${n}>`))?.[1] ?? '';
    return slot.match(/lastClr="([0-9A-Fa-f]{6})"/)?.[1] ?? slot.match(/srgbClr val="([0-9A-Fa-f]{6})"/)?.[1] ?? '';
  });
}
const palette = (s: Source): string[] =>
  elements(element(s.styles, 'indexedColors'), 'rgbColor').map((c) => attr(c, 'rgb') ?? '');

const same = (i: number): number => i;

const plainXf = (id: number): string => `<xf numFmtId="${id}" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>`;

/** An untouched style sheet, extended only if a plain date needs a format. */
function copiedStyles(css: string, theme: string, maps: Map<Source, StyleMap>): Styles {
  const xfs = elements(inner(element(css, 'cellXfs')), 'xf');
  const added = new Map<number, number>();
  return {
    theme,
    maps,
    plain: (id) => {
      let i = added.get(id);
      if (i === undefined) added.set(id, (i = xfs.push(plainXf(id)) - 1));
      return i;
    },
    get xml() {
      return added.size ? setSection(css, 'cellXfs', xfs) : css;
    },
  };
}

/**
 * One style sheet serving every source. A single source is copied untouched.
 * With several, the first is kept as it is and the others' fonts, fills, borders
 * and formats are appended (once each — monthly files usually share them all).
 */
function mergeStyles(sources: Source[]): Styles {
  const maps = new Map<Source, StyleMap>();
  if (!sources.length) return copiedStyles(DEFAULT_STYLES, '', maps);
  const [base, ...rest] = sources;
  maps.set(base, { xf: same, dxf: same, colour: (x) => x });
  if (!rest.length) return copiedStyles(base.styles, base.theme, maps);

  const pool = (section: string, item: string) => {
    const items = elements(inner(element(base.styles, section)), item);
    const seen = new Map<string, number>();
    items.forEach((x, i) => seen.has(x) || seen.set(x, i));
    const add = (x: string): number => {
      let i = seen.get(x);
      if (i === undefined) {
        i = items.push(x) - 1;
        seen.set(x, i);
      }
      return i;
    };
    return { items, add };
  };
  const fonts = pool('fonts', 'font');
  const fills = pool('fills', 'fill');
  const borders = pool('borders', 'border');
  const xfs = pool('cellXfs', 'xf');
  const dxfs = pool('dxfs', 'dxf');
  const numFmts = pool('numFmts', 'numFmt');
  const fmtIds = new Map<string, number>();
  let nextFmt = 200;
  for (const f of numFmts.items) {
    const id = Number(attr(f, 'numFmtId'));
    fmtIds.set(attr(f, 'formatCode') ?? '', id);
    nextFmt = Math.max(nextFmt, id + 1);
  }

  const baseColours = themeColours(base.theme).join();
  const basePalette = palette(base).join();

  for (const src of rest) {
    const colours = themeColours(src.theme);
    const indexed = palette(src);
    const ownTheme = colours.join() !== baseColours && colours.some(Boolean);
    const ownPalette = indexed.length > 0 && indexed.join() !== basePalette;
    const colour = (xml: string): string => {
      if (ownTheme) {
        xml = xml
          .replace(/<scheme\s[^>]*\/>/g, '')
          .replace(/(\s)theme="(\d+)"/g, (all, sp, i) => (colours[+i] ? `${sp}rgb="FF${colours[+i]}"` : all));
      }
      if (ownPalette) {
        xml = xml.replace(/(\s)indexed="(\d+)"/g, (all, sp, i) => (indexed[+i] ? `${sp}rgb="${indexed[+i]}"` : all));
      }
      return xml;
    };
    const tidy = (xml: string): string => colour(xml.replace(/<extLst>[\s\S]*?<\/extLst>/g, ''));
    const lazily = (section: string, item: string, add: (x: string) => number) => {
      const own = elements(inner(element(src.styles, section)), item);
      const done: number[] = [];
      return (i: number): number => (own[i] === undefined ? 0 : (done[i] ??= add(tidy(own[i]))));
    };
    const font = lazily('fonts', 'font', fonts.add);
    const fill = lazily('fills', 'fill', fills.add);
    const border = lazily('borders', 'border', borders.add);

    const ownFmts = new Map<string, string>();
    for (const f of elements(inner(element(src.styles, 'numFmts')), 'numFmt')) {
      ownFmts.set(attr(f, 'numFmtId') ?? '', attr(f, 'formatCode') ?? '');
    }
    const numFmt = (id: string): string => {
      const code = ownFmts.get(id);
      if (code === undefined) return id; // built in, means the same everywhere
      let out = fmtIds.get(code);
      if (out === undefined) {
        out = nextFmt++;
        fmtIds.set(code, out);
        numFmts.add(`<numFmt numFmtId="${out}" formatCode="${code.replace(/"/g, '&quot;')}"/>`);
      }
      return String(out);
    };

    const ownXfs = elements(inner(element(src.styles, 'cellXfs')), 'xf');
    const xfDone: number[] = [];
    maps.set(src, {
      colour,
      dxf: lazily('dxfs', 'dxf', dxfs.add),
      xf: (i) => {
        const el = ownXfs[i];
        if (el === undefined) return 0;
        if (xfDone[i] !== undefined) return xfDone[i];
        const tag = openTag(el);
        const id = (n: string): number => Number(attr(tag, n)) || 0;
        // A cell xf already holds its resolved font/fill/etc.; the named style it
        // was based on belongs to the other workbook, so point it at Normal and
        // say explicitly that every part applies.
        const keep = ['quotePrefix', 'pivotButton'].map((n) => (attr(tag, n) ? ` ${n}="${attr(tag, n)}"` : '')).join('');
        const head =
          `<xf numFmtId="${numFmt(attr(tag, 'numFmtId') ?? '0')}" fontId="${font(id('fontId'))}" fillId="${fill(id('fillId'))}"` +
          ` borderId="${border(id('borderId'))}" xfId="0"${keep} applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1" applyProtection="1"`;
        const body = element(inner(el), 'alignment') + element(inner(el), 'protection');
        return (xfDone[i] = xfs.add(body ? `${head}>${body}</xf>` : `${head}/>`));
      },
    });
  }

  const styles: Styles = {
    theme: base.theme,
    maps,
    plain: (id) => xfs.add(plainXf(id)),
    // Read last: copying cells is what fills the pools.
    get xml() {
      let xml = base.styles;
      const lists: [string, string[]][] = [
        ['numFmts', numFmts.items],
        ['fonts', fonts.items],
        ['fills', fills.items],
        ['borders', borders.items],
        ['cellXfs', xfs.items],
        ['dxfs', dxfs.items],
      ];
      for (const [tag, items] of lists) xml = setSection(xml, tag, items);
      return xml;
    },
  };
  return styles;
}

// ---- Where things land -----------------------------------------------------

/** Source rows kept, ascending, landing on consecutive output rows from `base`. */
class RowMap {
  constructor(
    private kept: number[] | null, // null = every row, where it already is
    private base: number,
  ) {}

  private lowerBound(r: number): number {
    let lo = 0;
    let hi = this.kept!.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.kept![mid] < r) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
  /** Output rows holding whatever survives of source rows r1..r2. Order is
   *  preserved and output is gapless, so a run of rows always maps to a run. */
  span(r1: number, r2: number): [number, number] | null {
    if (!this.kept) return [r1, r2];
    const a = this.lowerBound(r1);
    const b = this.lowerBound(r2 + 1) - 1;
    return a <= b ? [this.base + a, this.base + b] : null;
  }
  /** As span(), but only if every one of the rows survives. */
  exact(r1: number, r2: number): [number, number] | null {
    const s = this.span(r1, r2);
    return s && s[1] - s[0] === r2 - r1 ? s : null;
  }
}

type ColMap = (c: number) => number; // -1 = not in the output

/** Output columns for c1..c2, provided they all move by the same distance. */
function colSpan(map: ColMap, c1: number, c2: number, whole: boolean): [number, number] | null {
  let first = -1;
  let last = -1;
  let shift: number | null = null;
  for (let c = c1; c <= c2; c++) {
    const o = map(c);
    if (o === -1) {
      if (whole) return null;
      continue;
    }
    if (shift === null) {
      shift = o - c;
      first = o;
    } else if (o - c !== shift) return null;
    last = o;
  }
  return shift === null ? null : [first, last];
}

/**
 * Re-aim a conditional-formatting formula at the rows' new positions. Relative
 * references are written as seen from the rule's top-left cell, so they move
 * with it; absolute ones follow the row they name. Null = cannot be re-aimed
 * (another sheet, a dropped row), in which case the rule is left out rather
 * than left pointing at the wrong cells.
 */
export function shiftFormula(
  formula: string,
  rowShift: number,
  rows: { span(a: number, b: number): [number, number] | null },
  cols: ColMap,
): string | null {
  let ok = true;
  const col = (c: string): string => {
    const o = cols(colToNum(c));
    if (o === -1) ok = false;
    return numToCol(Math.max(0, o));
  };
  const absRow = (from: number, to: number, end: 0 | 1): number => {
    const s = rows.span(from, to);
    if (!s) ok = false;
    return s ? s[end] : 1;
  };
  const relRow = (r: number): number => {
    if (r + rowShift < 1) ok = false;
    return r + rowShift;
  };
  const out = formula
    .split(/("(?:[^"]|"")*")/)
    .map((part, i) => {
      if (i % 2) return part; // a quoted string, not a reference
      if (/[![\]]/.test(part)) {
        ok = false;
        return part;
      }
      return part.replace(
        /(?<![\w.$])(\$?)([A-Z]{1,3})(\$?)(\d+)(?::(\$?)([A-Z]{1,3})(\$?)(\d+))?(?![\w.(])|(?<![\w.$])(\$?)([A-Z]{1,3}):(\$?)([A-Z]{1,3})(?![\w.(])/g,
        (_, d1, c1, e1, r1, d2, c2, e2, r2, w1, wc1, w2, wc2) => {
          if (wc1) return `${w1}${col(wc1)}:${w2}${col(wc2)}`;
          const a = Number(r1);
          if (!c2) return `${d1}${col(c1)}${e1}${e1 ? absRow(a, a, 0) : relRow(a)}`;
          const b = Number(r2);
          return (
            `${d1}${col(c1)}${e1}${e1 ? absRow(a, e2 ? b : MAX_ROW, 0) : relRow(a)}:` +
            `${d2}${col(c2)}${e2}${e2 ? absRow(e1 ? a : 1, b, 1) : relRow(b)}`
          );
        },
      );
    })
    .join('');
  return ok ? out : null;
}

function mapConditionalFormats(sheet: SheetSrc, rows: RowMap, cols: ColMap, style: StyleMap, priorityBase: number): string {
  let out = '';
  for (const cf of elements(sheet.tail, 'conditionalFormatting')) {
    const ranges = (attr(openTag(cf), 'sqref') ?? '').split(/\s+/).map(parseRange).filter((r): r is Range => r !== null);
    const mapped = ranges.map((r) => {
      const rs = rows.span(r.r1, r.r2);
      const cs = colSpan(cols, r.c1, r.c2, false);
      return rs && cs ? { r1: rs[0], r2: rs[1], c1: cs[0], c2: cs[1] } : null;
    });
    const live = mapped.filter((r): r is Range => r !== null);
    if (!live.length) continue;
    const src = ranges[mapped.indexOf(live[0])];
    // With several ranges, only a top-left first range anchors unambiguously.
    const anchored = ranges.every((r) => r.r1 >= src.r1 && r.c1 >= src.c1);
    let rules = '';
    for (const rule of elements(inner(cf), 'cfRule')) {
      if (/<cfvo[^>]*type="formula"/.test(rule)) continue;
      let ok = true;
      const body = inner(rule)
        .replace(/<extLst>[\s\S]*?<\/extLst>/g, '')
        .replace(/<formula>([\s\S]*?)<\/formula>/g, (_, raw) => {
          const f = unescXml(raw);
          const moved = shiftFormula(f, live[0].r1 - src.r1, rows, cols);
          if (moved === null || (!anchored && /\$?[A-Z]{1,3}\$?\d/.test(f))) ok = false;
          return `<formula>${escXml(moved ?? '')}</formula>`;
        });
      if (!ok) continue;
      const tag = openTag(rule);
      const dxf = attr(tag, 'dxfId');
      rules +=
        `<cfRule${attrsExcept(tag, ['dxfId', 'priority'])}${dxf === undefined ? '' : ` dxfId="${style.dxf(Number(dxf))}"`}` +
        ` priority="${priorityBase + (Number(attr(tag, 'priority')) || 1)}">${style.colour(body)}</cfRule>`;
    }
    if (rules) out += `<conditionalFormatting sqref="${live.map(rangeRef).join(' ')}">${rules}</conditionalFormatting>`;
  }
  return out;
}

function mapMerges(sheet: SheetSrc, rows: RowMap, cols: ColMap): string[] {
  const out: string[] = [];
  for (const m of elements(sheet.tail, 'mergeCell')) {
    const r = parseRange(attr(m, 'ref') ?? '');
    const rs = r && rows.exact(r.r1, r.r2);
    const cs = r && rs && colSpan(cols, r.c1, r.c2, true);
    if (rs && cs) out.push(`<mergeCell ref="${rangeRef({ r1: rs[0], r2: rs[1], c1: cs[0], c2: cs[1] })}"/>`);
  }
  return out;
}

// ---- Writing cells ---------------------------------------------------------

/** Shared strings of one output workbook: only what its cells use. */
class Strings {
  private index = new Map<string, number>();
  private items: string[] = [];
  private uses = 0;
  add(si: string): number {
    this.uses++;
    let i = this.index.get(si);
    if (i === undefined) {
      i = this.items.push(si) - 1;
      this.index.set(si, i);
    }
    return i;
  }
  xml(): string {
    return `${DECL}<sst xmlns="${NS}" count="${this.uses}" uniqueCount="${this.items.length}">${this.items.map((s) => `<si>${s}</si>`).join('')}</sst>`;
  }
}

function valueCell(ref: string, s: number, v: CellValue | undefined, strings: Strings): string {
  const style = s ? ` s="${s}"` : '';
  if (v === null || v === undefined || v === '') return s ? `<c r="${ref}"${style}/>` : '';
  if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}"${style}><v>${v}</v></c>`;
  if (typeof v === 'boolean') return `<c r="${ref}"${style} t="b"><v>${v ? 1 : 0}</v></c>`;
  if (isError(v) && errorCode(String(v)) !== undefined) return `<c r="${ref}"${style} t="e"><v>${v}</v></c>`;
  return `<c r="${ref}"${style} t="s"><v>${strings.add(`<t xml:space="preserve">${escXml(String(v))}</t>`)}</v></c>`;
}

/** A value with no original cell behind it: dates still need a date format. */
function plainCell(ref: string, v: CellValue | undefined, strings: Strings, styles: Styles): string {
  const d = isoToSerial(v);
  return d ? `<c r="${ref}" s="${styles.plain(d.hasTime ? DATETIME_FMT_ID : DATE_FMT_ID)}"><v>${d.serial}</v></c>` : valueCell(ref, 0, v, strings);
}

interface Cell {
  col: number;
  s: number;
  t: string;
  body: string;
}
function* cellsOf(sheet: SheetSrc, row: RowRef): Generator<Cell> {
  let col = -1;
  for (const m of sheet.xml.slice(row.from, row.to).matchAll(/<c(?=[\s/>])([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const r = m[1].match(/\sr="([A-Z]+)/)?.[1];
    col = r ? colToNum(r) : col + 1;
    yield { col, s: Number(m[1].match(/\ss="(\d+)"/)?.[1] ?? 0), t: m[1].match(/\st="(\w+)"/)?.[1] ?? 'n', body: m[2] ?? '' };
  }
}

/** The rich-text content of a string cell, or null if the cell is not text. */
function cellString(src: Source, cell: Cell): string | null {
  if (cell.t === 'inlineStr') return inner(element(cell.body, 'is'));
  if (cell.t !== 's' && cell.t !== 'str') return null;
  const v = inner(element(cell.body, 'v'));
  return cell.t === 's' ? src.string(Number(v)) : v && `<t xml:space="preserve">${v}</t>`;
}

/** Copy one cell to a new address. Formulas become their last value: their
 *  references would point at rows that have moved or gone to another file. */
function copyCell(src: Source, cell: Cell, ref: string, style: StyleMap, strings: Strings): string {
  const s = style.xf(cell.s);
  const text = cellString(src, cell);
  if (text !== null) {
    if (!text) return valueCell(ref, s, null, strings);
    const si = style.colour(text.replace(/<phoneticPr[^>]*\/>/g, ''));
    return `<c r="${ref}"${s ? ` s="${s}"` : ''} t="s"><v>${strings.add(si)}</v></c>`;
  }
  const v = element(cell.body, 'v');
  if (!v) return valueCell(ref, s, null, strings);
  return `<c r="${ref}"${s ? ` s="${s}"` : ''}${cell.t === 'n' ? '' : ` t="${cell.t}"`}>${v}</c>`;
}

function rowOpen(row: RowRef | undefined, num: number, style: StyleMap, unhide: boolean): string {
  if (!row) return `<row r="${num}">`;
  const s = attr(row.tag, 's');
  const drop = ['r', 's', 'spans', ...(unhide ? ['hidden'] : [])];
  return `<row r="${num}"${attrsExcept(row.tag, drop)}${s ? ` s="${style.xf(Number(s))}"` : ''}>`;
}

// ---- Sheet-level layout ----------------------------------------------------

interface ColDef {
  min: number;
  max: number;
  tag: string;
}
const colDefs = (sheet: SheetSrc): ColDef[] =>
  (element(sheet.head, 'cols').match(/<col\s[^>]*>/g) ?? []).map((tag) => ({
    min: Number(attr(tag, 'min')) - 1,
    max: Number(attr(tag, 'max')) - 1,
    tag,
  }));

function colXml(def: ColDef, min: number, max: number, style: StyleMap): string {
  const s = attr(def.tag, 'style');
  return `<col min="${min + 1}" max="${max + 1}"${attrsExcept(def.tag, ['min', 'max', 'style'])}${s ? ` style="${style.xf(Number(s))}"` : ''}/>`;
}

function sheetPr(sheet: SheetSrc, style: StyleMap): string {
  const pr = inner(element(sheet.head, 'sheetPr'));
  const kids = ['tabColor', 'outlinePr', 'pageSetUpPr'].map((t) => element(pr, t)).join('');
  return kids ? `<sheetPr>${style.colour(kids)}</sheetPr>` : '';
}

/** Gridlines, zoom and frozen panes; not the selection or scroll position. */
function sheetView(sheet: SheetSrc, freeze?: { rows: number; addCols: number }): string {
  const view = element(element(sheet.head, 'sheetViews'), 'sheetView');
  if (!view) return '';
  const tag = attrsExcept(openTag(view), ['tabSelected', 'topLeftCell', 'workbookViewId', 'view']);
  const pane = openTag(element(view, 'pane'));
  let paneXml = '';
  if (/frozen/i.test(attr(pane, 'state') ?? '')) {
    const x0 = Number(attr(pane, 'xSplit')) || 0;
    const x = x0 && freeze ? x0 + freeze.addCols : x0;
    const y0 = Number(attr(pane, 'ySplit')) || 0;
    const y = y0 && freeze ? freeze.rows : y0;
    const which = x && y ? 'bottomRight' : x ? 'topRight' : 'bottomLeft';
    if (x || y) {
      paneXml =
        `<pane${x ? ` xSplit="${x}"` : ''}${y ? ` ySplit="${y}"` : ''} topLeftCell="${numToCol(x)}${y + 1}" activePane="${which}" state="frozen"/>` +
        `<selection pane="${which}"/>`;
    }
  }
  return `<sheetViews><sheetView${tag} workbookViewId="0"${paneXml ? `>${paneXml}</sheetView>` : '/>'}</sheetViews>`;
}

const formatPr = (sheet: SheetSrc): string => {
  const el = element(sheet.head, 'sheetFormatPr');
  return el ? `<sheetFormatPr${attrsExcept(openTag(el))}/>` : '';
};

const pageLayout = (sheet: SheetSrc): string =>
  ['printOptions', 'pageMargins', 'pageSetup'].map((t) => {
    const el = element(sheet.tail, t);
    return el ? `<${t}${attrsExcept(openTag(el))}/>` : '';
  }).join('') + element(sheet.tail, 'headerFooter').replace(/^<headerFooter[^>]*>/, (t) => `<headerFooter${attrsExcept(t)}${t.endsWith('/>') ? '/' : ''}>`);

// ---- Assembling one workbook -----------------------------------------------

interface TableOut {
  name: string;
  ref: string;
  columns: string[]; // escaped for an attribute
  styleInfo: string;
  filter: string;
}
interface SheetOut {
  name: string;
  xml: string; // worksheet children, in schema order
  tables: TableOut[];
}

const assemble = (p: {
  pr?: string;
  view?: string;
  format?: string;
  cols?: string;
  rows: string[];
  filter?: string;
  merges?: string[];
  cf?: string;
  page?: string;
}): string =>
  (p.pr ?? '') +
  (p.view ?? '') +
  (p.format ?? '') +
  (p.cols ? `<cols>${p.cols}</cols>` : '') +
  `<sheetData>${p.rows.join('')}</sheetData>` +
  (p.filter ?? '') +
  (p.merges?.length ? `<mergeCells count="${p.merges.length}">${p.merges.join('')}</mergeCells>` : '') +
  (p.cf ?? '') +
  (p.page ?? '');

const isFiltered = (sheet: SheetSrc): boolean =>
  /<filterColumn\b/.test(element(sheet.tail, 'autoFilter')) || sheet.tables.some((t) => /<filterColumn\b/.test(t.xml));

const remapFilter = (el: string, style: StyleMap): string =>
  inner(el)
    .replace(/<extLst>[\s\S]*?<\/extLst>/g, '')
    .replace(/<sortState[\s\S]*?(?:<\/sortState>|\/>)/g, '')
    .replace(/\sdxfId="(\d+)"/g, (_, i) => ` dxfId="${style.dxf(Number(i))}"`);

function buildSheet(plan: Extract<SheetPlan, { kind: 'sheet' }>, src: Source, style: StyleMap, strings: Strings): SheetOut {
  const sheet = src.sheet(plan.sheetName);
  const whole = plan.rowNums === null;
  // Rows above and including the header stay where they are: a letterhead or a
  // two-line heading is part of how the sheet looks, and frozen panes count on it.
  const lead = Array.from({ length: plan.headerRow }, (_, i) => i + 1);
  const rowMap = new RowMap(whole ? null : [...lead, ...plan.rowNums!], 1);
  const keep = plan.cols && new Map(plan.cols.map((c, i) => [c, i]));
  const cols: ColMap = keep
    ? // Columns left of the data (an empty margin) stay put.
      (c) => (keep.has(c) ? keep.get(c)! + plan.firstCol : c < plan.firstCol ? c : -1)
    : (c) => c;

  // Rows hidden by a filter must reappear once the filter's criteria are gone;
  // a split file with invisible rows would be a trap.
  const unhide = !whole && isFiltered(sheet);
  const rows: string[] = [];
  const emit = (from: number, to: number, edits?: Map<number, CellValue>): void => {
    const row = sheet.rows.get(from);
    if (!row) return;
    let out = rowOpen(row, to, style, unhide);
    for (const cell of cellsOf(sheet, row)) {
      const c = cols(cell.col);
      if (c === -1) continue;
      const ref = `${numToCol(c)}${to}`;
      out += edits?.has(cell.col)
        ? valueCell(ref, style.xf(cell.s), edits.get(cell.col), strings)
        : copyCell(src, cell, ref, style, strings);
    }
    rows.push(`${out}</row>`);
  };
  if (whole) {
    for (const r of [...sheet.rows.keys()].sort((a, b) => a - b)) emit(r, r);
  } else {
    for (const r of lead) emit(r, r);
    plan.rowNums!.forEach((r, i) => emit(r, plan.headerRow + 1 + i, plan.edits?.[i]));
  }

  const tables: TableOut[] = [];
  for (const t of sheet.tables) {
    const { r1, r2, c1, c2 } = t.range;
    const head = rowMap.exact(r1, r1);
    const body = rowMap.span(r1 + 1, r2 - t.totals);
    const out: number[] = [];
    for (let c = c1; c <= c2; c++) if (cols(c) !== -1) out.push(c);
    if (!head || !body || !out.length) continue;
    const names = [...t.xml.matchAll(/<tableColumn\s[^>]*>/g)].map((m) => attr(m[0], 'name') ?? '');
    const filter = element(t.xml, 'autoFilter');
    tables.push({
      name: t.name,
      ref: rangeRef({ r1: head[0], r2: body[1], c1: cols(out[0]), c2: cols(out[out.length - 1]) }),
      columns: out.map((c) => names[c - c1]),
      styleInfo: element(t.xml, 'tableStyleInfo'),
      filter: filter ? (whole ? remapFilter(filter, style) : '') : '-',
    });
  }

  let filter = '';
  const af = element(sheet.tail, 'autoFilter');
  const afRange = parseRange(attr(openTag(af), 'ref') ?? '');
  if (af && afRange) {
    const rs = rowMap.span(afRange.r1, afRange.r2);
    const cs = colSpan(cols, afRange.c1, afRange.c2, false);
    if (rs && cs && rowMap.exact(afRange.r1, afRange.r1)) {
      const ref = rangeRef({ r1: rs[0], r2: rs[1], c1: cs[0], c2: cs[1] });
      const criteria = whole ? remapFilter(af, style) : '';
      filter = criteria ? `<autoFilter ref="${ref}">${criteria}</autoFilter>` : `<autoFilter ref="${ref}"/>`;
    }
  }

  let colsXml = '';
  for (const def of colDefs(sheet)) {
    if (!keep) colsXml += colXml(def, def.min, def.max, style);
    else for (let c = def.min; c <= Math.min(def.max, MAX_COL); c++) if (cols(c) !== -1) colsXml += colXml(def, cols(c), cols(c), style);
  }

  return {
    name: plan.name,
    tables,
    xml: assemble({
      pr: sheetPr(sheet, style),
      view: sheetView(sheet),
      format: formatPr(sheet),
      cols: colsXml,
      rows,
      filter,
      merges: mapMerges(sheet, rowMap, cols),
      cf: mapConditionalFormats(sheet, rowMap, cols, style, 0),
      page: pageLayout(sheet),
    }),
  };
}

function buildStack(
  plan: Extract<SheetPlan, { kind: 'stack' }>,
  open: (f: File) => Source,
  styles: Styles,
  strings: Strings,
): SheetOut {
  const add = plan.lead.length;
  const width = plan.headers.length + add;
  const resolved = plan.blocks.map((b) => {
    if (!b.from) return null;
    const src = open(b.from.file);
    const sheet = src.sheet(b.from.sheetName);
    return { src, sheet, style: styles.maps.get(src)!, from: b.from };
  });
  /** First block with a formatted original of output column j (0-based, past Source). */
  const ownerOf = plan.headers.map((_, j) => plan.blocks.findIndex((b, i) => resolved[i] && b.cols[j] !== -1));
  const first = resolved.findIndex((r) => r !== null);
  const lead = resolved[first]!; // a stack with no formatted block goes out as 'plain'

  // Header: each column's heading as it looks in the first file that has it.
  const headerCells = resolved.map((r) => {
    const row = r?.sheet.rows.get(r.from.headerRow);
    return new Map(r && row ? [...cellsOf(r.sheet, row)].map((c) => [c.col, c]) : []);
  });
  const headerNames: string[] = [];
  let header = '';
  if (add) {
    // Dress the Source columns like their neighbour so they do not look bolted on.
    const near = headerCells[first].get(plan.blocks[first].cols.find((c) => c !== -1) ?? -1);
    plan.lead.forEach((h, k) => (header += valueCell(`${numToCol(k)}1`, near ? lead.style.xf(near.s) : 0, h, strings)));
    headerNames.push(...plan.lead);
  }
  plan.headers.forEach((h, j) => {
    const ref = `${numToCol(j + add)}1`;
    const i = ownerOf[j];
    const cell = i === -1 ? undefined : headerCells[i].get(plan.blocks[i].cols[j]);
    const from = i === -1 ? null : resolved[i];
    if (from?.from.joined && (!cell || cellString(from.src, cell) !== h)) {
      // Named in the row above, or in both: dressed like the names beside it.
      const near = cell ?? [...headerCells[i].values()][0];
      header += valueCell(ref, near ? from.style.xf(near.s) : 0, h, strings);
      headerNames.push(escXml(h));
    } else if (cell) {
      const r = resolved[i]!;
      const text = cellString(r.src, cell);
      header += copyCell(r.src, cell, ref, r.style, strings);
      headerNames.push(text === null ? '' : elements(text.replace(/<rPh[\s\S]*?<\/rPh>/g, ''), 't').map(inner).join(''));
    } else if (i === -1) {
      header += valueCell(ref, 0, h, strings);
      headerNames.push(escXml(h));
    } else headerNames.push('');
  });
  const rows = [`${rowOpen(lead.sheet.rows.get(lead.from.headerRow), 1, lead.style, true)}${header}</row>`];

  /** Where row n of a block came from. The number has a style of its own: in that of a
   *  date column, row 5 would read as 5 January 1900. */
  const leadCells = (block: StackBlock, n: number, s: number): string[] => [
    ...block.lead.map((v, k) => valueCell(`${numToCol(k)}${next}`, s, v, strings)),
    ...(block.fileRows ? [valueCell(`${numToCol(block.lead.length)}${next}`, 0, block.fileRows[n], strings)] : []),
  ];

  let next = 2;
  let cf = '';
  const merges: string[] = [];
  plan.blocks.forEach((block: StackBlock, i) => {
    const r = resolved[i];
    if (!r) {
      for (const [n, values] of (block.rows ?? []).entries()) {
        let out = `<row r="${next}">${leadCells(block, n, 0).join('')}`;
        block.cols.forEach((c, j) => {
          if (c !== -1) out += plainCell(`${numToCol(j + add)}${next}`, values[c], strings, styles);
        });
        rows.push(`${out}</row>`);
        next++;
      }
      return;
    }
    const target = new Map<number, number>();
    block.cols.forEach((c, j) => c !== -1 && target.set(c, j + add));
    const cols: ColMap = (c) => target.get(c) ?? -1;
    const unhide = isFiltered(r.sheet);
    const nearCol = block.cols.find((c) => c !== -1);
    const isLead = i === first;
    const { headerRow, rowNums, edits } = r.from;
    const rowMap = new RowMap(isLead && next === 2 ? [headerRow, ...rowNums] : rowNums, isLead && next === 2 ? 1 : next);
    for (const [n, num] of rowNums.entries()) {
      const row = r.sheet.rows.get(num);
      const cells: [number, string][] = [];
      let near = 0;
      if (row) {
        for (const cell of cellsOf(r.sheet, row)) {
          if (cell.col === nearCol) near = r.style.xf(cell.s);
          const c = cols(cell.col);
          if (c === -1) continue;
          const ref = `${numToCol(c)}${next}`;
          const edit = edits?.[n];
          cells.push([c, edit?.has(cell.col) ? valueCell(ref, r.style.xf(cell.s), edit.get(cell.col), strings) : copyCell(r.src, cell, ref, r.style, strings)]);
        }
      }
      leadCells(block, n, near).forEach((xml, k) => cells.push([k, xml]));
      cells.sort((a, b) => a[0] - b[0]); // files may order their columns differently
      rows.push(`${rowOpen(row, next, r.style, unhide)}${cells.map((c) => c[1]).join('')}</row>`);
      next++;
    }
    cf += mapConditionalFormats(r.sheet, rowMap, cols, r.style, i * 10000);
    merges.push(...mapMerges(r.sheet, rowMap, cols));
  });

  let colsXml = plan.lead.map((_, k) => `<col min="${k + 1}" max="${k + 1}" width="${[24, 18, 13][k]}" customWidth="1"/>`).join('');
  plan.headers.forEach((_, j) => {
    const r = resolved[ownerOf[j]];
    const c = r ? plan.blocks[ownerOf[j]].cols[j] : -1;
    const def = r && colDefs(r.sheet).find((d) => c >= d.min && c <= d.max);
    if (def) colsXml += colXml(def, j + add, j + add, r.style);
  });

  // A native Table or a filter over the first sheet's data grows to cover the stack.
  const all: Range = { r1: 1, c1: 0, r2: next - 1, c2: width - 1 };
  const tables: TableOut[] = [];
  let filter = '';
  const table = lead.sheet.tables.find((t) => t.range.r1 === lead.from.headerRow);
  const unique = new Set(headerNames.map((n) => unescXml(n).toLowerCase())).size === width && !headerNames.includes('');
  if (table && unique && next > 2 && !merges.length) {
    tables.push({
      name: table.name,
      ref: rangeRef(all),
      columns: headerNames.map((n) => n.replace(/"/g, '&quot;').replace(/\r?\n/g, '_x000a_')),
      styleInfo: element(table.xml, 'tableStyleInfo'),
      filter: element(table.xml, 'autoFilter') ? '' : '-',
    });
  } else if (table || element(lead.sheet.tail, 'autoFilter')) filter = `<autoFilter ref="${rangeRef(all)}"/>`;

  return {
    name: plan.name,
    tables,
    xml: assemble({
      pr: sheetPr(lead.sheet, lead.style),
      view: sheetView(lead.sheet, { rows: 1, addCols: add }),
      format: formatPr(lead.sheet),
      cols: colsXml,
      rows,
      filter,
      merges,
      cf,
      page: pageLayout(lead.sheet),
    }),
  };
}

function buildPlain(name: string, headers: string[], body: CellValue[][], strings: Strings, styles: Styles): SheetOut {
  const rows = [headers as CellValue[], ...body].map(
    (r, i) => `<row r="${i + 1}">${r.map((v, c) => (i ? plainCell(`${numToCol(c)}${i + 1}`, v, strings, styles) : valueCell(`${numToCol(c)}1`, 0, v, strings))).join('')}</row>`,
  );
  return { name, tables: [], xml: assemble({ rows }) };
}

function writePackage(sheets: SheetOut[], styles: Styles, strings: Strings, date1904: boolean): Uint8Array {
  const parts: Record<string, string> = {};
  const types: string[] = [];
  const part = (path: string, type: string, xml: string): void => {
    parts[path] = xml;
    types.push(`<Override PartName="/${path}" ContentType="${type}"/>`);
  };
  const rel = (id: string, type: string, target: string): string =>
    `<Relationship Id="${id}" Type="${NS_R}/${type}" Target="${target}"/>`;
  const relsXml = (items: string): string => `${DECL}<Relationships xmlns="${NS_REL}">${items}</Relationships>`;

  const sheetNames = new Set<string>();
  const tableNames = new Set<string>();
  let tableId = 0;
  let wbRels = '';
  let list = '';
  sheets.forEach((s, i) => {
    const n = i + 1;
    let tableParts = '';
    let sheetRels = '';
    s.tables.forEach((t, k) => {
      const id = ++tableId;
      let name = t.name;
      for (let d = 2; tableNames.has(name.toLowerCase()); d++) name = `${t.name}_${d}`;
      tableNames.add(name.toLowerCase());
      part(
        `xl/tables/table${id}.xml`,
        `${CT}.table+xml`,
        `${DECL}<table xmlns="${NS}" id="${id}" name="${escXml(name)}" displayName="${escXml(name)}" ref="${t.ref}" totalsRowShown="0">` +
          (t.filter === '-' ? '' : `<autoFilter ref="${t.ref}">${t.filter}</autoFilter>`) +
          `<tableColumns count="${t.columns.length}">${t.columns.map((c, j) => `<tableColumn id="${j + 1}" name="${c}"/>`).join('')}</tableColumns>` +
          `${t.styleInfo}</table>`,
      );
      sheetRels += rel(`rId${k + 1}`, 'table', `../tables/table${id}.xml`);
      tableParts += `<tablePart r:id="rId${k + 1}"/>`;
    });
    if (sheetRels) parts[`xl/worksheets/_rels/sheet${n}.xml.rels`] = relsXml(sheetRels);
    part(
      `xl/worksheets/sheet${n}.xml`,
      `${CT}.worksheet+xml`,
      `${DECL}<worksheet xmlns="${NS}" xmlns:r="${NS_R}">${s.xml}` +
        `${tableParts ? `<tableParts count="${s.tables.length}">${tableParts}</tableParts>` : ''}</worksheet>`,
    );
    list += `<sheet name="${escXml(uniqueSheetName(s.name || `Sheet${n}`, sheetNames))}" sheetId="${n}" r:id="rId${n}"/>`;
    wbRels += rel(`rId${n}`, 'worksheet', `worksheets/sheet${n}.xml`);
  });

  part(
    'xl/workbook.xml',
    `${CT}.sheet.main+xml`,
    `${DECL}<workbook xmlns="${NS}" xmlns:r="${NS_R}">${date1904 ? '<workbookPr date1904="1"/>' : ''}<sheets>${list}</sheets></workbook>`,
  );
  part('xl/styles.xml', `${CT}.styles+xml`, styles.xml);
  wbRels += rel('rIdS', 'styles', 'styles.xml');
  part('xl/sharedStrings.xml', `${CT}.sharedStrings+xml`, strings.xml());
  wbRels += rel('rIdT', 'sharedStrings', 'sharedStrings.xml');
  if (styles.theme) {
    // A theme may point at a picture that is not carried over; swap in a plain fill.
    const theme = styles.theme.replace(/<a:blipFill[\s\S]*?<\/a:blipFill>/g, '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>');
    part('xl/theme/theme1.xml', 'application/vnd.openxmlformats-officedocument.theme+xml', theme);
    wbRels += rel('rIdH', 'theme', 'theme/theme1.xml');
  }
  parts['xl/_rels/workbook.xml.rels'] = relsXml(wbRels);
  parts['_rels/.rels'] = relsXml(rel('rId1', 'officeDocument', 'xl/workbook.xml'));
  parts['[Content_Types].xml'] =
    `${DECL}<Types xmlns="${NS_CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>${types.join('')}</Types>`;

  return zipSync(Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, strToU8(v)])), { level: 6 });
}

const planFiles = (p: SheetPlan): File[] =>
  p.kind === 'sheet' ? [p.file] : p.kind === 'stack' ? p.blocks.flatMap((b) => (b.from ? [b.from.file] : [])) : [];

/**
 * Build one .xlsx per entry in `books`. Files are read once however many books
 * draw on them — a split is one source and many outputs.
 */
export async function buildStyledWorkbooks(books: SheetPlan[][]): Promise<{ files: Uint8Array[]; warnings: string[] }> {
  const open = new Map<File, Source>();
  for (const file of new Set(books.flat().flatMap(planFiles))) {
    let bytes: ArrayBuffer;
    try {
      bytes = await file.arrayBuffer();
    } catch {
      throw new Error(`"${file.name}" was changed or moved since it was added. Add it again and retry.`);
    }
    open.set(file, new Source(new Uint8Array(bytes), file.name));
  }

  // Books drawing on the same files share one merged style sheet: merging a dozen
  // files' styles afresh for each of hundreds of split parts is the slow way.
  const styleCache = new Map<string, Styles>();
  const ids = new Map([...open.values()].map((s, i) => [s, i]));
  const warnings = new Set<string>();
  const files = books.map((plans) => {
    const sources = [...new Set(plans.flatMap(planFiles))].map((f) => open.get(f)!);
    const key = sources.map((s) => ids.get(s)).join();
    const styles = styleCache.get(key) ?? mergeStyles(sources);
    styleCache.set(key, styles);
    const strings = new Strings();
    const date1904 = sources[0]?.date1904 ?? false;
    for (const s of sources) {
      if (s.date1904 !== date1904) warnings.add(`"${s.fileName}" counts dates from a different start year (1904 system), so its dates may be off by four years.`);
    }
    const sheets = plans.map((plan): SheetOut => {
      if (plan.kind === 'plain') return buildPlain(plan.name, plan.headers, plan.rows, strings, styles);
      if (plan.kind === 'stack') return buildStack(plan, (f) => open.get(f)!, styles, strings);
      const src = open.get(plan.file)!;
      return buildSheet(plan, src, styles.maps.get(src)!, strings);
    });
    return writePackage(sheets, styles, strings, date1904);
  });
  return { files, warnings: [...warnings] };
}
