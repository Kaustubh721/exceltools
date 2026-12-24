// What a cell of a text file (CSV, TSV, or a portal's HTML saved as .xls) holds.
//
// The library's own guess is not safe for audit data: it reads "03-04-2025" the
// American way, as 4 March, and turns the account code "00123" into 123. Both
// happen silently. Here a cell becomes a number only when nothing is lost by it,
// and a date stays exactly as it is written.
import { numberFromText } from './numtext';
import type { CellValue } from './types';

const PLAIN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
const GROUPED = /^\(?-?\$?\d{1,3}(?:,\d{2,3})*(?:\.\d+)?\)?$/;
/** Excel stores 15 digits; a longer figure is an identifier and must stay whole. */
const MAX_DIGITS = 15;

export function textCell(raw: string): CellValue {
  const wrapped = /^="(.*)"$/.exec(raw); // ="00123", how exports force text
  if (wrapped) return wrapped[1].replace(/""/g, '"');
  const s = raw.trim();
  if (s === 'TRUE' || s === 'FALSE') return s === 'TRUE';
  const digits = s.replace(/\D/g, '');
  if (!digits || /^[+-]?0\d/.test(s)) return raw;
  if (PLAIN.test(s)) return digits.replace(/^0+/, '').length > MAX_DIGITS && !s.includes('.') ? raw : Number(s);
  if (/^-?\d(?:\.\d+)?E[+-]?\d{1,3}$/i.test(s)) return Number(s);
  if (/^-?\d+(?:\.\d+)?%$/.test(s)) return Number(s.slice(0, -1)) / 100;
  if (GROUPED.test(s)) return numberFromText(s)?.value ?? raw;
  return raw;
}
