// Working out what a column *is*, before anyone has to say so.
//
// Power Query's insight is that a column's name carries as much information as
// its values, and that the two disagree in predictable ways. An invoice number,
// a GST identifier, a cost centre and a voucher reference are all written as
// digits and all mean nothing arithmetically: totalling them is meaningless and
// storing them as numbers destroys the leading zeros that make them match. A
// column called "Month" holding 1–12 is a period, not a quantity.
//
// So the rule is: the name decides the *kind* of thing, the values decide
// whether that reading is possible. Name evidence can only ever demote a column
// away from arithmetic, never promote it into arithmetic — the failure of
// guessing wrong in that direction is a wrong total, which is the one outcome an
// audit tool must not produce quietly.
import { isError } from './errors';
import { isoToSerial, readDate, regionOrder, type DateOrder, remembered } from './dates';
import { numberFromText } from './numtext';
import type { CellValue, ColType } from './types';

/** Words that mean "a label that happens to be written in digits". */
const IDENTIFIER_WORDS = new Set(
  ('id ids code codes no nos num number ref reference gstin pan tan cin uin hsn sac account acct ' +
    'voucher vch invoice inv bill challan receipt cheque check serial sr sl pin zip phone mobile ' +
    'contact tel fax key barcode sku part batch lot folio token irn ack utr po gl ' +
    // As SAP heads them, in short and by field name.
    'row cocd bukrs plnt plant werks itm belnr ebeln ebelp lifnr kunnr matnr').split(' '),
);

/** Words that read as a person, party or place — never arithmetic. */
const LABEL_WORDS = new Set(
  ('name names party vendor supplier customer client entity company firm branch address city state ' +
    'country district region description desc narration particulars remark remarks note notes status ' +
    'type category group class department dept designation title').split(' '),
);

/** Words that read as a point in time. */
const DATE_WORDS = new Set(
  ('date dated dt day month mon year yr period quarter qtr fy due posted created modified updated ' +
    'timestamp time').split(' '),
);

/** Words that say "this is a measurement" — money, quantity, rate. */
const AMOUNT_WORDS = new Set(
  ('amount amt value val total sum net gross price rate cost qty quantity balance debit credit dr cr ' +
    'tax cgst sgst igst cess tds discount charge fee salary wages units count percent pct share weight').split(' '),
);

export type NameHint = 'identifier' | 'label' | 'date' | 'amount' | 'none';

/** Only when they are the whole name: "Rate per Item" is an amount. */
const WHOLE_NAMES: Record<string, NameHint> = { per: 'date', item: 'identifier', line: 'identifier' };

/**
 * What the column's *name* suggests, independent of its values.
 *
 * Read right to left and take the first word we recognise, because English puts
 * the head noun last: "Invoice Amount" is money, "Cost Code" is a reference, and
 * a rule that ranks the categories against each other gets one of those wrong
 * whichever order it picks.
 */
export function hintFromName(name: string): NameHint {
  const words = String(name ?? '')
    // The separators spreadsheets use, plus camelCase, so "Invoice_No",
    // "invoice-no" and "InvoiceNo" all present "no" as its own word.
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
  if (words.length === 1 && Object.hasOwn(WHOLE_NAMES, words[0])) return WHOLE_NAMES[words[0]];

  for (let i = words.length - 1; i >= 0; i--) {
    const w = words[i];
    if (AMOUNT_WORDS.has(w)) return 'amount';
    if (DATE_WORDS.has(w)) return 'date';
    if (IDENTIFIER_WORDS.has(w)) return 'identifier';
    if (LABEL_WORDS.has(w)) return 'label';
  }
  return 'none';
}

/**
 * Whether a column of numbers is read as figures: with commas, and with a total.
 * Company code 1,000 and year 2,025 are not. The name decides where it says
 * something. Where it does not ("y", "PO", "EBELN"), the values do:
 *  - every one is a whole number from 1950 to 2099, so they are years, unless all
 *    are 2000. A count of 2025 without its comma is the smaller mistake.
 *  - three or more differ, all with as many digits, and those are ten or more, or
 *    six or more that start alike: 4500001234, 4500001235. Amounts vary in length.
 */
export function isMeasure(name: string, values: Iterable<CellValue>): boolean {
  const hint = hintFromName(name);
  if (hint !== 'none') return hint === 'amount';
  const seen = new Set<number>();
  let years = true;
  let digits = 0; // -1 once two lengths are seen
  let min = Infinity;
  let max = -Infinity;
  for (const v of values) {
    if (typeof v !== 'number') continue;
    if (!Number.isInteger(v) || v < 0) return true;
    years &&= v >= 1950 && v <= 2099;
    const len = String(v).length;
    digits = digits === 0 || digits === len ? len : -1;
    if (!years && digits === -1) return true;
    if (seen.size < 3) seen.add(v);
    min = Math.min(min, v);
    max = Math.max(max, v);
  }
  if (!seen.size) return true;
  if (years) return min === 2000 && max === 2000;
  const half = 10 ** Math.floor(digits / 2);
  const alike = Math.floor(min / half) === Math.floor(max / half);
  return !(seen.size === 3 && (digits >= 10 || (digits >= 6 && alike)));
}

const isFilled = (v: CellValue | undefined): v is string | number | boolean => v !== null && v !== undefined && String(v).trim() !== '';

/** A figure, or text that states one: "1,234.50", "1,00,000", "(500)", "₹ 20". */
export function readNumber(v: CellValue): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  return typeof v === 'string' ? numberFromText(v)?.value ?? null : null;
}

/** Only true/false. "Yes" and "Y" stay as the file has them: turned into
 *  true/false, a filter for "Yes" finds nothing and says so without an error. */
const isBoolValue = (v: CellValue): boolean => typeof v === 'boolean' || /^(?:true|false)$/i.test(String(v).trim());

/** A value written with a leading zero is an identifier by construction —
 *  "007" is not seven, and storing it as seven loses the match. */
const hasLeadingZero = (v: CellValue): boolean => typeof v === 'string' && /^0\d/.test(v.trim());

export interface Detected {
  type: ColType;
  /** Set when the column is nearly something else, and the user should know. */
  doubt?: string;
  /** How a date column was read, where that was a decision. Nothing is wrong. */
  note?: string;
}

/** Share of values that must agree before the odd ones out are worth a warning. */
const MOSTLY = 0.8;

/**
 * The type to use for a column, from its name and its values — every value, not
 * a sample. Deciding "number" from the first 200 rows turned an "N/A" in row 201
 * into a blank, and the total was short with nothing to show for it.
 *
 * This is what "Auto" resolves to — the UI shows the answer, so nobody registers
 * a table and then wonders what Auto decided.
 */
export function detectColumn(name: string, values: CellValue[]): Detected {
  // An error is a value that is missing. It says nothing about what the column holds.
  const filled = values.filter((v) => isFilled(v) && !isError(v)) as (string | number | boolean)[];
  if (!filled.length) return { type: 'text' };
  const hint = hintFromName(name);

  // Booleans first: they are unambiguous and no name hint should override them.
  if (filled.every(isBoolValue)) return { type: 'boolean' };

  const region = regionOrder();
  const other: DateOrder = region === 'dmy' ? 'mdy' : 'dmy';
  const as = (order: DateOrder) => {
    const read = remembered((v: string) => readDate(v, order));
    return filled.map((v) => (typeof v === 'string' ? read(v) : null));
  };
  let order = region;
  let dates = as(region);
  let read = dates.filter((d) => d !== null);
  if (read.length < filled.length && typeof filled[0] === 'string' && readDate(filled[0], other)) {
    // Excel would leave the odd ones as text and read the rest the wrong way
    // round. When the other order fits every value, that is the column's order.
    const swapped = as(other);
    if (swapped.every((d) => d !== null)) [order, dates, read] = [other, swapped, swapped];
  }
  const say = (o: DateOrder): string => (o === 'dmy' ? 'day first' : 'month first');
  const shown = (i: number): string => JSON.stringify(String(filled[i]).slice(0, 40));

  if (read.length === filled.length) {
    if (!read.some((d) => d!.ordered)) return { type: 'date' };
    const proof = dates.findIndex((d) => d!.proves);
    // Real dates beside "15/04/2025" as text: what is left when Excel, set to
    // month first, opened a day-first file. The ones it could read, it swapped.
    const real = filled.findIndex((v) => isoToSerial(v) !== null);
    if (real >= 0 && proof >= 0) {
      return {
        type: 'text',
        doubt: `"${name}" has dates stored in two ways, such as ${shown(real)} and ${shown(proof)}. This often means Excel swapped day and month in some of them. It stays as text. Check it against the source before you choose Date.`,
      };
    }
    if (proof >= 0 && order === region) return { type: order };
    const open = proof >= 0 ? proof : dates.findIndex((d) => d!.ordered);
    return {
      type: order,
      note: proof >= 0
        ? `"${name}" is read ${say(order)}, because ${shown(open)} can only be that.`
        : `"${name}" is read ${say(order)}, as Excel does in your region: ${shown(open)} is ${longDate(dates[open]!.iso)}.`,
    };
  }
  const back = read.length ? as(other) : [];
  if (read.length && dates.every((d, i) => d || back[i])) {
    return {
      type: 'text',
      doubt: `"${name}" has dates written both ways: ${shown(dates.findIndex((d) => d?.proves))} is ${say(order)} and ${shown(dates.findIndex((d) => !d))} is not. It stays as text, because the rest could be either. Check it against the source.`,
    };
  }
  const oddOne = (ok: (i: number) => boolean): string => shown(filled.findIndex((_, i) => !ok(i)));
  if (read.length >= filled.length * MOSTLY) {
    return {
      type: 'text',
      doubt: `"${name}" is mostly dates, but ${count(filled.length - read.length)} not, such as ${oddOne((i) => dates[i] !== null)}. It stays as text. Replace those in a cleaning step, or choose Date to make them blank.`,
    };
  }

  // Named as a time but not written as one: a "Month" column of 1-12. It is a
  // label — totalling a month number is meaningless.
  if (hint === 'date') return { type: 'text' };
  // Digits that are really a reference. Leading zeros settle it on their own,
  // whatever the column is called.
  if (hint === 'identifier' || hint === 'label' || filled.some(hasLeadingZero)) return { type: 'text' };

  const numeric = filled.map((v) => readNumber(v) !== null);
  const good = numeric.filter(Boolean).length;
  if (good === filled.length) return { type: 'number' };
  // A column called Amount should be figures, so half is enough to speak up.
  if (good >= filled.length * (hint === 'amount' ? 0.5 : MOSTLY)) {
    return {
      type: 'text',
      doubt: `"${name}" is mostly figures, but ${count(filled.length - good)} not, such as ${oddOne((i) => numeric[i])}. It stays as text, so it cannot be added up yet. Replace those in a cleaning step, or choose Number to make them blank.`,
    };
  }
  return { type: 'text' };
}

const longDate = (iso: string): string =>
  new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

const count = (n: number): string => (n === 1 ? '1 value is' : `${n.toLocaleString()} values are`);

export const detectColumnType = (name: string, values: CellValue[]): ColType => detectColumn(name, values).type;

/**
 * Column names as a spreadsheet gives them and as a Python identifier can take
 * them. Newlines, tabs and stray control characters come through Excel headers
 * routinely and break every later display; the aim is a name that still reads
 * like the original, not a slug.
 */
export function sanitizeColumnName(raw: string, fallback = 'Column'): string {
  const cleaned = String(raw ?? '')
    // Control characters and the line breaks Excel leaves in wrapped headers,
    // written as escapes so they stay visible to whoever reads this next.
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    // Characters that break identifiers or CSV round-trips, kept as spaces so
    // "Amount (₹)" reads as "Amount" rather than "Amount₹".
    .replace(/["'`]+/g, '')
    .replace(/[\\/|<>{}[\]()*?:;,]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || fallback;
}

/** Make every name in a table unique after sanitising, keeping the first. */
export function sanitizeColumnNames(names: string[]): string[] {
  const used = new Set<string>();
  return names.map((n, i) => {
    const base = sanitizeColumnName(n, `Column ${i + 1}`);
    let name = base;
    let k = 2;
    while (used.has(name.toLowerCase())) name = `${base} ${k++}`;
    used.add(name.toLowerCase());
    return name;
  });
}
