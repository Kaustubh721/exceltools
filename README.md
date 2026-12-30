# ExcelTools

An **offline, all-in-one suite of spreadsheet tools** that runs fully in the
browser on work PCs. No backend, no uploads — every file is processed on the
user's machine. Deployable as static files, an offline zip, or an installable
PWA. Built for accountants and finance teams, not engineers.

> **Status:** Phases 0–4 complete; Phase 5 hardening mostly done (tests, CI,
> security, performance, fidelity — only the real-PC pilot remains). Eleven tools
> live, plus native Excel Table import. 394 unit + 125 E2E tests in CI.
> See [`docs/`](docs/).

## Live app

- **App:** https://kaustubh721.github.io/exceltools/
- **WASM capability spike:**
  https://kaustubh721.github.io/exceltools/spike/wasm-spike.html
  (also runnable without Pages via githack:
  https://raw.githack.com/Kaustubh721/exceltools/main/spike/wasm-spike.html)

The suite depends on WebAssembly, Web Workers, service workers and the File API
being allowed on the target machine. The spike is a self-contained probe that
reports PASS/FAIL for each and never uploads anything — run it on a target PC
before rolling out. Details: [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md).

## Why

Corporate environments often forbid uploading spreadsheets to online tools. This
suite does everything **client-side**. The browser blocks the app, and the SQL and
Python run in it, from contacting any other site (`connect-src 'self'`). That claim is
**tested in CI**: one E2E spec watches normal use, and another tries to send data out
from every worker and fails if anything arrives ([`docs/SECURITY.md`](docs/SECURITY.md)).

## Tools

| Tool | What it does |
|------|--------------|
| **Convert** | A sheet **or a native Excel Table** → CSV / TSV / JSON / Markdown / HTML / XLSX |
| **PDF tables** | Pull tables out of PDFs (bank statements, ERP prints, portal downloads) → merged into one sheet or one per table. Reads password-protected files; reports scanned pages instead of guessing at them |
| **Merge** | Combine files — stack rows (aligned by column name) or keep each as a sheet |
| **Split** | Break a sheet into many files → one `.zip`, or into many sheets of one workbook. Five modes: column value, row count, one file per sheet, a key derived from *part* of a value (text after a character, fixed-length prefix, or regex), or a custom value → file grouping |
| **Compare** | Diff two sheets on one or more key columns: added / removed / changed / unchanged. Optional rounding allowance and loose matching of capitals and spaces. Every row of both files is counted once |
| **Clean** | Trim, collapse spaces, fix case, numbers-from-text (Indian grouping, accounting negatives, ERP trailing minus, currency marks — unreadable figures are counted and shown), drop blank rows/cols |
| **Dedupe** | Remove duplicate rows by chosen key columns, keeping first or last |
| **Recipes** | Set up clean → stack → remove duplicates → split once, save it, and run it on next month's files. Warns when the columns have changed |
| **Query (SQL)** | *(SQL engine)* Stage, rename and register sheets/tables, then run SQL — joins, filters, aggregation |
| **Python notebook** | *(Python engine)* Notebook cells in the browser — pandas, matplotlib charts, `.ipynb` save/load, no Python install. Built for people who don't write Python: see below |
| **Pivot** | *(SQL engine)* Group-by + aggregate summaries (Sum/Avg/Count/Min/Max) |

Merge, Split, Clean, Dedupe, Recipes and Convert **keep the source formatting** when an
`.xlsx` file goes out as Excel. Formulas become values. Details and limits:
[`docs/FIDELITY.md`](docs/FIDELITY.md).

Every tool finds the **header row**, even under report titles, and lets you change
it. After a download from the light tools, a **Checks** panel reopens the file and
shows that rows and totals agree with the input. It is on screen only and is never
added to your files.

### Untidy data is pointed out

Three things make a total wrong without a word: a cell with an error such as `#N/A`, a
total row among the data, and an amount stored as text. The tools say where these are
before you start, and the Checks panel says so again after a download.

- **Error cells** stay as they are, shown in red. Totals leave them out.
- **Total, balance and repeated heading rows** stay in unless you tick *Leave these rows
  out*. Merge, Clean, Dedupe, Split, Pivot and Recipes offer this.
- **Pivot** reads an amount stored as text, such as `1,000`, and says how many it read.
- **Merge** gives the source file, sheet and row number of every row.

### Add a file once

A file added in any tool can be used in every other. If it is the only one, it opens by
itself when you go to the next tool. If there are several, each has an **Open** button under
the *Add files* box. A tool with no file in it shows its three steps.
**Files** in the top bar lists them, and removes them. They are held in the tab only and
go when it is closed or reloaded. A header row chosen in one tool holds in the rest.
If the file is changed on the computer afterwards, the app says so when it is next used.

### Pass a result to the next tool

**Use in another tool** sits beside the download button in every tool but Convert, which
only changes the format. It opens the result in the tool you choose, with no file saved in
between. **Files** keeps each result, and *How it was made* lists every step back to the file it started from: what was done,
rows in and out, and whether they agreed. The Checks panel shows the same after a
download. Results go when the tab is closed, so download the ones you need. Merge and
Recipes warn when two of their sheets rest on the same sheet of the same file, since rows
in both would be counted twice.

### Query workflow (built for non-engineers)

1. Drop files. Each sheet — or each **native Excel Table** (ListObject), detected
   with its real name, exact range and columns — is **staged**: untick what you
   don't want, rename tables, and for Excel Tables pick columns and set types
   (or *skip type detection* to import everything as text). Then **Register**.
2. A **sticky schema rail** beside the SQL editor shows every table with its
   columns, real DuckDB types and row counts — always visible while writing SQL.
3. **Copy schema for AI** copies a plain-text schema preamble. Paste it into any
   AI assistant with a request in plain English ("give me department totals"),
   paste the SQL it writes back into the editor, and run.
4. **Copy with first 5 rows** is the same preamble plus a sample of each table.
   Types alone don't say how an invoice number is built or what goes in a
   status column — the rows do, and that is what the generated
   code otherwise trips over. It is a **separate button, not a default**,
   because it puts real cell values on the clipboard. Both buttons appear in
   Query and in the Python notebook.

### Cleaning base tables and checking results (Query and the notebook)

- **Select a table** on the left to open it over the work area. Each column has one line:
  filled, blank and unique counts, minimum, maximum, total and most common value. Names
  and types are changed in that line. A column read as another type in another table is
  pointed out, because matching on it would fail.
- **Health check**, in the same view: total and heading rows, repeated rows, references
  used twice, gaps in number series, unexpected blanks, dates and figures out of line,
  and one name spelt differently. Each finding shows its rows with the row number in the
  file and the reason, to copy or download. It also says what was clear and what could
  not be checked.
- **Cleaning steps** are added there too: take out extra spaces, remove blank or
  repeated rows, remove or keep rows by a rule, replace a value, fill blanks from the
  row above, change to capitals. They run in order on a copy. Each step shows what it
  did, including the amounts on any rows it removed.
- **Sanity checks** sit under every table result. They compare its totals with the
  base tables and point out a total that grew (a join repeated rows), rows that
  matched nothing, and a `LIMIT` that cut the answer short. Add your own: *this
  column should equal that table's total*, or a figure from the trial balance.
- In Query, **Save query** keeps the SQL, cleaning steps, tables made by queries and your
  checks, for next month's files. Files are recognised by their column names, in any
  order and under title rows. A step whose column has gone is left out, and the app says
  so. It is kept in this browser only.
- In Query, **Save as table** keeps a result for the next query. It is made again when
  a table it reads is changed.
- Cleaning steps and your own checks are saved in the `.ipynb` file. The steps are
  put back when you add a file with the same columns.

### Python notebook, for people who don't write Python

The engine is Pyodide; the work went into the parts that decide whether an
accountant can actually use it.

- **You don't have to know the Python.** **Copy for AI assistant** puts every
  table, column and type on the clipboard as plain text; describe what you want
  in English to whichever assistant your firm allows, and paste the code back
  into a cell. **Copy with first 5 rows** adds a sample of the data, so the
  assistant can see that a date arrives as `31-03-2025` — a separate button,
  because that one carries real values.
- **Errors in English.** A failed cell says *"There is no column called
  'Amout'. Did you mean 'Amount'?"* — the traceback is folded away behind
  *Technical details*. Around twenty of the failures that actually happen
  (text in a number column, a cell that hasn't been run, a mismatched join key,
  reading files from disk) are translated (`src/core/pyerrors.ts`).
- **Your results are saved, not just your code.** `.ipynb` files carry their
  tables (`text/html` plus a lossless ExcelTools mime) and charts
  (`image/png`), so reopening one shows the results without re-running — and it
  still opens in real Jupyter.
- **Results go back to Excel.** Every table result carries **Copy** (pastes
  into a spreadsheet as cells, not one blob), **CSV** and **Excel**; charts
  carry **Save image**. **Export** puts *every* table result into one workbook,
  a sheet per step — the thing you actually hand over. A result you can see but
  can't take anywhere gets retyped, and retyping is where errors come from.
- **Sort a result by clicking its header** — ascending, descending, then back
  to the original order. Blanks sink to the bottom either way, because missing
  data is not the smallest value.
- **An empty result says so.** A filter that matches nothing shows *"No rows.
  The step ran without error — nothing matched"*, not a bare grid that looks
  broken. For a reconciliation, nothing is often the answer you wanted.
- **Name the analysis.** The name rides inside the `.ipynb` and names every
  file it produces, so *Q1 GST reconciliation.ipynb* beats `notebook.ipynb`
  when someone opens the folder in six months.
- **Recovery knows what it needs.** A restored draft remembers the tables its
  code refers to, tells you so on the staging screen, and pre-fills those names
  when you re-add the files — so the restored steps run instead of failing on a
  table that got named differently.
- **Figures read like figures.** Numeric columns in a result are grouped and
  right-aligned in your own locale (`16,43,552` on an Indian machine,
  `1,643,552` on a US one), with tabular digits so a column can be read down
  and a stray order of magnitude stands out. Display only — exports carry the
  raw values.
- **Results are tables, not `repr`.** A plain Python list of dicts, list of
  rows, or a dict of totals renders as a grid with exports — you don't need
  pandas to get a readable answer.
- **The chrome gets out of the way.** Once tables are registered, the drop
  area shrinks to a one-line summary of what's loaded and the heading goes
  compact — about 250px of screen back, reversible with *Add more files*.
- **Fold anything.** Collapse a cell's code (its first line stays as a label)
  or its results; the state round-trips through the same `.ipynb` fields
  Jupyter uses. Errors are never folded away.
- **Crash recovery, and undo.** Work is kept in this browser as you type and
  offered back if the tab dies; a deleted cell leaves an **Undo** in the gap it
  came from. Nothing leaves the device.
- **Add a step where you are.** Hovering a cell reveals *＋ Code*, *＋ Note*
  and *⧉ Duplicate* in the gap below it, so building in the middle of a
  notebook doesn't mean adding at the end and pressing ↑ four times.
- **A Stop button that works**, implemented honestly: it restarts the engine and
  re-registers your tables, and tells you the variables are gone.
- **Click a column name** in the **Your data** panel to drop its exact spelling
  into your code — no transcribing headings with trailing spaces. Each column
  shows its kind and how many cells are blank, so you know before you total it.
- **Types are decided at import, not guessed at.** Column names carry as much
  information as their values: `Invoice No`, `GSTIN` and `Cost Code` stay text
  however numeric they look, a `Month` of 1–12 is a period rather than a
  quantity, and money stays money. A name can only ever move a column *out* of
  arithmetic — the wrong guess in the other direction is a silently wrong total.
  Dates arrive as real dates and blanks as missing values. Text such as
  `03/04/2025` is read in your region's order, as Excel does: day first in India.
  Unlike Excel, one `04/15/2025` settles the whole column, so it is never half dates
  and half text. The panel says which way a column was read, and *Date, day first*
  or *Date, month first* changes it. `Yes` and `No` stay as written.
- **Nothing goes blank in silence.** Every value is looked at before a type is
  chosen. If a column of figures has an `N/A` in it, the *Your data* panel says so
  and gives the value, and you decide.
- **Run all starts from your files as loaded**, so running it twice gives the same
  answer and a step cannot lean on code that is no longer there. A result whose
  code or data has changed since it ran is marked, and Export asks before using it.
- **Export is checked.** The workbook is opened again and its rows and totals are
  compared with the notebook. The result is shown on screen.
- **In memory** tab shows every table and value Python is holding; the column
  list filters when a table is wide.
- Colour is semantic and always paired with text: a cell's left stripe is green
  when it ran, amber while running, red when it failed; results are labelled
  and tinted by type (printed, table, chart, error).
- Syntax highlighting, auto-indent, bracket closing, comment toggling and
  Jupyter's keyboard shortcuts, in ~200 lines and **zero new dependencies**.
- The toolbar stays pinned while you scroll, so **Stop** is always reachable,
  and **Clear results** strips every output before you share the file.

Why not embed JupyterLite (official, Pyodide-based, also static files)? It
can't see your workbook — it owns its own kernel behind its own virtual
filesystem, so you'd export a file and re-import it into a second app — and its
JupyterLab UI assumes a user who knows what a kernel is. Full reasoning in
[`docs/TECH_DECISIONS.md`](docs/TECH_DECISIONS.md#decision-12--build-the-notebook-dont-embed-jupyterlite).

## Architecture

Match the engine to the tool — nothing heavy is paid for until it is used:

| Tier | Tools | Engine | Loaded |
|------|-------|--------|--------|
| **Light** | convert, merge, split, clean, dedupe, compare, recipes | SheetJS (`xlsx`) | up front (small) |
| **PDF** | pdf tables | pdf.js (`pdfjs-dist`), worker bundled same-origin | lazily on first use, then cached offline |
| **SQL engine** | query, pivot | DuckDB-WASM | lazily on first use, then cached offline |
| **Python engine** | python notebook | Pyodide (Python 3.14 + pandas + matplotlib) | lazily on first use, then cached offline |

> The Python engine required adding `'unsafe-eval'` to the CSP (Pyodide's
> Emscripten glue evals at init). The no-exfiltration guarantee
> (`connect-src 'self'`) is unchanged and CI-enforced — rationale in
> [`docs/SECURITY.md`](docs/SECURITY.md).

- All spreadsheet parsing runs in a **Web Worker** — the UI never freezes.
- Each tool is a lazily-loaded chunk; the ~40 MB DuckDB engine is excluded from
  the PWA precache and runtime-cached on first Query/Pivot use, so light-tool
  users never download it (precache is ~760 KiB — app code, styles and fonts).
- **Native Excel Tables** are extracted directly from the xlsx zip
  (`src/core/tables.ts`) since SheetJS doesn't surface them; tables register into
  DuckDB with exact per-column types via a typed-CSV load
  (Arrow was rejected: its codegen needs `eval`, which our CSP forbids).
- The service worker **self-heals across deploys** (`skipWaiting` +
  `clientsClaim` + `cleanupOutdatedCaches`), and a stale lazy-chunk fetch
  triggers one guarded auto-reload — returning users always get the current app.

Full rationale: [`docs/TECH_DECISIONS.md`](docs/TECH_DECISIONS.md).

## Quality

- **394 unit tests** (Vitest) over the pure modules — transform, validation, zip,
  tables, source, plus the notebook's `.ipynb` round-trip (results included),
  error translation, draft storage and syntax highlighting — and **125 E2E tests**
  (Playwright): one per tool, Excel-Table import, staged rename + schema, a
  **no-external-requests privacy guard**, and the notebook's save/reopen,
  recovery and plain-English errors.
- CI (`.github/workflows/test.yml`) runs typecheck + unit + E2E on every PR and
  push to `main`; deploys only happen from `main`.
- Measured performance limits (soft warn 25 MB, hard cap 100 MB) —
  [`docs/PERFORMANCE.md`](docs/PERFORMANCE.md).
- Documented format-fidelity boundaries — [`docs/FIDELITY.md`](docs/FIDELITY.md).
- Security & privacy attestation — [`docs/SECURITY.md`](docs/SECURITY.md).
- **Full security audit and hardening plan** —
  [`docs/SECURITY-PLAN.md`](docs/SECURITY-PLAN.md): threat model, every finding
  with a severity, what was fixed, and what is still open.
- **Approval pack for a reviewing partner and an IT administrator** —
  [`docs/SECURITY-APPROVAL.md`](docs/SECURITY-APPROVAL.md): plain-English risk
  register, checks anyone can run in fifteen minutes without reading code, and
  what is still open.

## Develop

```bash
npm install
npm run dev        # dev server
npm run build      # → dist/ (static, self-contained)
npm run preview    # serve dist/ locally; test PWA + offline in DevTools
npm run test       # 394 unit tests (Vitest)
npm run test:e2e   # 125 E2E tests (Playwright, against the production build)
npm run package    # → exceltools-offline.zip (offline distributable)
npm run typecheck
```

## Deployment

**GitHub Pages (automatic):** `.github/workflows/deploy.yml` builds and
publishes on every push to `main`. One-time setup if forking: Settings → Pages →
Source → **GitHub Actions**.

**Offline distributable:** `npm run package` bundles the app, the capability
spike, and a zero-dependency local-server launcher into
`exceltools-offline.zip` (~16 MB). On a target PC: unzip, run `python serve.py`
(or `node serve.mjs`), and the full suite runs at `http://127.0.0.1:8000/` — no
internet, no install. The build uses a relative base, so any internal static
host or network share also works. See [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md).

## Design

Warm "register" theme. The shell is **exactly one viewport tall and never
scrolls**: a slim app bar (brand, tool switcher, file context, status, privacy
badge, help), a **Your data** panel on the left, and one working surface — each
scrolling inside itself. Density follows viewport *height*, so a short laptop
panel tightens up without anyone configuring it. The eleven tools live behind the
switcher, which lists them all with descriptions; a Playwright test asserts that
no tool pushes its first control below the fold at 1366×768. Typography is
**IBM Plex**: Serif for headings, Sans for the interface and tables, Mono for code.
Its digits share one width, 1, l and I look different, and it has "₹". All are
**self-hosted** (offline-safe, CSP-clean).
Colour is semantic: green = primary action / trust, gold = the SQL-engine tier
and review, amber = a column with blanks in it, red = error — always paired with
text. Data grids auto-fit column widths and support drag-to-resize. Verified at
desktop, laptop, tablet and 390 px mobile with no horizontal overflow.

## Roadmap

- **Phases 0–4** — ✅ foundation, shell, six light tools, DuckDB tier, design
  system, in-app help, offline packaging
- **Phase 5** — hardening ✅ (tests, CI gate, security attestation, measured
  perf limits, fidelity docs) · **remaining:** real-PC spike + pilot + v1.0 —
  see [`docs/PHASE5-PLAN.md`](docs/PHASE5-PLAN.md)
- **Later** — extending the table/column setup (`SourceSpec`) to the remaining
  tools
