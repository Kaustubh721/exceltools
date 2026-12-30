// Virtualized table for previewing sheet data. Only renders the rows currently
// in view, so a 100k-row preview stays smooth. Columns auto-fit their header +
// sampled content, have a visible drag handle for manual resizing (min 40px,
// no upper cap), double-click a handle to autofit the full loaded column, and
// user widths persist for the session per column-set so re-renders keep them.
// Shared by every tool that shows tabular results.
import { isError } from '../core/errors';
import { escapeHtml } from './controls';
import { hintFromName, isMeasure } from '../core/coltype';
import { showDate } from '../core/dates';
import type { SheetData, CellValue } from '../core/types';

const ROW_HEIGHT = 28; // px, must match CSS .grid-row height
const OVERSCAN = 6; // rows rendered beyond the viewport on each side
const MIN_W = 40;
const MAX_AUTO_W = 340; // initial auto-fit cap; drag/dblclick can exceed
const MAX_FIT_W = 600; // dblclick full-content autofit cap
const CELL_FONT = '400 14px "IBM Plex Sans", system-ui, sans-serif'; // as in style.css
const HEAD_FONT = '600 13px "IBM Plex Sans", system-ui, sans-serif';
const PADDING = 26; // both sides of a cell, and its rule
const SAMPLE = 50; // rows sampled for the initial auto-fit

// Session-scoped width memory: same column set → same widths across re-renders
// (e.g. re-running a query or notebook cell). Nothing is persisted to storage.
const savedWidths = new Map<string, number[]>();

export interface DataGridOptions {
  /**
   * For tables that are read: group digits (`1643552` is not readable), give
   * amounts the same decimals so that they line up, and show dates as
   * "01 Apr 2025". Convert alone leaves it off, since its question is what the file
   * will hold. Display only — copies and exports use the raw values.
   */
  formatted?: boolean;
  /**
   * Click a column header to sort, click again to reverse, a third time to go
   * back to the original order. Everyone who has used a spreadsheet expects
   * this of a table of results. Display only, and off by default so a
   * conversion preview keeps showing the file in its own order.
   */
  sortable?: boolean;
}

/** Width in px of text as the grid draws it. Counting characters instead cut the
 *  ends off references: ten digits are much wider than ten letters. */
let ruler: CanvasRenderingContext2D | null = null;
function widthOf(text: string, font: string): number {
  ruler ??= document.createElement('canvas').getContext('2d');
  if (!ruler) return text.length * 8.4;
  ruler.font = font;
  return ruler.measureText(text).width;
}

const isBlank = (v: CellValue): boolean => v === null || v === undefined || v === '';

/** Spreadsheet-ish ordering: numbers numerically, text naturally, blanks last. */
export function compareValues(a: CellValue, b: CellValue): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b);
  // `numeric` keeps "Item 2" before "Item 10", which is what people expect.
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
}

export function createDataGrid(sheet: SheetData, opts: DataGridOptions = {}): HTMLElement {
  const container = document.createElement('div');
  container.className = 'grid';

  // Numbers sit on the right in every grid, as in Excel, so one that is still text
  // can be seen at once. A column counts as numeric only if every sampled value is a
  // number, so a reference column with the odd "N/A" is left alone.
  const numericCols = sheet.headers.map((_, ci) => {
    let seen = false;
    for (let r = 0; r < Math.min(sheet.rows.length, SAMPLE); r++) {
      const v = sheet.rows[r][ci];
      if (v === null || v === undefined || v === '' || isError(v)) continue;
      if (typeof v !== 'number') return false;
      seen = true;
    }
    return seen;
  });
  const hints = sheet.headers.map(hintFromName);
  const column = function* (ci: number): Generator<CellValue> {
    for (const r of sheet.rows) yield r[ci];
  };
  const grouped = hints.map((_, ci) => !!opts.formatted && numericCols[ci] && isMeasure(sheet.headers[ci], column(ci)));
  // Every row, not a sample: one amount in paise anywhere sets the style for all.
  const paise = grouped.map((g, ci) => g && hints[ci] === 'amount' && sheet.rows.some((r) => typeof r[ci] === 'number' && !Number.isInteger(r[ci])));
  const dateCols = sheet.headers.map((_, ci) => {
    if (!opts.formatted) return false;
    const seen = sheet.rows.slice(0, SAMPLE).map((r) => r[ci]).filter((v) => !isBlank(v) && !isError(v));
    return seen.length > 0 && seen.every((v) => showDate(v) !== null);
  });
  const textOf = (v: CellValue, ci: number): string => {
    if (v === null || v === undefined) return '';
    if (grouped[ci] && typeof v === 'number' && Number.isFinite(v)) return paise[ci] ? withPaise(v) : groupDigits(v);
    return (dateCols[ci] && showDate(v)) || String(v);
  };

  // An escape, not a raw control byte, so the separator stays visible in review.
  const sig = sheet.headers.join('\u0001');
  const fitWidth = (ci: number, rowLimit: number, cap: number): number => {
    // Room beside the name for the sort arrow and the resize handle.
    let px = widthOf(String(sheet.headers[ci]), HEAD_FONT) + 16;
    // Measure what is drawn: "16,43,552" is wider than 1643552.
    const n = Math.min(sheet.rows.length, rowLimit);
    for (let r = 0; r < n && px < cap; r++) px = Math.max(px, widthOf(textOf(sheet.rows[r][ci], ci), CELL_FONT));
    return Math.min(cap, Math.max(MIN_W, Math.ceil(px) + PADDING));
  };

  const remembered = savedWidths.get(sig);
  const widths =
    remembered && remembered.length === sheet.headers.length
      ? [...remembered]
      : sheet.headers.map((_, ci) => fitWidth(ci, SAMPLE, MAX_AUTO_W));

  const remember = () => savedWidths.set(sig, [...widths]);
  const template = () => `48px ${widths.map((w) => `${w}px`).join(' ')}`;

  // Sort order as a list of indices into sheet.rows; null means "as loaded".
  let order: number[] | null = null;
  let sortCol = -1;
  let sortDir: 1 | -1 = 1;
  const rowAt = (i: number): CellValue[] => sheet.rows[order ? order[i] : i];

  // Header (sticky, outside the scroll virtualization) with resize handles.
  const header = document.createElement('div');
  header.className = 'grid-header';
  const paintHeader = () => {
    header.innerHTML =
      `<div class="grid-cell grid-rownum">#</div>` +
      sheet.headers
        .map((h, i) => {
          const active = opts.sortable && sortCol === i;
          const arrow = active ? `<span class="grid-sort" aria-hidden="true">${sortDir === 1 ? '▲' : '▼'}</span>` : '';
          const hint = `${dateCols[i] ? ' · dates are held as 2025-04-01' : ''}${opts.sortable ? ' · click to sort' : ''}`;
          const aria = active ? ` aria-sort="${sortDir === 1 ? 'ascending' : 'descending'}"` : '';
          return (
            `<div class="grid-cell${numericCols[i] ? ' grid-num' : ''}${opts.sortable ? ' is-sortable' : ''}${active ? ' is-sorted' : ''}" data-col="${i}"` +
            ` title="${escapeHtml(h)}${hint}"${aria}>${escapeHtml(h)}${arrow}` +
            `<span class="grid-resize" data-col="${i}" title="Drag to resize · double-click to fit"><span class="grid-resize-bar"></span></span></div>`
          );
        })
        .join('');
  };
  paintHeader();
  container.appendChild(header);

  // Scroll viewport
  const viewport = document.createElement('div');
  viewport.className = 'grid-viewport';
  const spacer = document.createElement('div');
  spacer.className = 'grid-spacer';
  spacer.style.height = `${sheet.rows.length * ROW_HEIGHT}px`;
  const pool = document.createElement('div');
  pool.className = 'grid-pool';
  spacer.appendChild(pool);
  viewport.appendChild(spacer);
  container.appendChild(viewport);

  const applyTemplate = () => {
    const t = template();
    const total = 48 + widths.reduce((a, b) => a + b, 0);
    header.style.gridTemplateColumns = t;
    // width, not minWidth: a four-column result in a wide pane used to paint its
    // rules and row shading right across the empty space to the pane's edge,
    // which reads as a table with invisible columns. The grid is now exactly as
    // wide as its columns, and still scrolls horizontally when they overflow.
    header.style.width = `${total}px`;
    spacer.style.width = `${total}px`;
    pool.querySelectorAll<HTMLElement>('.grid-row').forEach((r) => (r.style.gridTemplateColumns = t));
  };

  const render = () => {
    const scrollTop = viewport.scrollTop;
    const viewH = viewport.clientHeight || 400;
    const first = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
    const last = Math.min(sheet.rows.length, Math.ceil((scrollTop + viewH) / ROW_HEIGHT) + OVERSCAN);
    const t = template();

    let html = '';
    for (let i = first; i < last; i++) {
      html +=
        `<div class="grid-row" style="top:${i * ROW_HEIGHT}px;grid-template-columns:${t}">` +
        `<div class="grid-cell grid-rownum">${i + 1}</div>` +
        rowAt(i)
          .map((c, ci) => `<div class="grid-cell${numericCols[ci] ? ' grid-num' : ''}${isError(c) ? ' is-error' : ''}">${escapeHtml(textOf(c, ci))}</div>`)
          .join('') +
        `</div>`;
    }
    pool.innerHTML = html;
  };

  // Keep the header horizontally in sync with the body scroll.
  viewport.addEventListener(
    'scroll',
    () => {
      header.style.transform = `translateX(${-viewport.scrollLeft}px)`;
      render();
    },
    { passive: true },
  );

  // Click a header to sort: ascending → descending → back to the original
  // order. Clicks on the resize handle are the other gesture and never sort.
  if (opts.sortable) {
    header.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      if (target.closest('.grid-resize')) return;
      const cell = target.closest<HTMLElement>('.grid-cell[data-col]');
      if (!cell) return;
      const col = Number(cell.dataset.col);

      if (sortCol !== col) {
        sortCol = col;
        sortDir = 1;
      } else if (sortDir === 1) {
        sortDir = -1;
      } else {
        sortCol = -1;
      }

      if (sortCol === -1) {
        order = null;
      } else {
        order = sheet.rows.map((_, i) => i).sort((ia, ib) => {
          const a = sheet.rows[ia][col];
          const b = sheet.rows[ib][col];
          const aBlank = isBlank(a);
          const bBlank = isBlank(b);
          // Blanks sink to the bottom whichever way the column is sorted —
          // they are missing data, not the smallest value.
          if (aBlank || bBlank) return aBlank && bBlank ? ia - ib : aBlank ? 1 : -1;
          const c = compareValues(a, b);
          return c !== 0 ? c * sortDir : ia - ib; // stable: ties keep file order
        });
      }
      paintHeader();
      applyTemplate();
      viewport.scrollTop = 0;
      render();
    });
  }

  // Drag-to-resize + double-click autofit on header handles.
  header.addEventListener('pointerdown', (e) => {
    const handle = (e.target as HTMLElement).closest<HTMLElement>('.grid-resize');
    if (!handle) return;
    e.preventDefault();
    const col = Number(handle.dataset.col);
    const startX = e.clientX;
    const startW = widths[col];
    handle.classList.add('dragging');
    const onMove = (ev: PointerEvent) => {
      widths[col] = Math.max(MIN_W, startW + (ev.clientX - startX));
      applyTemplate();
    };
    const onUp = () => {
      handle.classList.remove('dragging');
      remember();
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });
  header.addEventListener('dblclick', (e) => {
    const handle = (e.target as HTMLElement).closest<HTMLElement>('.grid-resize');
    if (!handle) return;
    const col = Number(handle.dataset.col);
    widths[col] = fitWidth(col, sheet.rows.length, MAX_FIT_W);
    remember();
    applyTemplate();
  });

  requestAnimationFrame(() => {
    applyTemplate();
    render();
  });
  new ResizeObserver(render).observe(viewport);

  return container;
}

/**
 * Digit grouping in the viewer's own locale — an Indian browser gets
 * 16,43,552 and a US one 1,643,552. Built from the number's own string form so
 * no precision is invented or lost; only the integer part is grouped.
 */
/**
 * Decimals shown for a value that has any. Floats arrive from a division or a
 * rate and print as 0.30000000000000004 or 33.33333333333333, which is noise in
 * a column you are reading down. Three places is enough to see a rate and short
 * enough to scan.
 *
 * Whole numbers keep no decimal point at all — an invoice count of 24 must not
 * become 24.000 — and a value that already prints shorter is left alone rather
 * than padded, so 12.5 stays 12.5.
 */
const FLOAT_DP = 3;

export function groupDigits(n: number): string {
  const s = String(n);
  const m = s.match(/^(-?)(\d+)(\.\d+)?$/);
  if (!m) return s; // exponent form, Infinity, NaN — leave exactly as-is
  const grouped = new Intl.NumberFormat(undefined, { useGrouping: true }).format(Number(m[2]));
  let frac = m[3] ?? '';
  if (frac.length - 1 > FLOAT_DP) {
    // Round the whole value, so 1.9999 reads as 2 rather than 1.999, then take
    // the rounded fraction back — the integer part is already grouped.
    const rounded = Math.abs(n).toFixed(FLOAT_DP).replace(/0+$/, '').replace(/\.$/, '');
    const dot = rounded.indexOf('.');
    frac = dot === -1 ? '' : rounded.slice(dot);
    if (dot === -1 || rounded.slice(0, dot) !== m[2]) {
      // Rounding carried into the integer part (1.9999 -> 2). Re-group it.
      const whole = dot === -1 ? rounded : rounded.slice(0, dot);
      return m[1] + new Intl.NumberFormat(undefined, { useGrouping: true }).format(Number(whole)) + frac;
    }
  }
  return m[1] + grouped + frac;
}

/** Two decimals at least: 500 above 1,000.25 reads as 500.00. */
export function withPaise(n: number): string {
  const s = groupDigits(n);
  if (/[eINa]/.test(s)) return s;
  const places = /\.(\d+)$/.exec(s)?.[1].length ?? 0;
  return places >= 2 ? s : `${s}${places ? '' : '.'}${'0'.repeat(2 - places)}`;
}

