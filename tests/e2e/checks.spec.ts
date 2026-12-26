import { test, expect, type Page } from '@playwright/test';
import * as XLSX from 'xlsx';
import { unzipSync, strFromU8 } from 'fflate';
import { readFile } from 'node:fs/promises';
import { xlsxBase64, dropFile, gridRows } from './helpers';
import { styledXlsx } from '../fixtures/styled';

const b64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64');
const REPORT = xlsxBase64([
  ['ABC Ltd', null, null, null],
  ['Purchase register, April 2025', null, null, null],
  ['Vendor', 'Invoice', 'Line', 'Amount'],
  ['Acme', 'INV-1', 1, 100.1],
  ['Acme', 'INV-1', 2, 200.2],
  ['Beta', 'INV-2', 1, 50],
]);
const MAY = xlsxBase64([['Vendor', 'Invoice', 'Line', 'Value'], ['Acme', 'INV-9', 1, 5]]);

async function save(page: Page, name: string | RegExp): Promise<{ name: string; data: Buffer }> {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('#content').getByRole('button', { name }).click()]);
  return { name: dl.suggestedFilename(), data: await readFile(await dl.path()) };
}
const status = (page: Page) => page.locator('.checks-status');

test('report titles above the header are set aside, and the header can be changed', async ({ page }) => {
  await page.goto('/#/tool/dedupe');
  await dropFile(page, '.dropzone', 'april.xlsx', REPORT);
  await expect(page.locator('.header-pick')).toHaveValue('2');
  await expect(page.locator('.checkbox-list')).toContainText('Invoice');
  await page.selectOption('.header-pick', '1');
  await expect(page.locator('.checkbox-list')).toContainText('Purchase register');
  await page.selectOption('.header-pick', '2');
  await page.locator('.checkbox-list input').nth(1).check(); // Invoice
  await page.click('button:has-text("Remove duplicates")');
  await save(page, 'Download result');
  await expect(status(page)).toHaveText('All agree');
  await expect(page.locator('.checks')).toContainText('2 title rows above the header not counted');
  const total = page.locator('.checks-table.is-figures tr', { hasText: 'Amount' });
  await expect(total).toContainText('350.3'); // in
  await expect(total).toContainText('200.2'); // removed
  await expect(total).toContainText('150.1'); // out
});

test('Split by date names files by the date, and the checks cover every file', async ({ page }) => {
  await page.goto('/#/tool/split');
  await dropFile(page, '.dropzone', 'styled.xlsx', Buffer.from(styledXlsx()).toString('base64'));
  await page.selectOption('.mode-host select', 'Date');
  const zip = await save(page, /Split & download/);
  expect(Object.keys(unzipSync(new Uint8Array(zip.data))).sort()).toEqual(['2025-01-01.xlsx', '2025-01-02.xlsx', '2025-01-03.xlsx', '2025-01-04.xlsx']);
  await expect(status(page)).toHaveText('All agree');
  await expect(page.locator('.checks-lines')).toHaveText('Read4Written4Found on reopening the output4');
  // The record is on screen only. Nothing about it goes into the files.
  const one = XLSX.read(unzipSync(new Uint8Array(zip.data))['2025-01-01.xlsx']);
  expect(one.SheetNames).toEqual(['2025-01-01']);
});

test('names that differ only in capitals do not overwrite each other', async ({ page }) => {
  await page.goto('/#/tool/split');
  await dropFile(page, '.dropzone', 'v.csv', b64('Vendor,Amt\nAcme,1\nACME,2\n'));
  await page.selectOption('.config-bar select >> nth=2', 'csv');
  const zip = await save(page, /Split & download/);
  expect(Object.keys(unzipSync(new Uint8Array(zip.data)))).toEqual(['Acme.csv', 'ACME_2.csv']);
});

test('a CSV keeps its dates, codes and rupee signs', async ({ page }) => {
  await page.goto('/#/tool/convert');
  await dropFile(page, '.dropzone', 'x.csv', b64('Date,Code,Note\n03-04-2025,00123,₹ paid\n'));
  await page.waitForSelector('.grid-row');
  expect((await gridRows(page, '#content'))[0].slice(1)).toEqual(['03-04-2025', '00123', '₹ paid']);
  const md = page.locator('.config-bar select').last();
  await md.selectOption('md');
  await save(page, 'Convert & download');
  await expect(status(page)).toHaveText('Agree, but output not reopened');
});

test('Compare: several keys, a tolerance and loose matching', async ({ page }) => {
  await page.goto('/#/tool/compare');
  await dropFile(page, '#dzA .dropzone', 'a.csv', b64('Inv,Line,Amt\nINV-1 ,1,100\nINV-1 ,2,50\nINV-2,1,7\n'));
  await dropFile(page, '#dzB .dropzone', 'b.csv', b64('Inv,Line,Amt\ninv-1,2,50.4\ninv-1,1,100\nINV-2,1,7\n'));
  const go = () => page.locator('#content').getByRole('button', { name: 'Compare', exact: true }).click();
  const chips = async () => (await page.locator('.diff-chip .chip-n').allTextContents()).join();

  await go();
  expect(await chips()).toBe('2,2,0,1');
  await expect(page.locator('.stage-expects')).toContainText('Turn on Loose keys');

  await page.getByText('Loose keys', { exact: true }).click();
  await page.click('button:has-text("Add key column")');
  await go();
  expect(await chips()).toBe('0,0,1,2');
  await page.locator('.compare-rules input[type="number"]').fill('0.5');
  await go();
  expect(await chips()).toBe('0,0,0,3');

  await save(page, 'Download diff');
  await expect(status(page)).toHaveText('All agree');
  await expect(page.locator('.checks-steps')).toContainText('Compared by Inv + Line; figures within 0.5');
});

test('Query: dates are dates and codes keep their zeros', async ({ page }) => {
  await page.goto('/#/tool/query');
  await dropFile(page, '.dropzone', 'styled.xlsx', Buffer.from(styledXlsx()).toString('base64'));
  await dropFile(page, '.dropzone', 'codes.csv', b64('Code,Amt,amt\n00123,1,1.5\n'));
  await expect(page.locator('.sheet-stage-row input.col-name')).toHaveCount(2);
  await page.click('button:has-text("Register")');
  await page.waitForSelector('.sql-editor');
  await page.fill('.sql-editor', `SELECT year("Date") AS yr, "Date", CAST("Date" AS TIMESTAMP) + INTERVAL 90 MINUTE AS t, Code, "amt (2)", SUM(Amount) OVER () AS s, 1.25 AS d, -0.05 AS e, Amt * 0.18 AS gst, SUM(1.10) OVER () AS f FROM styled, codes ORDER BY 2 LIMIT 1`);
  await page.click('button:has-text("Run query")');
  await page.waitForSelector('#result .grid-row, .sql-error');
  expect((await gridRows(page))[0].slice(1)).toEqual(['2025', '01 Jan 2025', '01 Jan 2025 01:30', '00123', '1.50', '1,000', '1.25', '-0.05', '0.18', '4.4']);
});

test('Pivot: any sheet, any header row', async ({ page }) => {
  await page.goto('/#/tool/pivot');
  await dropFile(page, '.dropzone', 'april.xlsx', REPORT);
  await page.locator('.checkbox-list input').first().check(); // Vendor
  await page.locator('.config-bar .field', { hasText: 'Value column' }).locator('select').selectOption('Amount');
  await page.click('button:has-text("Build pivot")');
  await page.waitForSelector('#result .grid-row');
  expect((await gridRows(page)).map((r) => r[1])).toEqual(['Acme', 'Beta']);
});

test('Recipes: save a job, run it next month, and be told the columns changed', async ({ page }) => {
  await page.goto('/#/tool/recipe');
  await dropFile(page, '.dropzone', 'april.xlsx', REPORT);
  await page.waitForSelector('.recipe-steps');
  await page.getByText('Clean each file').click();
  await page.locator('.recipe-step-head', { hasText: 'Remove duplicates' }).click();
  await page.locator('.recipe-step', { hasText: 'Remove duplicates' }).locator('.checkbox', { hasText: 'Invoice' }).click();
  await page.locator('.recipe-step-head', { hasText: 'Split' }).click();
  await page.selectOption('.mode-host select', 'Vendor');
  await expect(page.locator('.recipe-estimate')).toHaveText('Will produce 2 row(s) in 2 part(s).');

  await page.fill('.recipe-name', 'Monthly');
  await page.click('button:has-text("Save recipe")');
  const first = await save(page, 'Run & download');
  expect(first.name).toBe('Monthly.zip');
  expect(Object.keys(unzipSync(new Uint8Array(first.data)))).toEqual(['Acme.xlsx', 'Beta.xlsx']);
  await expect(status(page)).toHaveText('All agree');
  await expect(page.locator('.checks')).toContainText('Removed as duplicates-1');

  // A new month, a new visit.
  await page.reload();
  await page.locator('.recipe-row').getByRole('button', { name: 'Use' }).click();
  await dropFile(page, '.dropzone', 'may.xlsx', MAY);
  await expect(page.locator('#run .stage-expects')).toContainText('may.xlsx has no "Amount"');
  await expect(page.locator('#run .stage-expects')).toContainText('may.xlsx has new "Value"');
  const second = await save(page, 'Run & download');
  expect(Object.keys(unzipSync(new Uint8Array(second.data)))).toEqual(['Acme.xlsx']);
  await expect(page.locator('.checks-steps')).toContainText('Columns differ from the saved recipe');

  // What is kept is settings, not rows.
  const kept = await page.evaluate(() => JSON.stringify(localStorage));
  expect(kept).toContain('Monthly');
  expect(kept).not.toContain('INV-');
  expect(strFromU8(new Uint8Array(second.data)).includes('Checks')).toBe(false);
});

test('Recipes: a saved key column that is gone stops the run', async ({ page }) => {
  await page.goto('/#/tool/recipe');
  await dropFile(page, '.dropzone', 'may.xlsx', MAY);
  await page.locator('.recipe-step-head', { hasText: 'Split' }).click();
  await page.selectOption('.mode-host select', 'Value');
  await page.fill('.recipe-name', 'By value');
  await page.click('button:has-text("Save recipe")');
  await page.reload();
  await page.locator('.recipe-row').getByRole('button', { name: 'Use' }).click();
  await dropFile(page, '.dropzone', 'april.xlsx', REPORT);
  await expect(page.locator('.recipe-estimate')).toHaveText('Cannot run: These files have no column called "Value".');
  await expect(page.locator('.mode-host select')).toHaveValue('Value');
});
