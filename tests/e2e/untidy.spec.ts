// One untidy file through every tool: an error cell, a total row and an amount stored as
// text. Each has to be said on the screen, and again in the checks.
import { readFile } from 'node:fs/promises';
import { test, expect, type Page } from '@playwright/test';
import { unzipSync, strFromU8 } from 'fflate';
import * as XLSX from 'xlsx';
import { dropXlsx, gridRows } from './helpers';

test.setTimeout(150_000);

function untidy(names = ['Acme', 'Beta', 'Gamma']): string {
  const ws = XLSX.utils.aoa_to_sheet([['Party', 'City', 'Amount'], [names[0], 'Pune', 10], [names[1], 'Goa', 0], [names[2], 'Pune', '1,000'], ['Total', null, 1010]]);
  ws.C3 = { t: 'e', v: 0x2a, w: '#N/A' };
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'GL');
  return XLSX.write(wb, { bookType: 'xlsx', type: 'base64' }) as string;
}
const add = async (page: Page, tool: string, name = 'gl.xlsx', b64 = untidy()): Promise<void> => {
  await page.goto(`/#/tool/${tool}`);
  await page.waitForSelector('.dropzone');
  await dropXlsx(page, '.dropzone', name, b64);
};
const save = async (page: Page, label: string): Promise<Buffer> => {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click(`button:has-text("${label}")`)]);
  return readFile((await dl.path())!);
};
const table = (b: Buffer): unknown[][] => {
  const wb = XLSX.read(b);
  // The library leaves errors out of its rows, which is how they went missing here.
  for (const cell of Object.values(wb.Sheets[wb.SheetNames[0]])) if (cell?.t === 'e') Object.assign(cell, { t: 's', v: cell.w });
  return XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false });
};
const errors = (page: Page) => page.locator('.stage-expects', { hasText: 'Some cells hold an error' });
const totals = (page: Page) => page.locator('.totals-note');
const inChecks = async (page: Page, ...texts: string[]): Promise<void> => {
  await expect(page.locator('.checks-status')).toContainText('need');
  for (const t of texts) await expect(page.locator('.checks')).toContainText(t);
};

test('Clean keeps the error, says so, and can leave the total out', async ({ page }) => {
  await add(page, 'clean');
  await expect(errors(page)).toContainText('1 cell holds an Excel error (#N/A) in Amount (1)');
  await expect(totals(page)).toContainText('Row 5: Party is "Total"');
  await page.click('button:has-text("Clean & preview")');
  await expect(page.locator('.is-error.grid-cell')).toHaveText('#N/A');
  expect(table(await save(page, 'Download cleaned'))).toHaveLength(5);
  await inChecks(page, '#N/A', '1 row looks like a total');

  await totals(page).getByLabel('Leave these rows out').check();
  await expect(page.locator('#result')).toBeEmpty(); // made the other way
  await page.click('button:has-text("Clean & preview")');
  await page.locator('#result select').selectOption('csv');
  expect((await save(page, 'Download cleaned')).toString()).toBe('Party,City,Amount\nAcme,Pune,10\nBeta,Goa,#N/A\nGamma,Pune,"1,000"');
  await inChecks(page, 'Left out as total or heading rows', '#N/A');
  await expect(page.locator('.checks')).not.toContainText('1 row looks like');
});

test('Merge leaves totals out of every file, and says where each row was', async ({ page }) => {
  await add(page, 'merge', 'apr.xlsx');
  await dropXlsx(page, '.dropzone', 'may.xlsx', untidy(['D', 'E', 'F']));
  await expect(totals(page)).toContainText('2 rows look like totals');
  await expect(totals(page)).toContainText('may.xlsx, row 5: Party is "Total"');
  await totals(page).getByLabel('Leave these rows out').check();
  await expect(page.locator('#preview .sheet-meta')).toContainText('6 rows');
  const rows = table(await save(page, 'Merge & download'));
  expect(rows).toHaveLength(7);
  expect(rows[5]).toEqual(['may.xlsx', 'GL', '3', 'E', 'Goa', '#N/A']);
  await inChecks(page, '2 cells hold an Excel error', 'Left out 2 total');
  await expect(page.locator('.checks.is-bad')).toHaveCount(0);
});

test('Dedupe, Split, Convert, Compare and Recipes say it too', async ({ page }) => {
  await add(page, 'dedupe');
  await expect(errors(page)).toBeVisible();
  await totals(page).getByLabel('Leave these rows out').check();
  await page.click('button:has-text("Remove duplicates")');
  expect(table(await save(page, 'Download result'))).toHaveLength(4);
  await inChecks(page, '#N/A');

  await page.goto('/#/tool/split');
  await page.selectOption('.mode-host select', 'City');
  await expect(page.locator('.sheet-meta')).toContainText('3 files'); // Pune, Goa, and a blank one for the total
  await totals(page).getByLabel('Leave these rows out').check();
  await expect(page.locator('.sheet-meta')).toContainText('2 files');
  const zip = unzipSync(await save(page, 'Split & download'));
  expect(Object.keys(zip).sort()).toEqual(['Goa.xlsx', 'Pune.xlsx']);
  await inChecks(page, '#N/A', 'Left out 1 total');

  await page.goto('/#/tool/convert');
  await expect(errors(page)).toBeVisible();
  expect(strFromU8(await save(page, 'Convert & download'))).toContain('Beta,Goa,#N/A');
  await inChecks(page, '#N/A');

  await page.goto('/#/tool/compare');
  await expect(page.locator('#dzA .slot-loaded')).toBeVisible();
  await page.locator('#dzB .dz-file').click();
  await expect(errors(page)).toContainText('2 cells hold');

  await page.goto('/#/tool/recipe');
  await expect(errors(page)).toBeVisible();
  await totals(page).getByLabel('Leave these rows out').check();
  await expect(page.locator('.recipe-estimate')).toContainText('3 row(s)');
  await page.fill('.recipe-name', 'GL');
  await page.click('button:has-text("Save recipe")');
  await expect(page.locator('#saved')).toContainText('Leave out totals');
});

test('Pivot adds up amounts stored as text, and ties to the column', async ({ page }) => {
  await add(page, 'pivot');
  await totals(page).getByLabel('Leave these rows out').check();
  await page.locator('.checkbox-list input').nth(1).check();
  const value = page.locator('#config .config-bar .field', { hasText: 'Value column' }).locator('select');
  await value.selectOption('Amount');
  await page.click('button:has-text("Build pivot")');
  await expect(page.locator('#result')).toContainText('1 cell of Amount was stored as text and read as a figure');
  await expect(page.locator('#result')).toContainText('"SUM of Amount" comes to 1,010 and agrees');
  expect((await gridRows(page, '#result')).map((r) => r.slice(-2))).toEqual([['Goa', ''], ['Pune', '1,010']]);
  await save(page, 'Download pivot');
  await inChecks(page, '#N/A', 'comes to 1,010 and agrees');
  // With the total back in, it is counted, and that is said.
  await totals(page).getByLabel('Leave these rows out').uncheck();
  await page.click('button:has-text("Build pivot")');
  await expect(page.locator('#result')).toContainText('comes to 2,020');
  // Nothing to add up is said in words, not as an error from the engine.
  await value.selectOption('City');
  await page.click('button:has-text("Build pivot")');
  await expect(page.locator('#result')).toContainText('"City" holds no figures');
});

test('Query keeps the column a number and marks the table to check', async ({ page }) => {
  await add(page, 'query');
  await page.click('button.btn:has-text("Register")');
  await page.waitForSelector('.schema-block');
  await expect(page.locator('.schema-block')).toContainText('to check');
  await page.fill('.sql-editor', 'SELECT SUM(Amount) AS Total FROM Gl');
  await page.click('button:has-text("Run query")');
  expect((await gridRows(page, '#result'))[0].at(-1)).toBe('2,020');
  await save(page, 'Download result');
  await inChecks(page, '#N/A');
});
