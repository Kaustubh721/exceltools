// Dates, as this app carries them: ISO text ("2025-04-01", "2025-04-01 18:30:00").
//
// Excel stores a date as a day count and only its format says it is a date. Read
// the value alone and 1 April 2025 becomes 45748 — in file names, in CSVs, in
// comparisons. ISO text is unambiguous (no day/month order to guess), sorts and
// compares correctly, and turns back into a real date on the way to .xlsx.

const pad = (n: number): string => String(n).padStart(2, '0');

/** An Excel date serial as ISO text, or null if it is not a sensible date. */
export function serialToIso(serial: number, format = '', date1904 = false): string | null {
  if (!Number.isFinite(serial) || serial < 0) return null;
  const secs = Math.round(serial * 86400);
  // [h]:mm counts hours past 24; a value below 1 is a time with no day.
  if (/\[h+\]/i.test(format) || serial < 1) {
    return `${pad(Math.floor(secs / 3600))}:${pad(Math.floor(secs / 60) % 60)}:${pad(secs % 60)}`;
  }
  let days = Math.floor(secs / 86400);
  if (date1904) days += 1462;
  else if (days < 60) days += 1; // Excel believes 29 Feb 1900 existed
  const d = new Date((days - 25569) * 86400000);
  if (Number.isNaN(d.getTime()) || d.getUTCFullYear() > 9999) return null;
  const day = d.toISOString().slice(0, 10);
  const t = secs % 86400;
  return t ? `${day} ${pad(Math.floor(t / 3600))}:${pad(Math.floor(t / 60) % 60)}:${pad(t % 60)}` : day;
}

const ISO = /^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}):(\d{2}))?$/;

/** The day count for ISO text that names a real day, else null. */
export function isoToSerial(v: unknown): { serial: number; hasTime: boolean } | null {
  const m = typeof v === 'string' ? ISO.exec(v) : null;
  if (!m) return null;
  const day = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  // Rejects 2025-02-31, which Date.UTC would quietly roll into March.
  if (new Date(day).toISOString().slice(0, 10) !== v!.toString().slice(0, 10)) return null;
  const [h, min, s] = [m[4], m[5], m[6]].map((x) => Number(x ?? 0));
  if (h > 23 || min > 59 || s > 59) return null;
  const serial = day / 86400000 + 25569;
  if (serial < 61) return null; // before Excel's phantom leap day the count differs
  return { serial: serial + (h * 3600 + min * 60 + s) / 86400, hasTime: m[4] !== undefined };
}

/** Built-in formats 14 and 22: Excel shows them in the reader's own date order. */
export const DATE_FMT_ID = 14;
export const DATETIME_FMT_ID = 22;

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const TIME = String.raw`(?:[T ](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?)?`;
const YEAR_FIRST = new RegExp(String.raw`^(\d{4})-(\d{2})-(\d{2})${TIME}$`);
const DAY_FIRST = new RegExp(String.raw`^(\d{1,2})([/.-])(\d{1,2})\2(\d{4})${TIME}$`);
const MONTH_NAMED = new RegExp(String.raw`^(\d{1,2})[ -/]([a-z]{3,9})\.?[ -/,]+(\d{4}|\d{2})${TIME}$`, 'i');

export interface DateText {
  iso: string;
  /** clear: only one reading (2025-04-01, 1-Apr-2025). open: 03/04/2025, which
   *  could be either way round. dayFirst: 15/04/2025, which shows the order. */
  order: 'clear' | 'open' | 'dayFirst';
}

/** A date written as text. Where the order is open, it is read day first. */
export function readDate(raw: string): DateText | null {
  const s = raw.trim();
  let parts: string[] | null = null;
  let order: DateText['order'] = 'clear';
  let m = YEAR_FIRST.exec(s);
  if (m) parts = m.slice(1);
  else if ((m = DAY_FIRST.exec(s))) {
    parts = [m[4], m[3], m[1], ...m.slice(5)];
    order = Number(m[1]) > 12 ? 'dayFirst' : 'open';
  } else if ((m = MONTH_NAMED.exec(s))) {
    const month = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) + 1;
    parts = [m[3].length === 2 ? `20${m[3]}` : m[3], String(month), m[1], ...m.slice(4)];
  }
  if (!parts) return null;
  const [y, mo, d, h, min, sec] = parts;
  const day = `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`;
  const at = new Date(`${day}T00:00:00Z`);
  // "31/02/2025" names no day; neither does month 13.
  if (Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== day) return null;
  if (h === undefined) return { iso: day, order };
  if (Number(h) > 23 || Number(min) > 59 || Number(sec ?? 0) > 59) return null;
  const time = `${h.padStart(2, '0')}:${min}:${sec ?? '00'}`;
  return { iso: time === '00:00:00' ? day : `${day} ${time}`, order };
}
