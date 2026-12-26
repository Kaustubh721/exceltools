// Formatting can be carried over from .xlsx/.xlsm only. Older and binary formats
// still work, but come out plain — say so, rather than let the user find a bare
// file later and wonder. Text formats (CSV…) had no formatting to lose.
import { toast } from './toast';
import { hasFormatting } from '../core/styleplan';
import type { SheetData } from '../core/types';

export function noticeIfPlain(inputs: { fileName: string; sheet: SheetData }[]): void {
  const lost = inputs.filter((i) => !hasFormatting(i.sheet) && !/\.(csv|tsv|txt)$/i.test(i.fileName));
  const names = [...new Set(lost.map((i) => `"${i.fileName}"`))];
  if (!names.length) return;
  const shown = names.slice(0, 3).join(', ') + (names.length > 3 ? ` and ${names.length - 3} more` : '');
  toast(`Formatting could not be read from ${shown}, so those rows are plain. Save as .xlsx in Excel first to keep it.`, 'warning', 9000);
}
