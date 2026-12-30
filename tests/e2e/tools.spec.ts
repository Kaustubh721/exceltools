import { test, expect } from '@playwright/test';
import * as XLSX from 'xlsx';
import { unzipSync } from 'fflate';
import { readFile } from 'node:fs/promises';
import { xlsxBase64, xlsxSheets, dropXlsx, gridRows } from './helpers';
import { styledXlsx } from '../fixtures/styled';

const JAN = xlsxBase64([['ID', 'Name', 'Amount'], [1, 'Alice', 100], [2, 'Bob', 200]]);
const FEB = xlsxBase64([['ID', 'Name', 'Amount'], [3, 'Carol', 300], [4, 'Dave', 400]]);
const STAFF = xlsxBase64([['ID', 'Dept', 'Amt'], ...Array.from({ length: 30 }, (_, i) => [i + 1, ['Fin', 'Ops', 'IT'][(i + 1) % 3], (i + 1) * 10] as (string | number)[])]);
const CMP_A = xlsxBase64([['ID', 'Name', 'Salary'], [1, 'Alice', 100], [2, 'Bob', 200], [3, 'Carol', 300]]);
const CMP_B = xlsxBase64([['ID', 'Name', 'Salary'], [1, 'Alice', 100], [2, 'Bob', 250], [4, 'Dave', 400]]);
const DUPES = xlsxBase64([['Invoice', 'Vendor'], ['INV-1', 'Acme'], ['INV-2', 'Beta'], ['INV-1', 'acme '], ['INV-1', 'ACME']]);
const MESSY = xlsxBase64([['Name', 'Amount'], [' Alice ', '1,000'], ['bob', '2000']]);
const TABS = xlsxSheets([
  { name: 'Jan', aoa: [['ID', 'Amt'], [1, 100]] },
  { name: 'Feb', aoa: [['ID', 'Amt'], [2, 200]] },
  { name: 'Mar', aoa: [['ID', 'Amt'], [3, 300]] },
]);
const REFS = xlsxBase64([
  ['Ref', 'Amt'],
  ['INV-MH-0012', 10],
  ['INV-MH-0087', 20],
  ['INV-GJ-0041', 30],
]);

async function readDownload(dl: import('@playwright/test').Download): Promise<Buffer> {
  const path = await dl.path();
  return readFile(path);
}

// The point of the fixed-height shell: on the commonest work-laptop viewport,
// no tool pushes its first control below the fold before you have done
// anything. Regression guard — chrome creeps back one block at a time.
test('every tool fits the screen on a 1366x768 laptop', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 648 });
  for (const id of ['', 'convert', 'pdf', 'merge', 'split', 'compare', 'clean', 'dedupe', 'recipe', 'query', 'pivot', 'python']) {
    await page.goto(id ? `/#/tool/${id}` : '/#/');
    await page.waitForSelector('.app-shell');
    const m = await page.evaluate(() => ({
      docScroll: document.documentElement.scrollHeight - document.documentElement.clientHeight,
      bodyScroll: document.body.scrollHeight - document.body.clientHeight,
      wide: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }));
    expect(m, `${id || 'home'} scrolls the page`).toEqual({ docScroll: 0, bodyScroll: 0, wide: 0 });
  }
});

// Losing the always-visible tool list is the cost of the app bar, so the
// switcher has to carry discovery: every tool, with what it does.
test('the tool switcher lists every tool with its description', async ({ page }) => {
  await page.goto('/#/tool/convert');
  await expect(page.locator('#switchmenu')).toBeHidden();
  await page.click('#switch');
  const items = page.locator('#switchmenu .switch-item');
  await expect(items).toHaveCount(11);
  await expect(page.locator('#switchmenu .switch-item[data-id="python"] .switch-blurb')).toContainText('pandas');
  await expect(page.locator('#switchmenu .switch-item.active')).toContainText('Convert');
  await page.keyboard.press('Escape');
  await expect(page.locator('#switchmenu')).toBeHidden();
});

// The data panel is what tells you what you are working on before you touch it:
// the sheets in the file, each column's kind, and — the one that changes an
// answer — how many cells in it are blank.
// A crafted cell must not become live markup in a file the auditor then opens
// from disk. SheetJS's own sheet_to_html left the raw value in a data-v
// attribute, which a cell could close; we write the table ourselves instead.
test('Convert: an HTML export cannot carry markup out of a cell', async ({ page }) => {
  const HOSTILE = xlsxBase64([
    ['Note'],
    ['"><img src=x onerror=alert(1)>'],
    ['<script>alert(2)</script>'],
  ]);
  await page.goto('/#/tool/convert');
  await dropXlsx(page, '.dropzone', 'hostile.xlsx', HOSTILE);
  await page.waitForSelector('#content .config-bar');
  await page.selectOption('#content .config-bar select >> nth=-1', 'html');
  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    page.click('#content button:has-text("Convert & download")'),
  ]);
  const html = (await readDownload(dl)).toString('utf8');
  expect(html).not.toContain('<img');
  expect(html).not.toContain('<script>alert');
  expect(html).toContain('&lt;script&gt;');
  expect(html).not.toMatch(/data-v=/);
});

test('Convert: the data panel profiles the file it opened', async ({ page }) => {
  const WITH_GAPS = xlsxBase64([
    ['Entity', 'Status', 'TaxAmount'],
    ['Acme', 'Filed', 100],
    ['Bharat', 'Late', null],
    ['Acme', 'Filed', 300],
  ]);
  await page.goto('/#/tool/convert');
  await dropXlsx(page, '.dropzone', 'returns.xlsx', WITH_GAPS);
  await page.waitForSelector('#datapanel .schema-col');

  await expect(page.locator('#datapanel .panel-file')).toHaveText('returns.xlsx');
  await expect(page.locator('#datapanel .schema-col')).toHaveCount(3);
  await expect(page.locator('#datapanel .schema-col').nth(1)).toContainText('2 unique');
  // The blank count is the reason the panel exists; it must be visible and
  // distinguishable, not just present in the DOM.
  const blanks = page.locator('#datapanel .schema-col-type.has-blanks');
  await expect(blanks).toHaveCount(1);
  await expect(blanks).toContainText('1 blank');
  // And the open file is named in the app bar.
  await expect(page.locator('#crumb')).toHaveText('returns.xlsx');
});

test('Convert: xlsx → JSON', async ({ page }) => {
  await page.goto('/#/tool/convert');
  await dropXlsx(page, '.dropzone', 'jan.xlsx', JAN);
  await page.waitForSelector('.config-bar');
  await page.selectOption('.config-bar select >> nth=-1', 'json');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("Convert & download")')]);
  const json = JSON.parse((await readDownload(dl)).toString('utf8'));
  expect(json).toHaveLength(2);
  expect(json[0]).toMatchObject({ ID: 1, Name: 'Alice', Amount: 100 });
});

test('Merge: stack rows with Source column', async ({ page }) => {
  await page.goto('/#/tool/merge');
  await dropXlsx(page, '.dropzone', 'jan.xlsx', JAN);
  await dropXlsx(page, '.dropzone', 'feb.xlsx', FEB);
  await page.waitForSelector('.file-row');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("Merge & download")')]);
  const wb = XLSX.read(await readDownload(dl));
  const rows = XLSX.utils.sheet_to_json<string[]>(wb.Sheets[wb.SheetNames[0]], { header: 1 });
  expect(rows[0]).toEqual(['Source', 'Source Sheet', 'Source Row', 'ID', 'Name', 'Amount']);
  expect(rows).toHaveLength(5); // header + 4 data rows
  expect(rows[3].slice(0, 3)).toEqual(['feb.xlsx', 'Sheet1', 2]);
});

test('Split: by column value → zip of parts', async ({ page }) => {
  await page.goto('/#/tool/split');
  await dropXlsx(page, '.dropzone', 'staff.xlsx', STAFF);
  await page.waitForSelector('.config-bar');
  await page.selectOption('.mode-host select', 'Dept');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("Split & download")')]);
  const files = Object.keys(unzipSync(new Uint8Array(await readDownload(dl))));
  expect(files.sort()).toEqual(['Fin.xlsx', 'IT.xlsx', 'Ops.xlsx']);
});

// The inverse of Merge's "separate sheets": a workbook in, one file per tab out.
// The Sheet picker has to disappear here — leaving it on screen implies the
// split honours it, and it does not.
test('Split: by sheet → one file per tab, and the sheet picker steps aside', async ({ page }) => {
  await page.goto('/#/tool/split');
  await dropXlsx(page, '.dropzone', 'year.xlsx', TABS);
  await page.waitForSelector('.config-bar');
  await expect(page.locator('.config-bar .field').first()).toBeVisible();
  await page.check('input[name="split-mode"][value="sheet"]');
  await expect(page.locator('.config-bar .field').first()).toBeHidden();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("Split & download")')]);
  const files = Object.keys(unzipSync(new Uint8Array(await readDownload(dl))));
  expect(files.sort()).toEqual(['Feb.xlsx', 'Jan.xlsx', 'Mar.xlsx']);
});

// The whole point of a derived key: INV-MH-0012 and INV-MH-0087 are one file,
// not two.
test('Split: by part of a value keys on a piece of the cell', async ({ page }) => {
  await page.goto('/#/tool/split');
  await dropXlsx(page, '.dropzone', 'refs.xlsx', REFS);
  await page.waitForSelector('.config-bar');
  await page.check('input[name="split-mode"][value="derived"]');
  await page.fill('.mode-host input[type="number"]', '2'); // keep the 2nd piece
  await expect(page.locator('.sheet-meta')).toContainText('2 files');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("Split & download")')]);
  const files = Object.keys(unzipSync(new Uint8Array(await readDownload(dl))));
  expect(files.sort()).toEqual(['GJ.xlsx', 'MH.xlsx']);
});

// Many values collapsing into few files, with the unnamed ones keeping their own.
test('Split: custom grouping sends chosen values to a shared file', async ({ page }) => {
  await page.goto('/#/tool/split');
  await dropXlsx(page, '.dropzone', 'staff.xlsx', STAFF);
  await page.waitForSelector('.config-bar');
  await page.check('input[name="split-mode"][value="group"]');
  await page.selectOption('.mode-host select >> nth=0', 'Dept');
  await page.waitForSelector('.group-row');
  // Values are listed commonest first, ties alphabetical: Fin, IT, Ops.
  const boxes = page.locator('.group-row .field-input');
  await boxes.nth(0).fill('Support');
  await boxes.nth(1).fill('Support');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("Split & download")')]);
  const files = Object.keys(unzipSync(new Uint8Array(await readDownload(dl))));
  expect(files.sort()).toEqual(['Ops.xlsx', 'Support.xlsx']);
});

// A rule mid-typing must not wedge the tool: it reports and recovers.
test('Split: an unfinished pattern is reported, not thrown', async ({ page }) => {
  await page.goto('/#/tool/split');
  await dropXlsx(page, '.dropzone', 'refs.xlsx', REFS);
  await page.waitForSelector('.config-bar');
  await page.check('input[name="split-mode"][value="derived"]');
  await page.selectOption('.mode-host select >> nth=1', 'pattern');
  await page.fill('.mode-host input[type="text"], .mode-host .field-input:not([type="number"])', '^(');
  await expect(page.locator('.sheet-meta')).toContainText('Cannot split');
  await page.fill('.mode-host input[type="text"], .mode-host .field-input:not([type="number"])', '^([A-Z]+)');
  await expect(page.locator('.sheet-meta')).toContainText('1 file');
});

test('Compare: classifies add/remove/change/unchanged', async ({ page }) => {
  await page.goto('/#/tool/compare');
  await dropXlsx(page, '#dzA .dropzone', 'a.xlsx', CMP_A);
  await dropXlsx(page, '#dzB .dropzone', 'b.xlsx', CMP_B);
  // Scoped to the work surface: the app bar's tool switcher is also a button
  // labelled with the current tool's name.
  await page.click('#content button:has-text("Compare")');
  await page.waitForSelector('.diff-summary');
  const chips = (await page.locator('.diff-chip .chip-n').allTextContents()).map((s) => s.trim());
  expect(chips).toEqual(['1', '1', '1', '1']); // onlyA, onlyB, changed, same
});

test('Dedupe: key-based, folding case and whitespace', async ({ page }) => {
  await page.goto('/#/tool/dedupe');
  await dropXlsx(page, '.dropzone', 'dupes.xlsx', DUPES);
  await page.waitForSelector('.checkbox-list');
  await page.locator('.checkbox-list input').first().check(); // Invoice
  await page.click('button:has-text("Remove duplicates")');
  await page.waitForSelector('.diff-summary');
  const kept = (await page.locator('.diff-chip .chip-n').first().textContent())!.trim();
  expect(kept).toBe('2');
});

test('Clean: numbers-from-text and trim', async ({ page }) => {
  await page.goto('/#/tool/clean');
  await dropXlsx(page, '.dropzone', 'messy.xlsx', MESSY);
  await page.waitForSelector('.clean-toggles');
  await page.locator('.clean-toggle input').nth(2).check(); // numbersFromText
  await page.click('button:has-text("Clean & preview")');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("Download cleaned")')]);
  const wb = XLSX.read(await readDownload(dl));
  const rows = XLSX.utils.sheet_to_json<(string | number)[]>(wb.Sheets[wb.SheetNames[0]], { header: 1 });
  expect(rows[1][0]).toBe('Alice'); // trimmed
  expect(rows[1][1]).toBe(1000); // real number
});

test('Query: SQL GROUP BY on DuckDB', async ({ page }) => {
  await page.goto('/#/tool/query');
  await dropXlsx(page, '.dropzone', 'staff.xlsx', STAFF);
  // Sheets stage first: confirm the row, then register.
  await page.waitForSelector('.sheet-stage-row input.col-name', { timeout: 60_000 });
  await page.click('button:has-text("Register")');
  await page.waitForSelector('.sql-editor', { timeout: 60_000 });
  await page.fill('.sql-editor', 'SELECT Dept, SUM(Amt) AS total FROM staff GROUP BY Dept ORDER BY Dept');
  await page.click('button:has-text("Run query")');
  await page.waitForSelector('#result .grid-row');
  const rows = await gridRows(page);
  expect(rows).toEqual([
    ['1', 'Fin', '1,650'],
    ['2', 'IT', '1,550'],
    ['3', 'Ops', '1,450'],
  ]);
});

test('Query: rename a staged sheet and read the schema panel', async ({ page }) => {
  await page.goto('/#/tool/query');
  await dropXlsx(page, '.dropzone', 'staff.xlsx', STAFF);
  await page.waitForSelector('.sheet-stage-row input.col-name', { timeout: 60_000 });
  await page.fill('.sheet-stage-row input.col-name', 'payroll');
  await page.click('button:has-text("Register")');
  await page.waitForSelector('.schema-block', { timeout: 60_000 });
  // Renamed table appears in the schema reference with real DuckDB types.
  await expect(page.locator('.schema-block summary')).toContainText('payroll');
  const types = await page.locator('.schema-col-type').allTextContents();
  expect(types.length).toBeGreaterThan(0);
  expect(types.join(' ')).toMatch(/BIGINT|DOUBLE|VARCHAR/);
  // Copy-schema affordance exists for handing the schema to an AI assistant.
  await page.waitForSelector('button:has-text("Copy schema for AI")');
  // And SQL works against the renamed table.
  await page.fill('.sql-editor', 'SELECT COUNT(*) AS n FROM payroll');
  await page.click('button:has-text("Run query")');
  await page.waitForSelector('#result .grid-row');
  const rows = await gridRows(page);
  expect(rows[0][1]).toBe('30');
});

test('Query: the schema hands over to an AI assistant, with or without the data', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/#/tool/query');
  await dropXlsx(page, '.dropzone', 'staff.xlsx', STAFF);
  await page.waitForSelector('.sheet-stage-row input.col-name', { timeout: 60_000 });
  await page.click('button:has-text("Register")');
  await page.waitForSelector('.schema-block', { timeout: 60_000 });
  const clip = () => page.evaluate(() => navigator.clipboard.readText());

  // The default describes the tables and carries none of their contents.
  await page.click('button:has-text("Copy schema for AI")');
  const schema = await clip();
  expect(schema).toContain('Table "Staff"');
  expect(schema).toMatch(/"Amt" (BIGINT|DOUBLE)/);
  expect(schema).not.toContain('Fin');

  // The second button is a separate, deliberate choice, and says what it did.
  await page.click('button:has-text("Copy with first 5 rows")');
  await expect(page.locator('.toast').last()).toContainText('real data from your file');
  const withRows = await clip();
  expect(withRows).toContain('First 5 rows:');
  expect(withRows).toContain('ID | Dept | Amt');
  expect(withRows).toContain('Fin');
  // A preview, not the table: 30 rows in, 5 out.
  expect(withRows.split('\n').filter((l) => /^ {4}\d+ \| /.test(l))).toHaveLength(5);
});

test('Pivot: group-by aggregate on DuckDB', async ({ page }) => {
  await page.goto('/#/tool/pivot');
  await dropXlsx(page, '.dropzone', 'staff.xlsx', STAFF);
  await page.waitForSelector('.checkbox-list', { timeout: 60_000 });
  await page.locator('.checkbox-list input').nth(1).check(); // Dept
  await page.locator('#config .config-bar .field', { hasText: 'Value column' }).locator('select').selectOption('Amt');
  await page.click('button:has-text("Build pivot")');
  await page.waitForSelector('#result .grid-row');
  const rows = await gridRows(page);
  expect(rows).toEqual([
    ['1', 'Fin', '1,650'],
    ['2', 'IT', '1,550'],
    ['3', 'Ops', '1,450'],
  ]);
});

// Formatting survives the whole path: drop, worker parse, re-read, download.
const styledB64 = () => Buffer.from(styledXlsx()).toString('base64');
const part = (zip: Uint8Array, path: string) => new TextDecoder().decode(unzipSync(zip)[path]);

test('Split: each file keeps the source formatting', async ({ page }) => {
  await page.goto('/#/tool/split');
  await dropXlsx(page, '.dropzone', 'dump.xlsx', styledB64());
  await page.waitForSelector('.config-bar');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("Split & download")')]);
  const files = unzipSync(new Uint8Array(await readDownload(dl)));
  expect(Object.keys(files).sort()).toEqual(['Acme.xlsx', 'Beta.xlsx']);
  expect(part(files['Beta.xlsx'], 'xl/styles.xml')).toContain('dd-mmm-yyyy');
  expect(part(files['Beta.xlsx'], 'xl/worksheets/sheet1.xml')).toContain('<c r="B2" s="2">');
  expect(part(files['Beta.xlsx'], 'xl/sharedStrings.xml')).not.toContain('Acme');
});

for (const mode of ['stack', 'sheets']) {
  test(`Merge (${mode}): keeps the source formatting`, async ({ page }) => {
    await page.goto('/#/tool/merge');
    await dropXlsx(page, '.dropzone', 'jan.xlsx', styledB64());
    await dropXlsx(page, '.dropzone', 'feb.xlsx', styledB64());
    await expect(page.locator('.file-row')).toHaveCount(2);
    await page.check(`input[name="merge-mode"][value="${mode}"]`);
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("Merge & download")')]);
    const zip = new Uint8Array(await readDownload(dl));
    expect(part(zip, 'xl/styles.xml')).toContain('dd-mmm-yyyy');
    expect(XLSX.read(zip).SheetNames).toEqual(mode === 'stack' ? ['Merged'] : ['jan', 'feb']);
  });
}

test('Split: into sheets of one workbook, formatting kept', async ({ page }) => {
  await page.goto('/#/tool/split');
  await dropXlsx(page, '.dropzone', 'dump.xlsx', styledB64());
  await page.waitForSelector('.config-bar');
  await page.locator('.config-bar select').last().selectOption('sheets');
  await expect(page.locator('.sheet-meta')).toContainText('2 sheets in one workbook');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("Split & download workbook")')]);
  expect(dl.suggestedFilename()).toBe('dump_split.xlsx');
  const zip = new Uint8Array(await readDownload(dl));
  expect(part(zip, 'xl/styles.xml')).toContain('dd-mmm-yyyy');
  const wb = XLSX.read(zip);
  expect(wb.SheetNames).toEqual(['Acme', 'Beta']);
  expect(XLSX.utils.sheet_to_json(wb.Sheets.Beta, { header: 1 })).toEqual([['Vendor', 'Date', 'Amount'], ['Beta', 45659, 200], ['Beta', 45661, 400]]);
  // Tabs into tabs is not a split: the option steps aside.
  await page.check('input[name="split-mode"][value="sheet"]');
  await expect(page.locator('.config-bar select').last()).toHaveValue('xlsx');
  await expect(page.locator('button:has-text("Split & download .zip")')).toBeVisible();
});

test('Split: a CSV can go into sheets too', async ({ page }) => {
  await page.goto('/#/tool/split');
  await dropXlsx(page, '.dropzone', 'x.csv', Buffer.from('Dept,Amt\nHR,1\nIT,2\nHR,3').toString('base64'));
  await page.waitForSelector('.config-bar');
  await page.locator('.config-bar select').last().selectOption('sheets');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("Split & download workbook")')]);
  expect(XLSX.read(await readDownload(dl)).SheetNames).toEqual(['HR', 'IT']);
});

test('GSTR-2B: headings in two rows give one set of names, in the app and in the merged file', async ({ page }) => {
  const gstr = (inv: string) =>
    xlsxBase64([
      ['Goods and Services Tax - GSTR-2B', null, null, null, null, null],
      ['GSTIN of supplier', 'Invoice Details', null, 'Taxable Value', 'Tax Amount', null],
      [null, 'Invoice number', 'Invoice Date', null, 'Central Tax', 'State Tax'],
      ['27AABCI1000Q1Z5', inv, '01/04/2025', 1000, 90, 90],
      ['27AABCI1001Q1Z5', `${inv}B`, '02/04/2025', 2000.5, 180, 180],
    ]);
  await page.goto('/#/tool/merge');
  await dropXlsx(page, '.dropzone', 'april.xlsx', gstr('A1'));
  await dropXlsx(page, '.dropzone', 'may.xlsx', gstr('M1'));
  await expect(page.locator('.file-row')).toHaveCount(2);
  await expect(page.locator('.grid-header .grid-cell')).toHaveText(['#', 'Source', 'Source Sheet', 'Source Row', 'GSTIN of supplier', 'Invoice number', 'Invoice Date', 'Taxable Value', 'Central Tax', 'State Tax']);
  expect((await gridRows(page, '#content')).map((r) => r[7])).toEqual(['1,000.00', '2,000.50', '1,000.00', '2,000.50']);
  const [file] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("Merge & download")')]);
  const book = XLSX.read(await readFile((await file.path())!));
  const out = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[book.SheetNames[0]], { header: 1 });
  expect(out[0]).toEqual(['Source', 'Source Sheet', 'Source Row', 'GSTIN of supplier', 'Invoice number', 'Invoice Date', 'Taxable Value', 'Central Tax', 'State Tax']);
  expect(out).toHaveLength(5);
  expect(out[2][6]).toBe(2000.5);
});
