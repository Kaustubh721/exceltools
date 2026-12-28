// Sheet naming rules, shared by both .xlsx writers.

/** Excel forbids `: \ / ? * [ ]` in sheet names, an apostrophe at either end and
 *  the name "History", and caps them at 31 chars. */
export function uniqueSheetName(name: string, used: Set<string>): string {
  let base = name.replace(/[:\\/?*[\]]/g, '_').slice(0, 31).replace(/^'|'$/g, '_') || 'Sheet';
  if (/^history$/i.test(base)) base += '_';
  let candidate = base;
  let n = 2;
  while (used.has(candidate.toLowerCase())) {
    const suffix = `_${n++}`;
    candidate = base.slice(0, 31 - suffix.length) + suffix;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

/** The name, with a number after it if it is taken: "bills – cleaned (2)". `used` holds
 *  lower case, and the name given out is added to it. */
export function claimName(name: string, used: Set<string>): string {
  let free = name;
  for (let n = 2; used.has(free.toLowerCase()); n++) free = `${name} (${n})`;
  used.add(free.toLowerCase());
  return free;
}
