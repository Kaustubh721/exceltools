// Formatting can be carried over from .xlsx/.xlsm only. Older and binary formats
// still work, but come out plain — say so, rather than let the user find a bare
// file later and wonder. Text formats (CSV…) had no formatting to lose.
import { toast } from './toast';
import { hasFormatting } from '../core/styleplan';
import type { SheetData } from '../core/types';

export function noticeIfPlain(all: { fileName: string; sheet: SheetData }[], stacking = false): void {
  // A result has no file to save again, and its formatting is lost only here: a merged
  // table's cells lie in several files, which one more merge cannot follow.
  const nested = [...new Set(all.filter((i) => stacking && i.sheet.stack && hasFormatting(i.sheet)).map((i) => `"${i.fileName}"`))];
  if (nested.length) toast(`${nested.join(', ')} is itself a merged table, so its rows are plain here. To keep the formatting, merge the original files in one go.`, 'warning', 9000);
  const inputs = all.filter((i) => !i.sheet.trail);
  const lost = inputs.filter((i) => !hasFormatting(i.sheet) && !/\.(csv|tsv|txt)$/i.test(i.fileName));
  const names = [...new Set(lost.map((i) => `"${i.fileName}"`))];
  if (!names.length) return;
  const shown = names.slice(0, 3).join(', ') + (names.length > 3 ? ` and ${names.length - 3} more` : '');
  toast(`Formatting could not be read from ${shown}, so those rows are plain. Save as .xlsx in Excel first to keep it.`, 'warning', 9000);
}
