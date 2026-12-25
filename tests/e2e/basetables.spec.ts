// Base tables and results in the SQL tool and the notebook: cleaning steps,
// dates written as text, and the checks that tie a result to its tables.
import { test, expect, type Page } from '@playwright/test';
import * as XLSX from 'xlsx';
import { existsSync, readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dropFile, gridRows } from './helpers';

const pandas = existsSync('public/pyodide') && readdirSync('public/pyodide').some((f) => f.startsWith('pandas-'));
test.setTimeout(150_000);

const csv = (s: string) => Buffer.from(s).toString('base64');
const BILLS = csv('Inv,Vendor,Bill Date,Amount\nA1,Acme,03/04/2025,"1,000"\nA2,Beta,05/04/2025,N/A\nA3,Acme,06/04/2025,500\nTotal,,,"1,500"\n');
const VENDORS = csv('Vendor,City\nAcme,Pune\nAcme,Delhi\nBeta,Goa\n');

async function register(page: Page, tool: 'query' | 'python', files: [string, string][]): Promise<void> {
  for (const [name, data] of files) await dropFile(page, '.dropzone', name, data);
  await expect(page.locator('.sheet-stage-row input.col-name')).toHaveCount(files.length);
  await page.click('button:has-text("Register")');
  await page.waitForSelector(tool === 'query' ? '.sql-editor' : '.nb-cell', { timeout: 120_000 });
  await page.waitForSelector('.schema-block', { timeout: 120_000 });
}

/** Take out the total row and the "N/A", as anyone would before adding up. */
async function clean(page: Page): Promise<void> {
  await page.locator('.schema-block', { hasText: 'bills' }).first().locator('summary button').click();
  const steps = page.locator('.prep-step');
  await page.click('button:has-text("Add a step")');
  await steps.nth(0).getByLabel('Cleaning step').selectOption('remove');
  await steps.nth(0).getByLabel('Value').fill('total');
  await expect(steps.nth(0).locator('.prep-effect')).toHaveText('Removed 1 row where "Inv" contains "total", with Amount 1,500');
  await page.click('button:has-text("Add a step")');
  await steps.nth(1).getByLabel('Cleaning step').selectOption('replace');
  await steps.nth(1).getByLabel('Column').selectOption({ label: 'Amount' });
  await steps.nth(1).getByLabel('Value in the file').fill('N/A');
  // The type follows the values without being asked.
  await expect(page.locator('.table-manager').getByLabel('Type of Amount')).toHaveValue('number');
  await page.click('button:has-text("Apply changes")');
  await expect(page.locator('.table-manager')).toHaveCount(0);
  await expect(page.locator('.schema-done')).toContainText('4 rows in the file, 3 used');
}

const sql = async (page: Page, q: string) => {
  await page.fill('.sql-editor', q);
  await page.click('button:has-text("Run query")');
  await page.waitForSelector('#result .grid-row, .sql-error');
  return (await gridRows(page)).map((r) => r.slice(1));
};

test('SQL: clean the base table, then a repeated join is caught', async ({ page }) => {
  await page.goto('/#/tool/query');
  await register(page, 'query', [['bills.csv', BILLS], ['vendors.csv', VENDORS]]);
  // 03/04/2025 is a date, read as Excel reads it here, and the panel says so.
  await expect(page.locator('.schema-info')).toContainText('"03/04/2025" is 3 April 2025');
  await expect(page.locator('.schema-notes')).toContainText('"Amount" is mostly figures');
  await clean(page);
  expect(await sql(page, 'SELECT month("Bill Date") AS m, SUM(Amount) AS "Total Amount" FROM bills GROUP BY 1')).toEqual([['4', '1500']]);
  await expect(page.locator('.sanity summary')).toHaveText('Sanity checks 1 agrees');

  await sql(page, 'SELECT b.Inv, b.Amount, v.City FROM bills b JOIN vendors v ON b.Vendor = v.Vendor');
  const checks = page.locator('.sanity');
  await expect(checks.locator('summary')).toContainText('2 to look at');
  await checks.locator('summary').click();
  await expect(checks).toContainText('"Amount" comes to 3,000. bills has 1,500, a difference of 1,500.');

  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("Download result")')]);
  expect(dl.suggestedFilename()).toBe('query_result.csv');
  await expect(page.locator('.checks-status')).toHaveText('The file is right, but 2 sanity checks need a look');
  await expect(page.locator('.checks-steps')).toContainText('Table bills, cleaning step 1: Removed 1 row where "Inv" contains "total"');
  await expect(page.locator('.checks-table').last()).toContainText('bills.csv');
});

test('SQL: a saved result is a table, and follows its base table', async ({ page }) => {
  await page.goto('/#/tool/query');
  await register(page, 'query', [['bills.csv', BILLS]]);
  await sql(page, 'SELECT Inv, "Bill Date" FROM bills');
  await page.getByLabel('Name for a new table').fill('short list');
  await page.click('button:has-text("Save as table")');
  await expect(page.locator('.schema-name', { hasText: 'short_list' })).toBeVisible();
  expect(await sql(page, 'SELECT COUNT(*) AS n FROM short_list')).toEqual([['4']]);
  await clean(page);
  await expect(page.locator('#result .nb-stale')).toHaveText('Your data has changed since this ran. Run it again.');
  expect(await sql(page, 'SELECT COUNT(*) AS n FROM short_list')).toEqual([['3']]);
});

test('SQL: month first can be chosen, and a check of your own holds', async ({ page }) => {
  await page.goto('/#/tool/query');
  await register(page, 'query', [['bills.csv', BILLS]]);
  await clean(page);
  await page.locator('.schema-block summary button').click();
  await page.locator('.table-manager').getByLabel('Type of Bill Date').selectOption('mdy');
  await page.click('button:has-text("Apply changes")');
  await expect(page.locator('.table-manager')).toHaveCount(0);
  expect(await sql(page, 'SELECT "Bill Date" AS d, Amount AS paid FROM bills ORDER BY 1')).toEqual([['2025-03-04', '1000'], ['2025-05-04', ''], ['2025-06-04', '500']]);
  await page.locator('.sanity summary').click();
  await page.getByLabel('Figure', { exact: true }).fill('1,600');
  await page.click('button:has-text("Add check")');
  await expect(page.locator('.sanity')).toContainText('"paid" comes to 1,500, not the figure you gave, 1,600. The difference is -100.');
  // It stays for the next run.
  await sql(page, 'SELECT SUM(Amount) + 100 AS paid FROM bills');
  await expect(page.locator('.sanity summary')).toContainText('1 agrees');
});

test('Notebook: cleaning and checks survive saving and opening again', async ({ page }) => {
  test.skip(!pandas, 'pandas is not staged in this build');
  await page.goto('/#/tool/python');
  await register(page, 'python', [['bills.csv', BILLS]]);
  await clean(page);
  const cell = page.locator('.nb-cell').first();
  const run = async (code: string) => {
    await cell.locator('.ce-input').fill(code);
    await page.locator('.nb-toolbar button:has-text("Run all")').click();
    await expect(cell).toHaveClass(/is-ok/, { timeout: 60_000 });
    await cell.locator('.sanity').waitFor();
  };
  await run('df_bills.groupby(df_bills["Bill Date"].dt.month)["Amount"].sum().reset_index()');
  await expect(cell.locator('.sanity summary')).toHaveText('Sanity checks 1 agrees');
  await cell.locator('.sanity summary').click();
  await cell.getByLabel('Figure', { exact: true }).fill('1500');
  await cell.getByRole('button', { name: 'Add check' }).click();
  await expect(cell.locator('.sanity summary')).toHaveText('Sanity checks 2 agree');

  const [xlsx] = await Promise.all([page.waitForEvent('download'), page.locator('.nb-toolbar button:has-text("Export")').click()]);
  await expect(page.locator('#nbchecks .checks-status')).toHaveText('All agree');
  await expect(page.locator('#nbchecks')).toContainText('Cleaning step 1');
  await expect(page.locator('#nbchecks .checks-steps')).toContainText(/Exported at .* UTC by ExcelTools/);
  const book = XLSX.read(await readFile(await xlsx.path()));
  expect(book.SheetNames).toEqual(['Step 1']); // results only
  expect(book.Sheets['Step 1'].B2.v).toBe(1500);

  const [saved] = await Promise.all([page.waitForEvent('download'), page.locator('.nb-toolbar button:has-text("Save")').click()]);
  const text = await readFile(await saved.path(), 'utf8');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.evaluate(() => localStorage.clear());
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('.nb-toolbar button:has-text("Open")').click()]);
  await chooser.setFiles({ name: 'again.ipynb', mimeType: 'application/json', buffer: Buffer.from(text) });
  await page.click('button:has-text("I have read the steps")');
  await register(page, 'python', [['april bills.csv', BILLS]]); // another name: the notebook's own is offered
  await expect(page.locator('.schema-done')).toContainText('4 rows in the file, 3 used');
  await page.locator('.nb-toolbar button:has-text("Run all")').click();
  await expect(cell.locator('.sanity summary')).toHaveText('Sanity checks 2 agree', { timeout: 60_000 });
});
