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
const TIME = String.raw`(?:[T ](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(?: ?([ap])\.?m\.?)?)?`;
const YEAR_FIRST = new RegExp(String.raw`^(\d{4})([-/])(\d{1,2})\2(\d{1,2})${TIME}$`, 'i');
const YEAR_LAST = new RegExp(String.raw`^(\d{1,2})([/.-])(\d{1,2})\2(\d{4}|\d{2})${TIME}$`, 'i');
const MONTH_NAMED = new RegExp(String.raw`^(\d{1,2})[ /-]([a-z]{3,9})\.?,?[ /-]+(\d{4}|\d{2})${TIME}$`, 'i');

const SHOWN = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}:\d{2})(?::(\d{2}))?)?$/;

/** A date for the screen: "01 Apr 2025", with the time if there is one. The month
 *  as a word cannot be misread, and two digits keep a column of days in line.
 *  Null for anything that is not a date as this app carries it. */
export function showDate(v: unknown): string | null {
  const m = typeof v === 'string' ? SHOWN.exec(v) : null;
  const month = m && MONTHS[Number(m[2]) - 1];
  if (!month) return null;
  const day = `${m[3]} ${month[0].toUpperCase()}${month.slice(1)} ${m[1]}`;
  if (!m[4]) return day;
  const sec = m[5] && m[5] !== '00' ? `:${m[5]}` : '';
  return `${day} ${m[4]}${sec}`;
}

/** Which comes first in 03/04/2025. */
export type DateOrder = 'dmy' | 'mdy';

/**
 * The order Excel would use here. Excel takes it from the region set in Windows.
 * A browser cannot see that setting, and its language is often plain "English
 * (United States)" on PCs in India, so language alone would read April's
 * invoices into March. Month first needs an American clock as well.
 */
export function regionOrder(
  locale = typeof navigator === 'undefined' ? 'en-IN' : navigator.language,
  timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? '',
): DateOrder {
  const parts = new Intl.DateTimeFormat(locale).formatToParts(0).map((p) => p.type).filter((t) => t !== 'literal');
  return parts[0] === 'month' && /^(America|US)\/|^Pacific\/Honolulu$/.test(timeZone) ? 'mdy' : 'dmy';
}

export interface DateText {
  iso: string;
  /** Only the order it was read in fits: 15/04/2025 can only be day first. */
  proves: boolean;
  /** Written as digits with the year last, so the order had to be known. */
  ordered: boolean;
}

/**
 * A date written as text, or null. As in Excel, one that does not fit the order
 * is not a date (15/04/2025 read month first), and a two-digit year up to 29 is
 * 20xx, later ones 19xx.
 */
export function readDate(raw: string, order: DateOrder = 'dmy'): DateText | null {
  const s = raw.trim();
  let ymd: [string, string, string];
  let time: (string | undefined)[];
  let ordered = false;
  let m = YEAR_FIRST.exec(s);
  if (m) {
    ymd = [m[1], m[3], m[4]];
    time = m.slice(5);
  } else if ((m = YEAR_LAST.exec(s))) {
    ymd = order === 'dmy' ? [m[4], m[3], m[1]] : [m[4], m[1], m[3]];
    time = m.slice(5);
    ordered = true;
  } else if ((m = MONTH_NAMED.exec(s))) {
    ymd = [m[3], String(MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) + 1), m[1]];
    time = m.slice(4);
  } else return null;

  const [y, mo, d] = ymd;
  const year = y.length === 4 ? y : Number(y) < 30 ? `20${y}` : `19${y}`;
  const day = `${year}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`;
  const at = new Date(`${day}T00:00:00Z`);
  // "31/02/2025" names no day; neither does month 13.
  if (Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== day) return null;
  const proves = ordered && Number(d) > 12;
  if (time[0] === undefined) return { iso: day, proves, ordered };
  const [min, sec, half] = [time[1]!, time[2] ?? '00', time[3]?.toLowerCase()];
  let h = Number(time[0]);
  if (half && (h < 1 || h > 12)) return null;
  if (half) h = (h % 12) + (half === 'p' ? 12 : 0);
  if (h > 23 || Number(min) > 59 || Number(sec) > 59) return null;
  const clock = `${pad(h)}:${min}:${sec}`;
  return { iso: clock === '00:00:00' ? day : `${day} ${clock}`, proves, ordered };
}

/** Remember the answer for each value. A ledger has the same few dates on
 *  thousands of rows, and reading one is the slow part of loading it. */
export function remembered<K, V>(read: (k: K) => V): (k: K) => V {
  const known = new Map<K, V>();
  return (k) => {
    const had = known.get(k);
    if (had !== undefined || known.has(k)) return had as V;
    const v = read(k);
    // A column where every value differs gains nothing from being remembered.
    if (known.size < 10_000) known.set(k, v);
    return v;
  };
}
