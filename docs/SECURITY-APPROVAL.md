# ExcelTools — Security Approval Pack

**For:** the reviewing partner, and the IT administrator.
**About:** whether ExcelTools may be used on firm machines with client data.
**Version reviewed:** see `Version stamp` at the end. **Status:** no open library advisories (§5).

This pack is written to be read by someone who does not write software. Part A is
for the partner. Part B is a set of checks the IT administrator can run in about
fifteen minutes, without taking anyone's word for it. Part C is the technical
detail if anyone wants it.

Nothing here asks you to trust a claim you cannot check yourself. Where something
is unproven or unresolved, it says so.

---

## Part A — For the reviewing partner

### A1. What it is, in one paragraph

ExcelTools is a set of spreadsheet tools that runs **inside a web browser on the
user's own machine**. It converts, merges, splits, compares, cleans and de-duplicates
spreadsheets, and offers SQL and Python analysis over them. It is not a website that
receives your files, and it is not an installed application. It is a folder of files
that a browser reads locally.

### A2. The one risk that matters, and how it is addressed

The reason firms ban online spreadsheet tools is **exfiltration**: client data
leaving the machine. ExcelTools addresses this not by policy but by construction.

The application declares a browser-enforced rule (a Content Security Policy) that
permits it to talk to *no network address* other than the place it was
loaded from. This is enforced by the browser itself, not by the application's own
code, so a bug in the application cannot defeat it. There is also no server to send
anything to: the product is a folder of static files.

That claim is **tested automatically on every change**, in two ways. One test drives
the application through normal work and records every network request. Another tries to
send data to an outside address from the page, from SQL, from Python and from each
background process. If anything arrives, the check fails. See §B4 to watch this yourself.

> **Correction, December 2026.** Earlier versions of this pack said the rule covered
> everything. It did not. The background processes that run SQL and Python were outside
> it, so SQL or Python containing a web address could have sent data out. The
> application never did so itself. This is fixed, and the fix is tested. **If an
> earlier version was approved, or an earlier offline copy is in use, replace it.** Ask
> anyone who ran SQL or Python from an outside source whether it contained a web
> address.

### A3. What could still go wrong

An honest list. None of these are hypothetical excuses; they are the residual risks
you would be accepting.

| # | Risk | Severity | Position |
|---|------|----------|----------|
| R1 | A **known defect in a third-party spreadsheet-reading library** (see §5) could be triggered by a deliberately malformed file. | — | **Closed.** The library was moved to the vendor's patched version. |
| R2 | The user is **running arbitrary Python and SQL** by design. A user can write a slow or memory-hungry step and hang their own browser tab. | Low | Accepted. It affects one tab, not the machine. There is a Stop button. |
| R3 | The **notebook stores a draft** of your work in the browser's local storage, so a crashed tab does not lose an hour. That is data at rest on the machine. | Low | Disclosed, bounded, and switchable off in the interface. See §B6. |
| R10 | A user can **save a recipe** (settings and column names) in the browser's local storage. A custom-grouping recipe also holds the values it groups, such as vendor names. | Low | Saved only when the user asks. No rows are kept. Deleted with one click. See §B6. |
| R4 | Downloaded results land in the user's **Downloads folder** like any other download, outside the tool's control. | Low | Firm data-handling policy applies as it does to any download. |
| R8 | A client file could carry a **cell that Excel treats as a formula** (`=cmd\|…`), which would run when a converted CSV is reopened. | — | **Closed.** CSV/TSV exports and clipboard copies now mark such text as text, so Excel does not evaluate it. |
| R9 | A **notebook file from a colleague** is code, and could be run without being read. | — | **Closed.** Opening one blocks execution until you confirm you have read its steps. |
| R5 | **Key-person risk.** One person wrote and maintains this. There is no second maintainer today. | Medium | Not a technical risk; a continuity risk. Raised deliberately — see §A5. |
| R6 | **Numerical correctness is asserted by tests, not by an independent validation.** The tests prove the code behaves as written. | Medium | See §A4. This is the risk most relevant to audit work. |
| R11 | **SQL and Python could reach outside addresses** in versions before the December 2026 fix. | — | **Closed.** Every background process is now under the browser's rule. See §A2. |
| R12 | A user can **copy real rows** with "Copy with first 5 rows" and paste them into an online AI tool. | Medium | A matter of firm policy. The button says it copies rows, and a separate button copies column names only. |
| R7 | If the **hosted** copy is used, the machine fetches the application from GitHub each visit. | Low | Avoidable entirely: use the offline copy (§B2). No client data is involved either way. |

### A4. What this pack does **not** claim

It does not claim the figures are right.

There are 394 automated tests covering the transformation logic and 125 covering the
application end to end. Those prove the software does what its author intended. They
are not an independent reconciliation of ExcelTools output against Excel output on a
body of real firm data — particularly for Indian date formats, lakh/crore separators,
and how the SQL engine converts column types. `docs/FIDELITY.md` states plainly where
the tool deliberately differs from Excel (formulas are read as their last computed
value; merged cells are flattened).

**Recommendation:** if output from this tool will support a workpaper, treat it like
any other tool used in the engagement and require a validation file — a fixed set of
representative firm files with independently agreed expected results, re-run and
signed off at each version. That is a normal control, and it is the single most
useful thing that could be added to this pack.

### A5. Continuity

One person builds, maintains and can fix this. If that person is unavailable, nobody
at the firm can currently patch it. The source is not obscure — it is plain,
commented, and the whole product is a folder of files — but "readable in principle"
is not the same as "someone is on the hook."

Before firm-wide use, it is reasonable to require: a second person able to build and
release it; a fixed version pinned per engagement; and a note of what the tool has
been validated to do.

### A6. What is being asked for

Approval to use ExcelTools on firm machines for firm and client data, subject to:
1. R1 in §A3 being closed, or explicitly accepted in writing (§5 gives the exact fix);
2. a validation file per §A4 before output supports a workpaper;
3. the continuity conditions in §A5.

---

## Part B — For the IT administrator: checks you can run yourself

You do not need to read any code. Each check is a few minutes and tells you something
specific. Do them in order.

### B1. Confirm it installs nothing

Unzip `exceltools-offline.zip` anywhere — the Desktop is fine. Look at what you get:
a folder of files. There is **no installer, no `.exe`, no `.msi`, no driver, no
service, no scheduled task, no registry change, and no administrator prompt.** It
cannot install anything, because nothing in the package is an executable program for
Windows.

**What to conclude:** removing it is deleting a folder. It leaves nothing behind
except the browser's own cache and the draft, recipes and saved queries described in §B6, all of which clear
with the browser's "Clear site data".

### B2. Run it with the network physically disconnected

Inside the unzipped folder is `START-HERE.txt`. Follow it: run `python serve.py`
(or `node serve.mjs`), which starts a small local page server, then open
`http://127.0.0.1:8000/`.

Now **disconnect the network** — pull the cable, turn off Wi-Fi — and use the tool:
drop a spreadsheet in, convert it, run a SQL query, run the Python notebook.
Everything works.

**What to conclude:** it has no dependency on any outside service. This alone does not
show that nothing is sent when the network is on; §B3 and §B4 do that.

> A small local server is used only because browsers refuse to run this class of
> feature from a bare file path. It listens on `127.0.0.1` — this machine only — and
> serves the folder it was started in. It is not reachable from the network. You can
> stop it by closing the window.

### B3. Read the network rule yourself

In the unzipped folder, open `index.html` in Notepad. Near the top is a line
beginning `Content-Security-Policy`. Inside it is:

```
connect-src 'self'
```

That instruction tells the browser: this page may open network connections **only**
back to where it came from. The browser enforces it. The page cannot override it.
The background processes for SQL and Python are started in a way that puts them under
the same rule. To see it, run this in the Query tool. It should be refused:

```
SELECT * FROM read_csv_auto('https://example.com/test.csv')
```

In the same line you will also see `script-src 'self' 'wasm-unsafe-eval' 'unsafe-eval'`.
The `'unsafe-eval'` looks alarming and deserves an explanation: it is required by the
Python engine, which compiles Python inside the page. It permits the page to run code
**it already has**; it does not permit fetching code from anywhere, which is what
`script-src 'self'` and `connect-src 'self'` forbid. The trade-off is written up in
`docs/SECURITY.md`.

### B4. Watch the network for yourself

Open the tool in Chrome or Edge, press **F12**, choose the **Network** tab, tick
**Preserve log**. Now do a full piece of work: load a file, convert it, run a query,
run a Python step, export the result.

Every line in that list will be a local address (`127.0.0.1`, or the internal host you
serve it from). Nothing else appears — no analytics, no fonts, no cloud, no telemetry.

**What to conclude:** you have directly observed the claim in §A2.

### B5. Check what it is allowed to do in the browser

The tool never asks for camera, microphone, location, notifications, clipboard-read,
or USB. It reads a file **only** when a user actively drops it in or picks it from the
file dialog. It has no ability to browse the machine's disk on its own.

### B6. Check what it leaves on the machine

Four things, all local, all clearable:

1. **A cache of the application's own files** (so it works offline). Application code
   only — never a user's spreadsheet.
2. **A draft of the Python notebook's own contents** — the code and notes the user
   typed, plus small result fragments (charts excluded, tables cut to 50 rows), and
   the cleaning steps set on each table: column names and any value typed into a
   step, such as a vendor name. This
   exists so that a crashed tab does not destroy an hour of work.
3. **Recipes the user chose to save** — a name, the settings and the column names.
   No rows. If the recipe splits by *Custom grouping*, it also holds the values that
   were grouped, such as vendor names.
4. **SQL queries the user chose to save** — the SQL, table and column names, cleaning
   steps and the user's own checks. No rows, but anything the user typed into them is
   kept, such as a vendor name or a trial balance figure.

To inspect: F12 → **Application** → **Local Storage**. The keys are
`exceltools.notebook.draft.v1`, `exceltools.recipes.v1` and `exceltools.queries.v1`.

To delete a recipe or a saved query, press ✕ beside it in Recipes or in Query.

To turn the draft off: in the Python notebook, untick **"Keep a draft in this browser"**.
That deletes the stored draft immediately and stops further writes. On a shared or
kiosk machine, untick it.

**No spreadsheet file is ever written to storage by any tool.**

### B7. Check the machine's suitability before rolling out

The package includes a self-contained capability probe: `spike/wasm-spike.html`.
Open it on a target machine. It reports PASS/FAIL for each browser feature the suite
needs, and it uploads nothing. If your managed browser policy blocks one of them, you
will find out here rather than mid-engagement.

### B8. Check for known library defects

Run this in the source folder if you have Node.js, or ask for the output:

```
npm audit --omit=dev
```

It should report no vulnerabilities. New advisories are published all the time, so
run it again before each release. §5 records the one that was open until December 2026.

### B9. Sign-off checklist

| # | Check | Result |
|---|-------|--------|
| B1 | Installs nothing; no admin rights required | ☐ |
| B2 | Works fully with the network disconnected | ☐ |
| B3 | `connect-src 'self'` present in `index.html` | ☐ |
| B4 | Network tab shows only local addresses during real use | ☐ |
| B5 | Requests no device permissions | ☐ |
| B6 | Storage contents understood; draft setting decided | ☐ |
| B7 | Capability probe passes on a target machine | ☐ |
| B8 | Dependency advisory closed or accepted in writing | ☐ |

---

## Part C — Technical detail

### C1. Architecture and trust boundaries

- **Delivery:** static files. No backend, no database, no API, no accounts, no logging.
- **Execution:** all processing happens in the browser tab. Spreadsheet parsing runs
  in a **Web Worker** (a separate thread with no direct access to the page's DOM).
  SQL runs in DuckDB compiled to WebAssembly; Python runs in Pyodide, also
  WebAssembly, in a worker.
- **WebAssembly sandbox:** WASM has no ambient authority. Pyodide's Python sees an
  in-memory filesystem only. `open("C:/...")` from a notebook cell cannot reach the
  real disk — the notebook's own error messages say so, because users try it.
- **The only way data enters** is a user dropping a file or picking one in the file
  dialog. **The only way data leaves** is a download the user triggers.

### C2. Controls

| Control | Mechanism | Enforced by |
|---|---|---|
| No requests to other sites | `connect-src 'self'` and `form-action 'none'`; workers take over the same policy (`src/core/sealed-worker.ts`) | Browser |
| No third-party code at runtime | `script-src 'self'`; all dependencies bundled at build; no CDN | Browser + build |
| No inline script | no `'unsafe-inline'` in `script-src` | Browser |
| No plugins/embeds | `object-src 'none'` | Browser |
| Regression-proofed | E2E tests watch normal use, and try to send data out from every worker | CI |
| Output escaping | one shared `escapeHtml`, unit-tested; DOM built via `textContent` elsewhere | Code + tests |

### C3. Handling of untrusted input

Client spreadsheets and `.ipynb` files are untrusted input, so:

- Cell values, column headings and file names are rendered as **text**, never as
  markup. This was reviewed in preparing this pack and three places were found where
  a file name or a URL fragment was interpolated into HTML; all three were fixed and
  a regression test added (`tests/unit/escaping.test.ts`, plus an end-to-end test that
  a hostile link renders as text).
- When opening a `.ipynb` written elsewhere, the app deliberately **ignores any HTML
  the file carries**. It reads only the plain-text, image and its own structured
  result formats. A notebook cannot bring markup into the page.
- Markdown notes are HTML-escaped before rendering, and the renderer is 20 lines of
  our own code rather than a library.

### C4. Dependencies at runtime

Four, all bundled at build time, none fetched at runtime:

| Package | Version | Role |
|---|---|---|
| `xlsx` (SheetJS) | 0.20.3, from the vendor | Read/write spreadsheets — see §5 |
| `@duckdb/duckdb-wasm` | ^1.29.0 | SQL engine |
| `pyodide` | ^314.0.2 | Python engine |
| `fflate` | ^0.8.2 | Zip output |

---

## §5. Closed issue — spreadsheet library advisories

**This was the one open item in this pack. It is now closed.**

The suite reads spreadsheets with SheetJS (`xlsx`). It used to install **0.18.5**
from the public npm registry, which carries two published high-severity advisories:

- **GHSA-4r6h-8v6p-xvw6** — prototype pollution, fixed upstream in 0.19.3.
- **GHSA-5pgg-2g8v-p4x9** — regular-expression denial of service, fixed in 0.20.2.

SheetJS no longer publishes to npm, so the registry copy never receives the fix. The
suite now installs **0.20.3** from the vendor's own distribution
(`cdn.sheetjs.com`). The lock file records its SHA-512 hash, so a changed file would
fail to install. Two smaller advisories, in `fflate` and `ws`, were closed at the same
time by ordinary updates.

`npm audit --omit=dev` now reports **no vulnerabilities**, and the full test suite was
re-run on the new version.

**What it means for whoever builds this:** `npm ci` needs to reach `cdn.sheetjs.com` as
well as the npm registry. This applies only to building. The application itself still
contacts nothing.

---

## Version stamp

| Item | Value |
|---|---|
| Reviewed | 25 July 2026 |
| Tests at review | 111 unit, 41 end-to-end, all passing. December 2026: 394 unit, 125 end-to-end |
| Open issues | 3, none blocking approval. The library advisories were closed in December 2026 (§5) |
| Fixed since | SQL and Python could reach outside addresses (§A2), December 2026 |
| Fixed while preparing this pack | 8 items — 3 HTML-injection defects (§C3), unverified build-time downloads, CI token scope, security headers on the offline launcher, spreadsheet formula injection on export, and unreviewed notebook execution. Full register in `SECURITY-PLAN.md` |
| Still open | 4 — one High (§5), the rest tracked in `SECURITY-PLAN.md` |
| Not independently validated | numerical correctness vs Excel (§A4) |

Record the exact commit used for any engagement. The claims in this pack apply to that
commit, not to "ExcelTools" in general.

Related: [`SECURITY-PLAN.md`](SECURITY-PLAN.md) (the full audit behind this pack:
threat model, every finding, and the phased remediation plan),
[`SECURITY.md`](SECURITY.md) (technical attestation), [`FIDELITY.md`](FIDELITY.md)
(where output deliberately differs from Excel), [`DEPLOYMENT.md`](DEPLOYMENT.md).
