# Format Fidelity (Phase 5.4)

What survives a round-trip through ExcelTools, and what does not.

**Split, Merge, Clean, Dedupe and Convert (to Excel)** keep the formatting of
`.xlsx` and `.xlsm` files. They copy the original cells out of the source file
(`src/core/styled.ts`). **Compare, Query, Pivot, Python and PDF tables** build
new reports, so their output is plain values.

## Preserved everywhere

- Cell **values** (text, numbers, booleans, dates as read) and row order.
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
