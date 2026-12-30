# Format Fidelity (Phase 5.4)

What survives a round-trip through ExcelTools, and what does not.

**Split, Merge, Clean, Dedupe, Recipes and Convert (to Excel)** keep the formatting of
`.xlsx` and `.xlsm` files. They copy the original cells out of the source file
(`src/core/styled.ts`). **Compare, Query, Pivot, Python and PDF tables** build
new reports, so their output is plain values.

## Preserved everywhere

- Cell **values** (text, numbers, booleans, dates) and row order.
- **Native Excel Tables (ListObjects)** on *read*: their name, exact range and
  declared column names (Query and Convert).

## Preserved in formatted `.xlsx` output

- Fonts, fills, borders, alignment, number and date formats, part-bold text
  inside a cell, theme colours.
- Column widths, row heights, hidden columns, frozen panes, gridlines, zoom,
  tab colour, page setup, headers and footers.
- Merged cells, when every row of the merge lands in the same output.
- Conditional formatting, re-aimed at the rows' new positions. A rule is left
  out if it refers to another sheet or to a row that is no longer there.
- Filter buttons and native Excel Table styling, resized to the output.

When rows are stacked from several files, each row keeps the look of its own
file. Column widths, frozen panes and page setup come from the first file.

## Dates, figures and codes

- An Excel date is carried through the app as `2025-04-01`, or
  `2025-04-01 18:30:00` with a time. It is written back to Excel as a real date.
  Text formats and file names use the same form, so day and month cannot be
  confused.
- In a CSV or TSV, a date is kept exactly as it was typed. `03-04-2025` could be
  April or March, so the app does not choose.
- A CSV value becomes a number only when nothing is lost. `00123` stays a code,
  and a number of 16 digits or more stays text.

## Error cells

- A cell with `#N/A`, `#REF!` or another Excel error is kept as that error, in the
  preview and in every output format. In `.xlsx` output it is a real error cell. The
  newest errors, such as `#SPILL!`, are written as text where a file is written plain.
- An error has no figure, so totals leave it out. The app says how many there are, and
  in which columns, before the work and again in the Checks panel.
- Query and Python need each column to hold one type. There, an error in a column of
  figures or dates becomes blank, and the table is marked *to check*.

Until December 2026 the app read an error as a blank cell and did not say so.

## Title rows

Rows above the header, such as a company name, are not data. The app looks for
the header row and the user can change it. Split, Clean and Dedupe keep the title
rows in formatted output. Stacked files (Merge, Recipes) start at the header.

## Not preserved (known limits)

| Thing | Behaviour |
| --- | --- |
| **Formulas** | Written as their last-computed value. Their references would point at rows that have moved or gone to another file. |
| **`.xls`, `.xlsb`, `.ods` input** | Values only, and the app says so. Save as `.xlsx` first. |
| **CSV/TSV/JSON/MD/HTML output** | These formats cannot hold formatting, or more than one sheet. |
| **Convert from an Excel Table** | Plain, because its columns are renamed and retyped on the way. |
| **Comments, hyperlink targets, drop-down lists, sheet protection** | Dropped. |
| **Charts, images, pivot tables, macros, defined names** | Not read or written. |
| **Active filter criteria** | Removed when rows are filtered out or stacked, and the rows they hid are shown. Kept when a whole sheet is copied. |

## Privacy of split files

A split file is often sent to the party it is about. Output files are therefore
built from scratch and hold only the text their own cells use. Nothing from the
other parts is left behind in the package. A unit test checks this.

## Surfaced in the app

The Convert tool carries an in-app note (via `helpNote`): *"Text formats keep
values only — formulas, cell formatting and extra sheets are not preserved."*

A notice appears when an input's formatting could not be read (for example an
old `.xls` file).
