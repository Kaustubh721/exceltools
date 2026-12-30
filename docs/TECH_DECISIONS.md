# Tech Decisions (Phase 0)

This is the locked set of engineering decisions the rest of the project builds on.
Change these only with a follow-up note here explaining why.

## Goal recap

An all-in-one suite of **light** and **intermediate** Excel tools that runs
**fully offline on work PCs**. No backend, no uploads — every byte of a user's
spreadsheet stays on their machine. Distributed as static files (folder,
internal static host, or PWA install).

## Decision 1 — Fully client-side, static bundle

- No server, no API. The whole app is HTML + JS + CSS + WASM served statically.
- Strong privacy story: the browser blocks requests to other sites (CSP
  `connect-src 'self'`, workers included: Decision 26).
- Deploys from a network share, internal static host, or PWA install with no
  admin rights.

## Decision 2 — Two-tier engine strategy

Do **not** force every tool through one runtime. Match the engine to the tool.

| Tier | Tools | Engine | WASM? | Payload |
|------|-------|--------|-------|---------|
| **Light (Tier 1)** | convert, merge, split, dedupe, compare, view | **SheetJS (`xlsx`)** | No (pure JS) | ~1 MB |
| **Intermediate (Tier 2)** | query, pivot, clean+, calc, charts, big files | **DuckDB-WASM** (primary), Pyodide (only if pandas/Python genuinely needed) | Yes | 10–30 MB |

Rationale:
- SheetJS ships now, is tiny, and covers all the high-demand light tools.
- DuckDB-WASM is smaller and faster than Pyodide for tabular ops, and SQL is a
  natural fit for clean/join/aggregate. Preferred intermediate engine.
- Pyodide is held in reserve for tools that truly need the pandas/numpy
  ecosystem; its ~10–30 MB cost is only paid if such a tool is opened.

## Decision 3 — Lazy-load the heavy tier

The intermediate WASM engine is **never** loaded on startup. It loads on first
use of a Tier-2 tool (dynamic `import()` + separate rollup chunk). Tier-1 users
pay ~1 MB, not ~30 MB.

## Decision 4 — All parsing off the main thread

Spreadsheet parsing is CPU-bound and can freeze the UI. All parse/serialize work
runs in a **Web Worker** (`src/workers/parser.worker.ts`) behind a typed
request/response harness. The main thread only ever touches UI state.

## Decision 5 — Build tooling: Vite + TypeScript (vanilla)

- **Vite** — fast dev, first-class Web Worker + WASM + PWA support, static output.
- **TypeScript** — the parser/worker message contracts are worth typing.
- **No UI framework** — keep the bundle small and the shell dependency-light. A
  framework can be revisited if Tier-2 UIs get complex; not needed for Phase 0/1.
- **vite-plugin-pwa (Workbox)** — auto-generates the offline precache manifest,
  which is exactly what robust offline loading needs.

## Decision 6 — Relative base + strict CSP

- `base: './'` so the bundle runs from any path depth, share, or internal host.
- CSP forbids all external hosts. `script-src` includes `'wasm-unsafe-eval'`
  (required to compile WASM); `connect-src 'self'` blocks requests to other sites
  (Decision 26 for workers).

## Decision 7 — Native Excel Table extraction from the zip (post-Phase 4)

SheetJS community (`xlsx@0.18.5`) does not expose Excel Tables (ListObjects) on
parse. We extract them ourselves: `fflate.unzipSync` on the `.xlsx` buffer, then
targeted regex over `xl/tables/tableN.xml` (name, `ref` range, columns) mapped to
sheets via the rels chain (`src/core/tables.ts`). The parser worker slices each
table's range so surrounding title/junk cells are ignored. Regex is acceptable
here because the schema is small and flat, and Web Workers have no DOMParser.

## Decision 8 — Typed-CSV registration instead of Arrow (CSP)

The first design registered user-configured tables into DuckDB via
`insertArrowTable` (true no-CSV path). **Rejected:** `apache-arrow`'s builders
use `eval`/`new Function`, which our CSP (`script-src 'self' 'wasm-unsafe-eval'`,
deliberately *not* `unsafe-eval`) blocks at runtime. Rather than weaken CSP, we
register through `read_csv_auto(..., all_varchar=true)` and `CAST` each column to
its resolved type in a `CREATE TABLE AS SELECT` (`insertTable` in
`src/core/duckdb.ts`). Same exact-types result, zero new dependencies — and the
block itself is evidence the CSP works.

## Decision 9 — Self-healing service worker

`registerType: 'autoUpdate'` alone let an old cached shell survive deploys and
reference removed chunk hashes ("Failed to fetch dynamically imported module").
Fixed with `skipWaiting` + `clientsClaim` + `cleanupOutdatedCaches`, plus a
one-time guarded reload on `vite:preloadError` (`src/main.ts`) and on
chunk-fetch-looking mount failures (`src/app/shell.ts`).

## Decision 10 — Python tier on Pyodide; CSP relaxed to allow it

A Python (pandas) analysis tool was added on **Pyodide** (Python 3.14 in wasm),
lazy-loaded like DuckDB and self-hosted under `/pyodide/`
(`scripts/pyodide-assets.mjs` stages core from node_modules and
downloads the pandas wheel set. An offline dev box falls back to pure Python.
CI retries, then stops the build: the CDN once refused a build machine, and a
deploy that day would have taken pandas off the live site with only a warning). Spike-verified: Pyodide's
Emscripten glue **requires `eval`**, so `script-src` now includes
`'unsafe-eval'` — an explicit, user-approved tradeoff documented in
`docs/SECURITY.md`; `connect-src 'self'` (the exfiltration block) is unchanged
and CI-enforced. The worker exposes each registered table as
`tables["name"]` (list of dicts) and, when pandas is present, `df_<name>`
DataFrames; user code assigns `result`, which is converted back to a grid.

## Decision 11 — Jupyter-style notebook runner + Agg charts

The Python tool became a **notebook**: cells with persistent globals (already a
property of the Pyodide worker), Jupyter display semantics (per-cell
stdout/stderr capture via `setStdout`, last-expression display via an `ast`
split of the final `Expr`), outputs classified as DataFrame→grid,
matplotlib figure→PNG (`Agg` backend + `savefig`→base64 — no interactive
backend, which suits a static, offline app), else `repr`. Markdown cells use a
dependency-free regex renderer (input HTML-escaped first). Notebooks save/load
as **nbformat 4** (`src/core/notebook.ts`) so files round-trip with real
Jupyter. matplotlib and its wheel set ride the same staging as pandas
(`scripts/pyodide-assets.mjs`); on a dev box each capability degrades
independently when wheels are absent.

## Decision 12 — build the notebook, don't embed JupyterLite

The obvious move once the notebook needed to grow up was to adopt
**JupyterLite** — official, Pyodide/WASM, static files, no server, and it would
satisfy the security constraint just as this app does. We rejected it for two
reasons that only show up from the users' side.

**It cannot see the workbook.** `src/core/python.ts` injects each registered
sheet into the kernel as a named DataFrame, and the schema rail shows the
accountant their real columns and types before they write a line. JupyterLite
owns its own kernel behind its own virtual filesystem, so the flow becomes
*export a file, then import it into a separate app*. That is the boundary, not
an integration detail.

**It is an IDE for data scientists.** Kernel menus, a file browser, a command
palette, `%magics`, an extension manager and raw tracebacks all assume a user
who knows what a kernel is. Our users are accountants; every one of those
surfaces is a support ticket, in chrome that matches none of the other tools.

Adopting it would also have meant vendoring a second SPA (its own service
worker, routing and dependency tree) into a suite whose pitch to a firm's
security team is that it can be audited end to end, and roughly doubling the
offline zip that already carries Pyodide + pandas + matplotlib. It would not
even have bought a working Stop button: reliable Pyodide interruption needs
`SharedArrayBuffer` → cross-origin isolation → COOP/COEP headers, which neither
GitHub Pages nor a `file://` copy can set.

So the notebook is ours, and the effort went where upstream Jupyter offers
nothing: **plain-English error translation** (`src/core/pyerrors.ts`), **crash
recovery** (`src/core/nbstore.ts`), a **schema handoff** that hands the whole
data shape to an AI assistant in one click (`schemaTextForAI`), and **outputs
that survive a save** — tables as
`text/html` plus a lossless ExcelTools JSON mime, charts as `image/png`, so a
reopened notebook shows its results without re-running, and still opens in real
Jupyter. Stop is implemented honestly as *terminate the worker, boot a new one,
re-register the tables*, and says so in the UI.

Cells own their DOM: `src/tools/python.ts` builds each cell once and updates it
in place, rather than re-rendering the notebook on every action. That is what
makes typing, selection, scroll position and focus survive a run — and it was a
prerequisite for everything above, not a polish item.

## Decision 13 — the screen belongs to the work

A tool's heading, blurb, help panel and drop area are onboarding: useful for
thirty seconds, then pure overhead. Measured on a 1080px laptop they pushed the
first cell to y≈650. So they collapse (`src/ui/toolchrome.ts`): once tables are
registered the drop area becomes a one-line summary of what is loaded and the
heading loses its blurb, both reversible. The toolbar is pinned, so **Stop** is
reachable from anywhere in a long notebook.

Results are the other half. Each one is labelled with what it is and how big it
is, tinted by type (printed / table / chart / error), and foldable — folded
state travels in the same `.ipynb` fields Jupyter uses (`jupyter.source_hidden`,
`collapsed`), so a notebook folded here opens folded there. Errors sit outside
the fold; hiding the thing that went wrong is never the right default.

Every table result carries **Copy / CSV / Excel** (`src/ui/resultactions.ts`),
reusing the parser worker's serializer. This is the difference between a tool
and a demo: an accountant who cannot get the answer back into a spreadsheet
will retype it, and retyping is where errors come from. Copy writes TSV
specifically, because that is what pastes into cells rather than one blob.

For the same reason the worker now recognises plain-Python tabular shapes — a
list of dicts, a list of equal-length rows, a dict of totals
(`_xt_to_table`) — and renders them as grids with exports instead of one long
line of `repr`. Without pandas staged, that is the difference between a usable
answer and an unreadable one.

## Decision 14 — the recipe library was removed; the schema handoff replaced it

The notebook shipped with a **recipe library** (`src/core/snippets.ts`): cards
like `Total {value} by {group}` with the columns as inline dropdowns, which
emitted runnable pandas using the user's own column names. It was
parameterised rather than fixed, precisely so "totals by entity, not status"
did not cost a Python edit.

It is gone. Two reasons, both about the audience. First, it was a **second UI to
learn** sitting on the work surface — a grid of cards, each with its own
dropdowns, above the cells — for a tool whose whole premise is that the cell is
where you work. Second, it could only ever cover the handful of steps we thought
of; the moment a user wanted the eleventh, they were back at a blank cell with
no more help than before.

**Copy for AI assistant** covers the same need without either limit. One click
puts every table, column, type and profile into the clipboard as text; the user
describes what they want in plain English to whichever assistant their firm
already allows, and pastes the code back. It is unbounded, it costs no screen
space, and it does not pretend to be a query builder. The heuristics the recipes
relied on (never total an identifier, never total a date) live on in the column
profiles that handoff text carries.

A schema is not always enough. An assistant told a column is `VARCHAR` will
write code that breaks on `31-03-2025`, on `1,200.50`, on `₹ 1200` — the format
is invisible in the type. So there is a second button, **Copy with first 5
rows**, which adds a sample of each table under its columns.

It is deliberately a *separate button* rather than a checkbox on the first one.
The default copy contains no cell values at all; the sample copy contains real
client data, and the difference has to be a choice the user makes by clicking,
not a setting they might leave as they found it. The toast says so in plain
words, five rows is a preview rather than a dump, and long free-text cells are
truncated at 60 characters. Nothing is transmitted either way — this is the
system clipboard, and where it goes next is the user's decision, which is
exactly why the two options are labelled for what they carry.

Sorting was built alongside the recipes and stays. Clicking a result's column header sorts it —
ascending, descending, then back to the file's own order — with blanks pinned
last in both directions, because a missing figure is not a small one, and ties
broken by original position so the order is stable. It lives in the shared grid
behind an opt-in flag (`sortable`) for the same reason as the formatting: a
conversion preview should show the file as it is.

Two display decisions belong with it. Figures in a result grid are digit-grouped
and right-aligned with `tabular-nums`, in the *viewer's* locale — an Indian
machine gets `16,43,552` without us guessing — because a column of finance
figures that cannot be read down is not a result. It is opt-in per grid
(`formatted`) so the conversion previews keep showing values exactly as
stored, and it is display-only: exports carry raw values. Note that enabling it
also changed how wide the column must be — tabular digits are wider than the
grid's proportional average, so `fitWidth` measures formatted numbers at their
own rate, or the grouping truncates the very figures it was added to clarify.
(Decision 23 widened this: all grids now put numbers on the right, and widths are
measured with the font itself.)

Finally, an empty result. `_xt_to_table` now treats an empty list, tuple or dict
as a table with no rows rather than letting it fall through to `repr`, so a
filter that matched nothing renders as *"No rows — the step ran without error"*
instead of `[]`. For a reconciliation, nothing found is frequently the answer;
it should not look like a failure. The pandas path already carried the column
names in that case, so they are shown.

## Decision 15 — formatted exports copy the source XML

SheetJS community reads values but not styles, so every `.xlsx` the tools wrote
came out bare. ExcelJS was the obvious library to add. It was rejected: it loads
the whole workbook as objects and rewrites it, which costs memory on large dumps
and adds a dependency tree to a suite whose pitch is that it can be audited.

Instead the parser records which source row each data row came from
(`SheetOrigin`), the tools pass that along, and `src/core/styled.ts` copies the
matching `<row>` and `<c>` elements into a new package. It uses `fflate`, which
was already here. A split into 500 files takes about as long as it did before.

The source `File` is read again at export instead of being held in memory. If it
was changed on disk in the meantime, the browser refuses the read and the user
is asked to add it again.

## Decision 16 — finished files are opened again and checked

After each download the app reopens the output file, counts its rows, totals its
columns and compares them with the input (`src/core/evidence.ts`,
`src/core/measurefile.ts`). Checking the data in memory would only prove that the
app agrees with itself. The result is shown on screen, with SHA-256 fingerprints
of the files, and can be copied as text. It is never added to the output file.
Outputs over 40 MB, Markdown and HTML are not reopened, and the panel says so.

These checks catch lost rows and changed amounts. They do not prove that the
right column or rule was chosen.

## Decision 17 — recipes have a fixed order

A recipe always runs clean, stack, remove duplicates, split. A free-form recorder
across tools was considered. It would need every tool to describe its settings in
a common form, and it would let a user save an order that gives a wrong answer,
such as removing duplicates before the spaces are trimmed. Columns are saved by
name, so a moved column does not break a recipe and a missing one stops it.

## Decision 18 — the notebook loads by column and restarts from the files

Tables used to reach Python as rows of JavaScript values. A blank arrived as
JavaScript's `null`, which pandas does not see as missing, so any column with a gap
could not be added up. Tables now cross as JSON columns, with the date columns
named, and the row count is compared on arrival. The Python side lives in
`src/workers/runtime.py`, an ordinary file that system Python can run.

Cells have their own set of names, apart from the engine's. Run all clears that set
and puts the tables back as loaded. Carrying on from memory, as Jupyter does, meant
`df["Amount"] *= 1.18` was applied again on each run.

A column's type is decided from every value (`detectColumn` in
`src/core/coltype.ts`). A column that is nearly numbers or dates stays text and the
user is told why. Choosing a type by hand can blank a value it cannot read, and
that is counted and reported.

pdf.js is loaded from its `legacy` build. The normal build calls functions that
Chrome 131 does not have, and PDF tables found nothing there.

## Decision 19 — base tables are cleaned in recorded steps, and results tie back to them

Query and the notebook share one layer (`src/core/prepare.ts`). A table is the rows
from the file, a list of steps, and the types. The steps always run again from the
file's rows, so one can be changed later and its effect stated. Cleaning in SQL or
code still works, but leaves no count of what it removed.

`src/core/sanity.ts` compares a result with the tables it names. Columns are matched
by name, or by an equal total when no name matches. A higher total is flagged. A
lower one is only stated, because a filter is a normal reason for it. The checks do
not follow the logic of the code. They can miss an error that leaves the total right.

**Dates written as text** follow the region's order, as in Excel. A browser cannot see
the Windows region setting, and Chrome often reports American English on PCs in
India. So month first needs both American English and an American time zone. If only
the other order fits every value in a column, that order is used.

## Decision 20 — saved queries match files by column name

A saved query (`src/core/savedquery.ts`) is run on a different file each month. Exports
gain and move columns, so the notebook's rule (same columns, same order) would refuse
most of them. Steps follow their column by name. If the column has gone, the step is
left out and reported, never moved to a similar column. If two files fit a table equally
well, the app pairs them and tells the user to check the names.

Types found from the values are found again each time. Two are kept: types the user
chose, and day-first or month-first order. A month with no date after the 12th cannot
prove its order again.

## Decision 21 — the panel lists tables, and the table view holds the detail

The data panel used to show every column with its counts and notes. With three ordinary
tables, 4 of 41 columns were in sight. The panel now has a short entry for each table,
and column names behind an arrow, because code has to spell them exactly.

Selecting a table opens it over the work area (`src/ui/tablemanager.ts`), hiding the
notebook or query until the user goes back. Column figures (`src/core/colstats.ts`) are
shown only where they mean something: no total for invoice numbers, and no first and last
in the alphabet for names. A number series held as text does get a range.

## Decision 22 — the health check reports, and the user decides

`src/core/health.ts` looks for what an auditor would test first. No library was used:
data profilers are Python or server tools, and none knows a voucher series or a vendor's
bill number.

It assumes one row is one entry. Where the data says otherwise, a check stays silent or
says it was not made: a bill number repeated on many lines is not a duplicate, and
numbers less than half used are not a series. Limits are set to be quiet: 5% of a column
for rare values, and ten times the usual spread for large amounts.

Nothing is removed by itself. A cleaning step is offered only for rows repeated in full,
total and heading rows, and extra spaces. Two entries that differ only in their number
may both be right.

## Decision 23 — IBM Plex, and two ways to show a value

The home page heading and the notebook title were not shown in their own font. Two of
its files held accented letters only, so the browser fell back to Georgia without a
word. A test now asks the browser which font it drew with.

IBM Plex replaced all three fonts. Source Sans, Public Sans and the old Instrument Sans
were set side by side on the same GSTINs and amounts. In Plex, 1, l and I differ, digits
share one width without a setting, and "₹" is included. The files are unmodified, since
the name "Plex" is reserved for those.

Grids show values in one of two ways. Convert shows them as stored, because what the
file will hold is the question there. Every other grid is set out to be read: commas,
two decimals where any amount has paise, and "01 Apr 2025". In both, numbers sit on the
right, so a number held as text stands out. Copies and downloads always hold the raw
values.

References, codes and years get no commas and no total. The column name decides, SAP's
short names included. Where it says nothing, the values do (`isMeasure` in
`core/coltype.ts`): whole numbers from 1950 to 2099 are years, and long numbers of one
length are references. This is a guess. A count of 2,025 in a column with no telling
name shows without its comma.

There are six text sizes: 12, 13, 14, 16, 20 and 28. The privacy page alone has a larger
title. Bold is for titles, main buttons, table headings and what needs a look. On a
touch screen, boxes that take typing use 16, because an iPhone zooms in on anything
smaller.

## Decision 24 — What client files do that samples do not

Files were made in the shape of an SAP vendor ledger, a Tally day book, GSTR-2B and a
bank statement. They showed two faults that tidy samples had not.

- **Headings in two rows.** GSTR-2B has "Invoice Details" over four columns, and
  "Taxable Value" in the upper row alone. The title was taken as the heading, so the
  amounts stayed as text. The two rows are now read as one set of names, only when
  together they fill the columns and one alone does not. A merged file gets the full
  names. Split, Clean and Dedupe keep both rows as they were.
- **A total with no label.** SAP puts one at the foot, and it doubled the column total.
  The health check now finds a row of figures alone that equals the rows above it.

These are made-up files, not client files. The rules are strict so that a miss is more
likely than a wrong change; the header row can be chosen by hand.

## Decision 25 — A table is named after its file and sheet

In SQL and the notebook, every sheet of a workbook was offered the file's name, so two
sheets became `by_product_sales` and `by_product_sales_2`. Nobody can tell from that
which is which. The rule now, in `core/tablename.ts`, is file and sheet, with a capital
on each word: `By_Product_Sales_GLs`. A file with one sheet gives the file's name alone,
and so does a sheet that has the file's name. An Excel Table gives its own name in place
of the sheet's.

The box shows the name exactly as it will be registered, and a name that is typed keeps
its capitals. SQL ignores capitals and Python does not, so two names that differ only in
capitals are never given out. A table called "Order" becomes `Order_table`, because SQL
does not take `order` without quotes. Names saved in a query or a notebook are kept.

## Decision 26 — Workers start from a blob

A policy in a `<meta>` tag does not reach a worker started from its own address. SQL and
Python run in workers, so they could contact any site. A header would settle it, but
GitHub Pages cannot send one. By the web standard, a worker started from a blob takes
over the page's policy (tested in Chromium only), so `core/sealed-worker.ts` starts each worker with a two-line script
that loads the real one. It also removes `Worker` inside, or code there could start an
uncovered one, and `caches`, which holds the saved copy of the app.

The cost: DuckDB can no longer fetch its add-ons, so SQL has no JSON or Excel functions.
They were third-party code, downloaded while in use. If they are needed, the add-on
files should be shipped with the app.

## Decision 27 — A file is added once

Each tool used to read its own copy of a file, and forgot it when the user left. Now
`core/workspace.ts` holds the files of the session. A tool calls `openFile` where it
called `parseFile`; the drop area offers what is already there. Nothing opens by itself:
which file a tool works on is the user's choice.

**What counts as the same file** is the name and every byte (SHA-256), never the name
alone. January's `GL.xlsx` and February's are two files. A corrected file under the old
name is a new one, and takes the place of the version it was saved over.

**Memory.** Rows take about 36 bytes a cell, and the `File` itself is only a link to the
disk. So every file stays listed, and the rows are kept for the latest ones up to 6
million cells, about 200 MB. A file past that is read again when it is next used. Query
and Python still hold their own copies of registered tables, as their engines must.

**A file that changes on disk** is used as it was added, with a warning. Refusing it would
strand work in progress, and reading the new version unasked would change figures.

Merge and Recipes no longer take the same sheet of the same file twice, because a second
click would double every total. Pivot had been clearing the whole SQL engine when it
loaded a file, which deleted the tables of Query; it now has one table of its own.

## Decision 28 — A result carries its path

A result can be opened in the next tool without a download (`ui/passon.ts`). It joins the
list of Decision 27 as an entry with no file behind it, so no tool had to learn a second
way to open things.

**The path travels with the rows** (`core/trail.ts`): the files at the start, and for each
tool what it did, rows in and out, and whether they agreed. It is built from the same
record the Checks panel uses. If a step did not agree, every later result says so. SQL,
Python, Pivot and Compare make new tables, so their rows cannot be counted against those
that went in. For them the path gives the counts and claims no agreement.

**Results are never let go of to save memory**, as there is no file to read them from
again. The user is told when they pass 200 MB. The same work done again takes the place of
its first result.

**What chaining broke, now tested** (`tests/unit/chain.test.ts`). A formatted export
copies cells from the original file, so it has to be told of every change since:

- a "whole sheet" export would have brought back rows an earlier tool had removed;
- a second cleaning forgot the changes of the first;
- another header row put changes on the wrong rows.

**Not kept:** the formatting of a merged table that is merged again. Its cells lie in
several files, and following them twice was not worth the code. The app says so.

## Decision 29 — One file opens by itself

The first user to bring a file from another tool stopped at the list of Decision 27. The
label said "Already added", which reads as done, and the file did not look like a button.
The tests had missed it, because a test knows where to click.

**With one file there is nothing to choose, so it opens** (`ui/dropzone.ts`). This happens
only on arriving at a tool that is empty. "Open another" and "Discard these files" lead to
the same drop area, and must not be answered with the file the user has just put aside.
Compare fills File A only.

**With several, each has an Open button.** A file the tool has open is not offered again.
Until there is a file, the tool shows three short steps (`steps` in `app/registry.ts`).

A file can now reach Query unasked, so Query has *Discard these files*, as Python had.

## Decision 30 — An error is a value that says so

The spreadsheet library gives no value for an error cell, so the app read `#N/A` as a
blank. Totals left it out and the checks said "All agree", which was true of the blank.

**The error is now kept as its own text** (`core/errors.ts`), changed in the one place
that reads files. Every tool then carries it without knowing about it, as it carries any
text. Three places do know: a file is written with a real error cell, a column of figures
with an error in it is still a column of figures, and cleaning leaves it alone.

**The warning is made in `buildEvidence`, not by each tool**, so that a tool added later
cannot forget it.

**Total rows stay in by default.** The search for them is the one the health check had
(`extraRows` in `core/health.ts`). It goes by words and by sums, so it can be wrong, and a
row left out by mistake is worse than one kept with a warning. Rows left out are counted
and totalled in the checks like any others.

**Pivot now loads the engine on Build, not on opening a file.** The value column is read as
figures beside the original column, so that grouping by it still shows what the file has.
Its download has a Checks panel, with the sum of the groups against that of the column.

**Merge names its three source columns clear of the file's own.** A merged file merged
again has "Source Row" already, and two under one name could not be told apart. Recipes
keep the single Source column, because saved recipes may split or match on it.

## Open risks carried into later phases

1. **Deployment on locked-down PCs** — CSP overrides, `file://` WASM restrictions,
   or blocked service workers. *Validated by the Phase 0 spike; must be re-checked
   on a real target machine.*
2. **Excel fidelity** — no library round-trips 100% of Excel (VBA, pivot caches,
   some conditional formatting). Acceptable for a tools suite; flag per-tool.
3. **Browser memory ceiling** (~2–4 GB) — multi-million-row files can OOM.
   DuckDB-WASM handles large data best; document limits in Phase 5.
