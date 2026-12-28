# Security & Privacy (Phase 5.3)

ExcelTools processes spreadsheets **entirely on the user's device**. This document
states what that means technically and how it is enforced and tested.

> **Getting it approved?** [`SECURITY-APPROVAL.md`](SECURITY-APPROVAL.md) is the
> same material written for a reviewing partner and an IT administrator, with
> checks they can run themselves and an honest register of what is still open.
> The `xlsx` advisories it used to disclose are closed (its §5).

## Data flow

- Files are read with the browser File API and processed in-page (Web Workers for
  SheetJS parsing; a DuckDB-WASM worker for Query/Pivot).
- No file, cell value, query, or filename is ever sent to a server — there is no
  server. The app is static files.
- Output is produced in-browser and saved via a local "Save as" download.

**Attested by test:** `tests/e2e/privacy.spec.ts` exercises the light and
intermediate tiers (including loading the DuckDB engine and running a query) and
fails if *any* network request leaves the origin. `tests/e2e/escape.spec.ts` goes
further: it tries to send data to another site from the page, from SQL, from Python and
from inside every worker, and fails if anything arrives. Both run in CI on every PR.

## Content Security Policy

Set in `index.html` and served with the app:

| Directive | Value | Why |
| --- | --- | --- |
| `default-src` | `'self'` | Same-origin only baseline |
| `script-src` | `'self' 'wasm-unsafe-eval' 'unsafe-eval'` | `wasm-unsafe-eval` compiles WebAssembly; `'unsafe-eval'` is required by the Python engine (see below) |
| `style-src` | `'self' 'unsafe-inline'` | App styles; inline needed for dynamic UI |
| `worker-src` | `'self' blob:` | Parser/DuckDB workers |
| `img-src` | `'self' data: blob:` | Inline icons and generated previews |
| `connect-src` | `'self'` | **Blocks all outbound fetch/XHR/WebSocket to other origins** |
| `object-src` | `'none'` | No plugins |
| `base-uri` | `'self'` | Prevents base-tag hijacking |
| `form-action` | `'none'` | No form can be sent anywhere; `connect-src` does not cover forms |

`connect-src 'self'` is the load-bearing line: even if a dependency tried to phone
home, the browser would block it.

### Workers, and the gap closed in December 2026

A policy in a `<meta>` tag covers the page. **It does not cover a worker started from
its own address**, which follows the headers its script came with, and GitHub Pages
sends none. Until December 2026 this document said data could not leave. That was wrong:
SQL such as `COPY … TO 'https://…'`, or Python that opened a web address, could send it
out. Nothing in the app did so, but code pasted into it could.

Every worker is now started by `src/core/sealed-worker.ts`, from a blob, which takes
over the page's policy. `Worker` is removed inside, so that code there cannot start a
second one outside it, and so is `caches`, so that it cannot change the saved copy of
the app. The tests run in Chromium, the engine of Chrome and Edge. Firefox and Safari
follow the same web standard but have not been tested. A unit test fails if a worker is started anywhere else. DuckDB's
own download of add-ons is switched off, so JSON and Excel functions in SQL are not
available.

**What the policy still does not cover:**

- Moving the page itself to another address. Only the app's own code runs in the page;
  SQL and Python do not, and cell contents are shown as text.
- Requests back to the site the app came from. On the hosted copy that is GitHub, which
  could see an address asked for, though no one else could. The offline copy has no such
  site.
- What a person copies or downloads. "Copy with first 5 rows" puts real rows on the
  clipboard, and pasting them into an online assistant sends them out.

**CSP proven in practice:** during the Excel-Table feature we attempted to use
`apache-arrow` for DuckDB registration; its code generation calls
`eval`/`new Function`, and the browser blocked it under the then-strict policy
(*"Refused to evaluate a string as JavaScript"*). We kept the CSP and switched to
a typed-CSV path instead (see `docs/TECH_DECISIONS.md`, Decision 8) — the policy
is not decorative.

### The `'unsafe-eval'` tradeoff (Python engine)

Adding the Python tool required `'unsafe-eval'`: Pyodide's Emscripten glue
evaluates strings at engine init (`ASM_CONSTS = eval(...)`) and cannot run
without it — verified by a spike that failed under the strict policy and passed
with the relaxation. Accepted deliberately, with these boundaries:

- `connect-src 'self'` still blocks traffic to other sites, in the page and, since
  December 2026, in the workers (see above).
- `script-src 'self'` still forbids loading any third-party script.
- What `'unsafe-eval'` concedes: if an XSS injection existed, injected code
  could use eval. The app renders all cell content HTML-escaped, has no server,
  and accepts no user HTML — the injection surface is minimal.

## Storage & caching

- **Nothing is ever uploaded.** Everything below stays inside this browser
  profile on this machine.
- **No spreadsheet file is persisted.** Files added live only in the memory of
  the tab. They stay there from one tool to the next, until they are removed under
  **Files** in the top bar, or the tab is closed or reloaded. Results kept for
  another tool are held the same way, with a note of the steps that made them. On a
  shared machine, close the tab.
- **Three things are kept, by design. First, the Python notebook draft.** So that a crashed
  tab or a closed window doesn't destroy an hour of work, the notebook keeps a
  copy of *itself* — cell code, notes, printed/tabular results, and how each table
  was cleaned (column names, and any value typed into a step) — under the
  `localStorage` key `exceltools.notebook.draft.v1` (`src/core/nbstore.ts`).
  Charts are excluded and tables are truncated to 50 rows, so it holds a
  fragment of results rather than a dataset; it is overwritten as you type and
  offered back on your next visit.
  - **Turn it off** with *Keep a draft in this browser* under the notebook
    toolbar — that deletes the stored draft immediately and stops further
    writes. Recommended on shared or kiosk machines.
  - **Clear it** at any time with *Discard* on the restore banner, or by
    clearing site data in the browser.
- **Second, the recipes a user chooses to save.** Nothing is written until
  *Save recipe* is pressed. The `localStorage` key `exceltools.recipes.v1`
  (`src/core/recipe.ts`) holds the recipe's name, its settings and the column
  names of the files. It holds no rows. **One case does hold cell values:** with
  the *Custom grouping* split, the values that were given a file name, such as
  vendor names, are part of the settings. The app says so on the screen.
  - **Clear it** with the ✕ beside the recipe, or by clearing site data.
- **Third, the SQL queries a user chooses to save.** Nothing is written until *Save
  query* is pressed. The `localStorage` key `exceltools.queries.v1`
  (`src/core/savedquery.ts`) holds the SQL, table and column names, cleaning steps and
  the user's own checks. It holds no rows. **It does hold what the user typed**, such as
  a vendor name in the SQL or a trial balance figure in a check. The app says so beside
  the button.
  - **Clear it** with the ✕ beside the query, or by clearing site data.
  - Nothing else writes to `localStorage`, `sessionStorage`, IndexedDB, or
    cookies, and nothing writes a cookie at all.
- The service worker (Workbox, `vite.config.ts`) caches **only application assets
  and the DuckDB engine** — never user files. Precache globs match app code,
  styles, fonts and icons; `runtimeCaching` matches the DuckDB chunk/wasm only.
- Sensitive values never appear in URLs (hash routing carries only tool ids).

## Dependencies (runtime)

All self-hosted; none loaded from a CDN at runtime.

| Package | Pinned | Role |
| --- | --- | --- |
| `xlsx` (SheetJS) | `0.20.3`, from `cdn.sheetjs.com` | Parse/serialize spreadsheets |
| `fflate` | `^0.8.2` | Zip multi-file outputs |
| `@duckdb/duckdb-wasm` | `^1.29.0` | In-browser SQL engine |
| `pdfjs-dist` | `^6.2.108` | Read the text layer of PDFs (PDF tables tool) |

`pdfjs-dist` is configured for reading only — `disableFontFace`, `useSystemFonts:
false` and `useWorkerFetch: false`, so it renders nothing and issues no request of
any kind. Its worker is bundled and served same-origin; a CDN `workerSrc` would be
blocked by `script-src 'self'`, which is the intended behaviour. PDF passwords are
passed to the reader for a single open and never stored.

Fonts (Spectral, Hanken Grotesk) and icons are bundled locally with their OFL /
Lucide licences in `docs/licenses/`; pdf.js ships under Apache-2.0
(`docs/licenses/LICENSE-pdfjs.txt`).

## Regression guards

- CI runs unit tests + the no-network E2E on every PR (`.github/workflows/test.yml`).
- Any change that adds an external request, weakens the CSP, or persists user data
  should update this document in the same change — and will trip the privacy test
  if it introduces off-origin traffic.
