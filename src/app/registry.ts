// Tool registry: the single list of tools the shell knows about. Every tool is
// a lazily-mounted chunk over the shared stack (dropzone → validation → worker
// parse → data grid). `help` powers the in-app "How this works" panel.

export type Tier = 'light' | 'intermediate';

export interface ToolDef {
  id: string; // URL slug, e.g. "convert"
  title: string;
  blurb: string;
  icon: string; // emoji / glyph
  tier: Tier;
  status: 'ready' | 'planned';
  /** What to do, in a few words each, shown until the tool has a file. */
  steps: string[];
  /** Short numbered steps shown in the tool's "How this works" panel. */
  help?: string[];
  /** Optional single clarifying note under the steps. */
  helpNote?: string;
  /** Mounts the tool UI into `root`. Lazy so Tier-2 engines load on demand. */
  mount?: (root: HTMLElement) => void | Promise<void>;
}

export const TOOLS: ToolDef[] = [
  {
    id: 'convert',
    title: 'Convert',
    blurb: 'Excel ↔ CSV / TSV / JSON / Markdown / HTML.',
    icon: '⇄',
    tier: 'light',
    status: 'ready',
    steps: ['Choose a file', 'Pick the sheet and the new format', 'Download'],
    help: [
      'Add a spreadsheet and pick the sheet to convert.',
      'Choose an output format: CSV, TSV, JSON, Markdown, HTML or Excel.',
      'Select Convert & download — the file is saved to this device.',
    ],
    helpNote: 'Text formats keep values only — formulas, cell formatting and extra sheets are not preserved. Dates are written as 2025-04-01, so day and month cannot be confused.',
    mount: async (root) => (await import('../tools/converter')).mountConverter(root),
  },
  {
    id: 'pdf',
    title: 'PDF tables',
    blurb: 'Pull tables out of PDFs — merged into one sheet or kept separate.',
    icon: '📄',
    tier: 'light',
    status: 'ready',
    steps: ['Choose a PDF', 'Untick the tables you do not want', 'Download them as Excel or CSV'],
    help: [
      'Add one or more PDFs. Password-protected files (most bank statements) prompt for the password, which is used to open the file and never stored.',
      'Every table found is listed with its page, column count and row count. Untick anything that is not wanted — a page header or a totals block often reads as a table.',
      'Choose Merge to stack every table into one sheet aligned by column name, or Separate to get one sheet (or CSV) per table. Then Extract & download.',
    ],
    helpNote:
      'A PDF stores positioned text, not tables, so columns are reconstructed from the gaps between them — check the preview against the document before relying on it. Scanned pages have no text to read and are reported and skipped rather than guessed at.',
    mount: async (root) => (await import('../tools/pdf')).mountPdf(root),
  },
  {
    id: 'merge',
    title: 'Merge',
    blurb: 'Combine multiple files — stack rows or keep separate sheets.',
    icon: '⧉',
    tier: 'light',
    status: 'ready',
    steps: ['Choose two or more files', 'Stack the rows, or keep separate sheets', 'Download one file'],
    help: [
      'Add two or more files; every sheet is listed below.',
      'Stack rows to append them into one sheet, or keep each as a separate sheet.',
      'Rows that look like totals are pointed out. Tick Leave these rows out if you do not want them.',
      'Select Merge & download. Each row says which file, sheet and row it came from.',
    ],
    helpNote: 'Row stacking aligns columns by header name, so files with the same headers combine cleanly. If a file repeats a column name, every copy is kept, first with first and second with second. Excel output keeps the formatting of .xlsx files; formulas become values.',
    mount: async (root) => (await import('../tools/merge')).mountMerge(root),
  },
  {
    id: 'split',
    title: 'Split',
    blurb: 'Split one sheet into many by rows, a column value, or your own grouping.',
    icon: '✂',
    tier: 'light',
    status: 'ready',
    steps: ['Choose a file', 'Pick the column to split by', 'Download the parts'],
    help: [
      'Add a file and pick the sheet.',
      "Split by a column's values (one file per value), fixed-size row chunks, or one file per sheet.",
      'By part of a value keys on a piece of the cell — the text after a character, a fixed-length prefix, or a pattern — so INV-MH-0012 and INV-MH-0087 land in the same file.',
      'Custom grouping lets you name the file each value goes to, collapsing many values into a few files.',
      'Choose Split into: separate Excel files, separate CSV files, or sheets in one workbook.',
      'Select Split & download — separate files arrive in a single .zip, sheets as one .xlsx. Sheet names are cut to 31 characters, which is the Excel limit.',
    ],
    helpNote: 'Rows the rule cannot key are never dropped — they collect in (blank) or (unmatched), and the count is shown before you download. Excel output keeps the formatting of .xlsx files; formulas become values.',
    mount: async (root) => (await import('../tools/split')).mountSplit(root),
  },
  {
    id: 'compare',
    title: 'Compare',
    blurb: 'Diff two spreadsheets on one or more key columns.',
    icon: '⇌',
    tier: 'light',
    status: 'ready',
    steps: ['Choose File A and File B', 'Pick the column that matches their rows', 'See what changed'],
    help: [
      'Add File A (baseline) and File B (compared).',
      'Pick the key column in each file. Rows are matched on its value. If one column does not identify a row, add another, such as a line number.',
      'Set an allowed difference for rounding. Turn on Loose keys or Loose text to ignore capitals and extra spaces.',
      'Select Compare to see only-in-A, only-in-B, changed and unchanged rows, then download the diff.',
    ],
    helpNote: 'Every row of both files is counted once. When a key is on several rows, the rows most alike are compared with each other.',
    mount: async (root) => (await import('../tools/compare')).mountCompare(root),
  },
  {
    id: 'clean',
    title: 'Clean',
    blurb: 'Trim, fix case, drop blanks, numbers-from-text.',
    icon: '🧹',
    tier: 'light',
    status: 'ready',
    steps: ['Choose a file', 'Tick the fixes you want', 'Check the preview, then download'],
    help: [
      'Add a file and choose which fixes to apply.',
      'Trim and case options normalise text; numbers-from-text turns figures stored as text into real numbers — Indian grouping ("1,00,000"), accounting negatives ("(1,000)"), ERP trailing minus ("1000-") and currency marks ("₹500"). Anything ambiguous is left alone and counted, because a figure left as text is silently missing from every total.',
      'Select Clean & preview, then download.',
    ],
    helpNote: 'Cleaning makes lookups, merges and comparisons reliable. Excel output keeps the formatting of .xlsx files; formulas become values.',
    mount: async (root) => (await import('../tools/clean')).mountClean(root),
  },
  {
    id: 'dedupe',
    title: 'Dedupe',
    blurb: 'Remove duplicate rows by chosen key columns.',
    icon: '🔁',
    tier: 'light',
    status: 'ready',
    steps: ['Choose a file', 'Tick the columns that make a duplicate', 'Check what was removed, then download'],
    help: [
      'Add a file and tick the columns that define a duplicate (leave all unticked for exact whole-row matches).',
      'Choose whether to keep the first or last occurrence.',
      'Select Remove duplicates, then download.',
    ],
    helpNote: 'Key matching ignores surrounding spaces and case, so "Acme" and "acme " count as the same. Excel output keeps the formatting of .xlsx files; formulas become values.',
    mount: async (root) => (await import('../tools/dedupe')).mountDedupe(root),
  },
  {
    id: 'recipe',
    title: 'Recipes',
    blurb: 'Set up a monthly job once, then run it again on new files.',
    icon: '↻',
    tier: 'light',
    status: 'ready',
    steps: ['Choose the files', 'Switch on the steps you need', 'Run it, and save it for next month'],
    help: [
      'Add the files for one month. Untick any sheet that is not wanted.',
      'Switch on the steps you need: clean, remove duplicates, split. They always run in the order shown.',
      'Select Run & download, and read the Checks panel. Then give the recipe a name and save it.',
      'Next month, choose Use on the saved recipe and add the new files. If the columns have changed, you are told which ones before you run it.',
    ],
    helpNote: 'A recipe is kept in this browser on this computer. It holds settings and column names, never your rows. Custom grouping also keeps the values you gave a file name to. Clearing browser data deletes saved recipes.',
    mount: async (root) => (await import('../tools/recipe')).mountRecipe(root),
  },
  {
    id: 'query',
    title: 'Query (SQL)',
    blurb: 'Run SQL over your data. Joins, filters, aggregation.',
    icon: '🔎',
    tier: 'intermediate',
    status: 'ready',
    steps: ['Choose a file', 'Register its sheets as tables', 'Write SQL and run it'],
    help: [
      'Add one or more files — each sheet becomes a table (names are shown above the editor).',
      'Select a table on the left to open it. You see a line for each column with its blanks, unique values, range and total, and you can rename it, change its type, or add cleaning steps, such as removing total rows or replacing "N/A". Your file is not changed, and each step shows what it did.',
      'The health check in the same view looks for repeated entries, gaps in number series, total rows, and dates or figures out of line. Show rows gives the row numbers in your file and the reason for each, to copy or download.',
      'Write SQL and run it with the button or Ctrl/⌘+Enter. Save as table keeps a result for your next query.',
      'Sanity checks under the result compare its totals with your tables. A total that grew usually means a join repeated some rows. You can add a check against a figure you know.',
      'Save query keeps the SQL, cleaning steps and checks in this browser. Next month, press Use beside it and add the new files. They are recognised by their column names.',
      'Download the result as CSV, Excel or JSON.',
    ],
    helpNote: 'Runs on DuckDB in your browser. Joins, filters and aggregation are supported.',
    mount: async (root) => (await import('../tools/query')).mountQuery(root),
  },
  {
    id: 'python',
    title: 'Python notebook',
    blurb: 'Analyse your data step by step — pandas + charts, no install.',
    icon: '🐍',
    tier: 'intermediate',
    status: 'ready',
    steps: ['Choose a file', 'Register its sheets as tables', 'Write Python and run it'],
    help: [
      'Add files, untick or rename what you want, then Register. Each sheet becomes a table called df_<name> — the first run starts Python, which takes a few seconds once.',
      'Each cell runs on its own — Shift+Enter runs it and moves on; the last line of a cell is displayed, and print() output and charts appear underneath. Cells remember each other, so build one step at a time. Run all starts again from your files as loaded, so running it twice gives the same answer.',
      'Dates arrive as real dates and blanks as missing values. If a column could not be read safely, such as figures with an "N/A" among them, the table is marked "to check" on the left. Select it to see every column with its blanks, unique values, range and total, and to clean it or change a type. Cleaning steps are saved with the notebook.',
      'Sanity checks under each table result compare its totals with your tables. You can add a check against a figure you know, such as one from the trial balance.',
      'If a step fails you get a plain-English explanation under the cell, with the technical detail folded away. The arrow beside a table shows its column names. Select one to type it into your code.',
      'Not sure how to write a step? Use Copy for AI assistant in the Your data panel, paste it into the assistant of your choice with what you want in plain English, and paste the code back into a cell. Copy with first 5 rows sends a sample of the data too, so the assistant can see how your dates and amounts are actually written — real values, so use it knowingly.',
      'Your work is kept in this browser as you type, so a closed tab is recoverable. Save writes an .ipynb with your results and charts included — it opens in real Jupyter too.',
    ],
    helpNote: 'Runs entirely in this browser. Nothing is uploaded, and it cannot read files from your computer — only what you drop in.',
    mount: async (root) => (await import('../tools/python')).mountPython(root),
  },
  {
    id: 'pivot',
    title: 'Pivot',
    blurb: 'Group-by summaries, like a pivot table.',
    icon: '📊',
    tier: 'intermediate',
    status: 'ready',
    steps: ['Choose a file', 'Tick the columns to group by', 'Pick what to add up, then build'],
    help: [
      'Add a file, then tick one or more Group by columns.',
      'Choose a value column and an aggregation (Sum, Average, Count, …).',
      'Select Build pivot, then download.',
    ],
    helpNote: 'Sum and Average need a numeric value column.',
    mount: async (root) => (await import('../tools/pivot')).mountPivot(root),
  },
];

export function findTool(id: string): ToolDef | undefined {
  return TOOLS.find((t) => t.id === id);
}
