// A result goes from one tool to the next, and says how it was made.
import { existsSync, readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { test, expect, type Page } from '@playwright/test';
import * as XLSX from 'xlsx';
import { dropXlsx, gridRows, xlsxBase64 } from './helpers';

const pandas = existsSync('public/pyodide') && readdirSync('public/pyodide').some((f) => f.startsWith('pandas-'));
test.setTimeout(120_000);

const BILLS = xlsxBase64([['Party', 'Amount'], [' Acme ', 10], ['Acme', 10], ['Beta', 20], ['Gamma', 5]]);
const add = async (page: Page, tool: string, name = 'bills.xlsx', b64 = BILLS): Promise<void> => {
  await page.goto(`/#/tool/${tool}`);
  await page.waitForSelector('.dropzone');
  await dropXlsx(page, '.dropzone', name, b64);
};
const send = async (page: Page, to: string): Promise<void> => {
  await page.locator('.pass-on summary').first().click();
  await page.locator('.pass-menu').first().getByRole('button', { name: to, exact: true }).click();
};
const cleaned = async (page: Page): Promise<void> => {
  await add(page, 'clean');
  await page.click('button:has-text("Clean & preview")');
};

test('clean, remove duplicates, pivot: each opens the last one\'s result', async ({ page }) => {
  await cleaned(page);
  await send(page, 'Dedupe');
  await expect(page).toHaveURL(/#\/tool\/dedupe$/);
  await expect(page.locator('.wb-name')).toHaveText('bills – cleaned');
  await page.click('button:has-text("Remove duplicates")');
  await expect(page.locator('.diff-chip').nth(1)).toContainText('1');

  // The checks reach back to the file, and the export holds the cleaned, reduced rows.
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("Download result")')]);
  const book = XLSX.read(await readFile((await dl.path())!));
  expect(XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { header: 1 })).toEqual([['Party', 'Amount'], ['Acme', 10], ['Beta', 20], ['Gamma', 5]]);
  await expect(page.locator('.checks-status')).toHaveText('All agree');
  await expect(page.locator('.checks .trail')).toContainText('Clean made "bills – cleaned"');
  await expect(page.locator('.checks')).toContainText('bills.xlsx ›');

  await send(page, 'Pivot');
  await page.locator('.checkbox-list input').first().check({ timeout: 60_000 });
  await page.locator('#config .config-bar .field', { hasText: 'Value column' }).locator('select').selectOption('Amount');
  await page.click('button:has-text("Build pivot")');
  expect((await gridRows(page)).map((r) => r.slice(-2))).toEqual([['Acme', '10'], ['Beta', '20'], ['Gamma', '5']]);
  await send(page, 'Keep it for later');

  await page.click('#filesbtn');
  await expect(page.locator('#filesbtn')).toHaveText('Files (4)');
  const row = page.locator('.files-row', { hasText: 'bills – pivot' });
  await row.locator('summary').click();
  await expect(row.locator('.trail > li')).toHaveCount(3);
  await expect(row).toContainText('Starts from bills.xlsx › Sheet1 (4 rows)');
  await expect(row.locator('.trail > li').nth(1)).toContainText('4 rows in, 3 rows out. Rows and totals agree.');
});

test('a whole-sheet export of a result does not bring removed rows back', async ({ page }) => {
  await cleaned(page);
  await send(page, 'Dedupe');
  await page.click('button:has-text("Remove duplicates")');
  await send(page, 'Merge');
  await page.locator('input[name="merge-mode"][value="sheets"]').check();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("Merge & download")')]);
  const book = XLSX.read(await readFile((await dl.path())!));
  expect(XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { header: 1 })).toHaveLength(4);
  await expect(page.locator('.checks-status')).toHaveText('All agree');
});

test('merge warns when a result and its own file are stacked', async ({ page }) => {
  await cleaned(page);
  await send(page, 'Merge');
  await expect(page.locator('#preview .sheet-meta')).toContainText('4 rows');
  await expect(page.locator('#preview')).not.toContainText('counted twice');
  await page.locator('.dz-file', { hasText: 'bills.xlsx' }).click();
  await expect(page.locator('#preview .stage-expects')).toContainText('"bills – cleaned" and "bills.xlsx" both rest on bills.xlsx');
});

test('split parts, a comparison and a recipe go on as well', async ({ page }) => {
  await add(page, 'split');
  await expect(page.locator('.pass-on')).toBeVisible();
  await send(page, 'Convert');
  await expect(page.locator('.wb-meta')).toHaveText('4 sheets');

  await page.goto('/#/tool/compare');
  await page.locator('#dzA .dz-file', { hasText: 'bills.xlsx' }).click();
  await page.locator('#dzB .dz-file', { hasText: 'bills.xlsx' }).click();
  await page.click('button:text-is("Compare")');
  await send(page, 'Clean');
  await expect(page.locator('.wb-name')).toHaveText('Comparison');

  await page.goto('/#/tool/recipe');
  await page.locator('.dz-file', { hasText: 'bills.xlsx' }).click();
  await send(page, 'Clean');
  await expect(page.locator('.wb-name')).toHaveText('Recipe result');
});

test('a query result goes to a tool, and a result comes to Query', async ({ page }) => {
  await add(page, 'query');
  await page.click('button.btn:has-text("Register")');
  await page.waitForSelector('.schema-block');
  await page.fill('.sql-editor', "SELECT trim(Party) AS Party, SUM(Amount) AS Total FROM Bills GROUP BY 1 ORDER BY 1");
  await page.click('button:has-text("Run query")');
  await page.waitForSelector('#result .grid');
  await expect(page.locator('.pass-menu').first().getByRole('button', { name: 'Query (SQL)', includeHidden: true })).toHaveCount(0);
  await send(page, 'Clean');
  await expect(page.locator('.wb-name')).toHaveText('Query result');
  await page.click('button:has-text("Clean & preview")');
  await send(page, 'Query (SQL)');
  // Its tables are still there, and the new one waits to be registered beside them.
  await expect(page.locator('#setup .col-name')).toHaveValue('Query_Result_Cleaned');
  await expect(page.locator('.schema-block')).toHaveCount(1);
});

test('a Python result goes on with its code, unless it is out of date', async ({ page }) => {
  await add(page, 'python');
  await page.click('button.btn:has-text("Register")');
  await page.waitForSelector('.schema-block', { timeout: 100_000 });
  // Plain Python where pandas is not staged, so the test runs in every build.
  const code = pandas ? 'df_Bills[df_Bills["Amount"] > 5]' : '[r for r in tables["Bills"] if r["Amount"] > 5]';
  await page.locator('.nb-cell textarea').first().fill(code);
  await page.keyboard.press('Shift+Enter');
  await page.waitForSelector('.out-table', { timeout: 100_000 });
  await send(page, 'Clean');
  await expect(page.locator('.wb-name')).toHaveText('Python – step 1');
  await page.click('#filesbtn');
  await page.locator('.files-how summary').click();
  await expect(page.locator('.trail')).toContainText(`Step 1: ${code}`);

  await page.goto('/#/tool/python');
  await expect(page.locator('#filespop')).toBeHidden();
  await page.locator('.nb-cell textarea').first().fill('df_Bills');
  await send(page, 'Clean');
  await expect(page.locator('.toast', { hasText: 'has changed since this ran' })).toBeVisible();
  await expect(page).toHaveURL(/python$/);
});
