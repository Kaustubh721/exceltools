// Base tables and results in the SQL tool and the notebook: cleaning steps,
// dates written as text, and the checks that tie a result to its tables.
import { test, expect, type Page } from '@playwright/test';
import * as XLSX from 'xlsx';
import { existsSync, readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dropFile, gridRows, xlsxWithTable } from './helpers';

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
  await expect(page.locator('.schema-block', { hasText: 'bills' }).first().locator('.schema-done')).toHaveText('Cleaned, 1 row removed');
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
  await expect(page.locator('.schema-look')).toHaveText('1 to check');
  await page.locator('.schema-block', { hasText: 'bills' }).locator('.schema-open').click();
  await expect(page.locator('.table-manager .schema-info')).toContainText('Bill Date is read day first, as Excel does in your region: "03/04/2025" is 3 April 2025');
  await expect(page.locator('[data-column="Amount"] .tv-note')).toContainText('"Amount" is mostly figures');
  // The view takes the place of the query, and gives it back.
  await expect(page.locator('.sql-editor')).toBeHidden();
  await page.click('button:has-text("Back to query")');
  await expect(page.locator('.sql-editor')).toBeVisible();
  await clean(page);
  expect(await sql(page, 'SELECT month("Bill Date") AS m, SUM(Amount) AS "Total Amount" FROM bills GROUP BY 1')).toEqual([['4', '1,500']]);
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
  expect(await sql(page, 'SELECT "Bill Date" AS d, Amount AS paid FROM bills ORDER BY 1')).toEqual([['04 Mar 2025', '1,000'], ['04 May 2025', ''], ['04 Jun 2025', '500']]);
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
  await expect(page.locator('.schema-done')).toHaveText('Cleaned, 1 row removed');
  await page.locator('.nb-toolbar button:has-text("Run all")').click();
  await expect(cell.locator('.sanity summary')).toHaveText('Sanity checks 2 agree', { timeout: 60_000 });
});

const MAY = csv('ABC Traders Ltd,,,,\nPurchase bills for May,,,,\nAmount,Inv,Branch,Bill Date,Vendor\n"2,000",B1,Pune,03/05/2025,Acme\nN/A,B2,Pune,04/05/2025,Beta\n"2,000",Total,,,\n');

test('SQL: a saved query runs on next month\'s file, with columns moved', async ({ page }) => {
  await page.goto('/#/tool/query');
  await register(page, 'query', [['april.csv', BILLS], ['vendors.csv', VENDORS]]);
  // Rename the way a user would, so the saved name is not the file's.
  await page.locator('.schema-block', { hasText: 'april' }).locator('summary button').click();
  await page.locator('.table-manager').getByLabel('Table name').fill('bills');
  await page.click('button:has-text("Apply changes")');
  await expect(page.locator('.table-manager')).toHaveCount(0);
  await clean(page);
  await sql(page, 'SELECT Vendor, SUM(Amount) AS paid FROM bills GROUP BY 1');
  await page.getByLabel('Name for a new table').fill('by_vendor');
  await page.click('button:has-text("Save as table")');
  await expect(page.locator('.schema-name', { hasText: 'by_vendor' })).toBeVisible();
  const query = 'SELECT Vendor, paid FROM by_vendor WHERE paid > 0';
  await sql(page, query);
  await page.locator('.sanity summary').click();
  await page.getByLabel('Figure', { exact: true }).fill('1500');
  await page.click('button:has-text("Add check")');
  await page.getByLabel('Name for the saved query').fill('Vendor totals');
  await page.click('button:has-text("Save query")');
  await expect(page.locator('.recipe-row')).toContainText('Vendor totalsUses bills, vendors');

  // What is kept is how, not what: no invoice numbers and no cities.
  const kept = await page.evaluate(() => JSON.stringify(localStorage));
  expect(kept).toContain('by_vendor');
  expect(kept).not.toMatch(/A1|Pune|Acme/);

  // A new month, a new visit: title rows, columns in another order, one new.
  await page.reload();
  await page.locator('.recipe-row').getByRole('button', { name: 'Use' }).click();
  await expect(page.locator('#work')).toContainText('bills, with columns Inv, Vendor, Bill Date, Amount');
  await dropFile(page, '.dropzone', 'purchase may.csv', MAY);
  await expect(page.locator('#work')).toContainText('vendors, with columns Vendor, City');
  await dropFile(page, '.dropzone', 'party list.csv', VENDORS);
  await dropFile(page, '.dropzone', 'notes.csv', csv('Remark\nchecked\n'));
  await expect(page.locator('#work')).toContainText('The files match');
  await expect(page.locator('.sheet-stage-row input.col-name').nth(0)).toHaveValue('bills');
  await expect(page.locator('.sheet-stage-row input.col-name').nth(1)).toHaveValue('vendors');
  await expect(page.locator('.sheet-stage-row input[type=checkbox]').nth(2)).not.toBeChecked();
  await page.click('button:has-text("Register")');
  await page.waitForSelector('.sql-editor');
  await expect(page.locator('.sql-editor')).toHaveValue(query);
  await expect(page.locator('.schema-name')).toHaveText(['bills', 'by_vendor', 'vendors']);
  await page.locator('.schema-block', { hasText: 'bills' }).first().locator('.schema-open').click();
  await expect(page.locator('.prep-effect').first()).toHaveText('Removed 1 row where "Inv" contains "total", with Amount 2,000');
  await expect(page.locator('.tv-notes')).toContainText('New since the query was saved: "Branch"');
  await page.click('button:has-text("Back to query")');
  await page.click('button:has-text("Run query")');
  await page.waitForSelector('#result .grid-row');
  expect((await gridRows(page)).map((r) => r.slice(1))).toEqual([['Acme', '2,000']]);
  // Last month's figure no longer holds, and that is said.
  await page.locator('.sanity summary').click();
  await expect(page.locator('.sanity')).toContainText('"paid" comes to 2,000, not the figure you gave, 1,500');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("Download result")')]);
  expect(await readFile(await dl.path(), 'utf8')).toContain('Acme,2000');
  await expect(page.locator('.checks-steps')).toContainText('Used the saved query "Vendor totals"');

  await page.locator('.recipe-row .btn-x').click({ trial: true });
  page.once('dialog', (d) => void d.accept());
  await page.locator('.recipe-row .btn-x').click();
  await expect(page.locator('.recipe-row')).toHaveCount(0);
});

test('SQL: a step whose column has gone is left out and said, and the query survives a new file', async ({ page }) => {
  await page.goto('/#/tool/query');
  await register(page, 'query', [['bills.csv', BILLS]]);
  await clean(page);
  await sql(page, 'SELECT Vendor FROM bills');
  await page.getByLabel('Name for the saved query').fill('Q');
  await page.click('button:has-text("Save query")');
  await expect(page.locator('.recipe-row')).toHaveCount(1);

  // Adding a file used to put the starter query back.
  await page.click('button:has-text("Add more files")');
  await dropFile(page, '.dropzone', 'vendors.csv', VENDORS);
  await page.locator('.sheet-stage-row input[type=checkbox]').check();
  await page.click('button:has-text("Register")');
  await expect(page.locator('.schema-block')).toHaveCount(2);
  await expect(page.locator('.sql-editor')).toHaveValue('SELECT Vendor FROM bills');

  await page.reload();
  await page.locator('.recipe-row').getByRole('button', { name: 'Use' }).click();
  await dropFile(page, '.dropzone', 'june.csv', csv('Bill No,Vendor,Bill Date,Amount\nC1,Acme,03/06/2025,10\nTotal,,,10\n'));
  await page.click('button:has-text("Register")');
  await page.locator('.schema-open').click();
  await expect(page.locator('.tv-notes')).toContainText('This file has no "Inv"');
  await expect(page.locator('.tv-notes')).toContainText('Saved cleaning step 1 was left out, because it uses "Inv"');
  await page.click('button:has-text("Back to query")');
  await expect(page.locator('#work')).toContainText('bills: Saved cleaning step 1 was left out');
  await expect(page.locator('.schema-name')).toHaveText('bills');

  await page.fill('.sql-editor', 'SELECT * FROM bills');
  page.on('dialog', (d) => void d.accept());
  await page.locator('.recipe-row').getByRole('button', { name: 'In use' }).click();
  await expect(page.locator('#work')).toBeEmpty();
  await page.locator('.recipe-row').getByRole('button', { name: 'Use', exact: true }).click();
  // The file already here goes back to be set up again, under the same name.
  await expect(page.locator('.sheet-stage-row input.col-name')).toHaveValue('bills');
  await page.click('button:has-text("Register")');
  await expect(page.locator('.sql-editor')).toHaveValue('SELECT Vendor FROM bills');
  await expect(page.locator('.schema-name')).toHaveText('bills');
});

test('SQL: a saved query knows an Excel Table again, with its names, types and left-out columns', async ({ page }) => {
  const book = (amount: string) => xlsxWithTable([['Order', 'Amount', 'City'], ['ORD-1', amount, 'Pune'], ['ORD-2', 'N/A', 'Goa']], 'Sales');
  await page.goto('/#/tool/query');
  await dropFile(page, '.dropzone', 'april.xlsx', book('1000'));
  const card = page.locator('.source-card');
  await card.locator('.field-input').first().fill('orders');
  await card.locator('.col-row', { hasText: 'Order' }).locator('.col-name').fill('Order No');
  await card.locator('.col-row', { hasText: 'Amount' }).locator('select').selectOption('number');
  await card.locator('.col-row', { hasText: 'City' }).locator('input[type=checkbox]').uncheck();
  await page.click('button:has-text("Register")');
  await page.waitForSelector('.schema-block');
  const query = 'SELECT * FROM orders';
  expect(await sql(page, query)).toEqual([['ORD-1', '1,000'], ['ORD-2', '']]);
  await page.getByLabel('Name for the saved query').fill('Orders');
  await page.click('button:has-text("Save query")');
  await expect(page.locator('.recipe-row')).toHaveCount(1);

  await page.reload();
  await page.locator('.recipe-row').getByRole('button', { name: 'Use' }).click();
  await dropFile(page, '.dropzone', 'may.xlsx', book('250'));
  await expect(page.locator('.sheet-stage-row input.col-name')).toHaveValue('orders');
  await page.click('button:has-text("Register")');
  await expect(page.locator('.schema-col-name')).toHaveText(['Order No', 'Amount']);
  await page.click('button:has-text("Run query")');
  await page.waitForSelector('#result .grid-row');
  expect((await gridRows(page)).map((r) => r.slice(1))).toEqual([['ORD-1', '250'], ['ORD-2', '']]);
});

test('the table view: figures for each column, editing in place, and no change lost by accident', async ({ page }) => {
  await page.goto('/#/tool/query');
  await register(page, 'query', [
    ['bills.csv', csv('Inv,Vendor Code,Bill Date,Amount\n0099,V1,03/04/2025,1000.25\n0100,V2,15/04/2025,\n0101,V1,01/04/2025,500\n')],
    ['vendors.csv', csv('Vendor Code,City\n1,Pune\n2,Goa\n')],
  ]);
  // The panel is a list. Column names are behind the arrow, and type themselves.
  await expect(page.locator('.schema-meta')).toHaveText(['3 rows · 4 columns', '2 rows · 2 columns']);
  await expect(page.locator('.schema-col:visible')).toHaveCount(0);
  await page.locator('.schema-block', { hasText: 'bills' }).locator('summary').click({ position: { x: 10, y: 14 } });
  await page.fill('.sql-editor', 'SELECT ');
  await page.locator('.schema-col', { hasText: 'Bill Date' }).click();
  await expect(page.locator('.sql-editor')).toHaveValue('SELECT "Bill Date"');

  await page.locator('.schema-block', { hasText: 'bills' }).locator('.schema-open').click();
  const figures = async (c: string) => (await page.locator(`[data-column="${c}"] td`).allInnerTexts()).slice(2).map((t) => t.replace(/\s+/g, ' ').trim());
  await expect(page.locator('.col-stat')).toHaveCount(4);
  // Filled, blank, unique, minimum, maximum, total, most common.
  expect(await figures('Inv')).toEqual(['3', '–', '3 all', '0099', '0101', '–', '–']);
  expect(await figures('Bill Date')).toEqual(['3', '–', '3 all', '01 Apr 2025', '15 Apr 2025', '–', '–']);
  expect(await figures('Amount')).toEqual(['2', '1', '2 all', '500.00', '1,000.25', '1,500.25', '–']);
  expect(await figures('Vendor Code')).toEqual(['3', '–', '2', '–', '–', '–', 'V1 × 2']);
  // Text here, a number there: a join on it would not match.
  await expect(page.locator('[data-column="Vendor Code"] .tv-note')).toContainText('a number in vendors');

  const apply = page.locator('button:has-text("Apply changes")');
  await expect(apply).toBeDisabled();
  await page.getByLabel('Name for Inv').fill('Invoice');
  await expect(apply).toBeEnabled();
  // Opening another table asks first.
  const asked: string[] = [];
  page.once('dialog', (d) => (asked.push(d.message()), void d.dismiss()));
  await page.locator('.schema-block', { hasText: 'vendors' }).locator('.schema-open').click();
  await expect.poll(() => asked).toEqual(['Leave bills without applying your changes?']);
  await expect(page.getByLabel('Table name', { exact: true })).toHaveValue('bills');
  await expect(page.locator('.schema-block.is-active')).toHaveAttribute('data-table', 'bills');
  await apply.click();
  await expect(page.locator('.schema-col-name').first()).toHaveText('Invoice');
  await expect(page.locator('.sql-editor')).toHaveValue('SELECT "Bill Date"');
});

test('health check: finds what is wrong, shows the rows, and a step settles it', async ({ page }) => {
  await page.goto('/#/tool/query');
  const lines = Array.from({ length: 30 }, (_, i) => `PV-${String(i + 1).padStart(3, '0')},2025-04-${String((i % 28) + 1).padStart(2, '0')},Vendor ${'ABCDE'[i % 5]},B${i * 17},${1000 + i * 31}`);
  lines[19] = `PV-020,${lines[4].split(',').slice(1).join(',')}`; // row 6 again, under a new number
  lines.splice(9, 2); // PV-010 and PV-011
  await register(page, 'query', [['purchases.csv', csv(`Voucher No,Posting Date,Vendor Name,Bill No,Amount\n${lines.join('\n')}\nGrand Total,,,,45000\n`)]]);
  await page.locator('.schema-open').click();
  const health = page.getByRole('region', { name: 'Health check' });
  await expect(health.getByRole('status')).toHaveText('3 things to look at. Each may be right.');
  await expect(health).toContainText('Nothing found: references used twice; unexpected blanks; dates out of range; figures out of line; one name spelt differently.');

  const twice = health.locator('[data-check="repeats"]');
  await expect(twice).toContainText('1 row is the same as an earlier row in every column except Voucher No.');
  await twice.getByRole('button', { name: 'Show rows' }).click();
  await expect(twice.locator('.grid-row')).toHaveCount(2);
  await expect(twice.locator('.grid-row').first()).toContainText('Same as row 19');
  const [file] = await Promise.all([page.waitForEvent('download'), twice.getByRole('button', { name: 'Excel' }).click()]);
  expect(file.suggestedFilename()).toBe('purchases_repeated_rows.xlsx');
  const out = XLSX.utils.sheet_to_json<string[]>(Object.values(XLSX.read(await readFile((await file.path())!)).Sheets)[0], { header: 1 });
  expect(out.map((r) => r.slice(0, 3))).toEqual([['Row in File', 'Reason', 'Voucher No'], [6, 'Same as row 19', 'PV-005'], [19, 'Same as row 6', 'PV-020']]);

  await health.locator('[data-check="gaps"]').getByRole('button', { name: 'Show list' }).click();
  await expect(health.locator('[data-check="gaps"] .grid-row')).toContainText('PV-011');

  await health.locator('[data-check="extra"]').getByRole('button', { name: 'Add a cleaning step' }).click();
  await expect(page.locator('.prep-effect')).toHaveText('Removed 1 row where "Voucher No" contains "total", with Amount 45,000');
  await expect(health.getByRole('status')).toHaveText('2 things to look at. Each may be right.');
  await expect(health.locator('[data-check="extra"]')).toHaveCount(0);
  // Rows already opened stay open through the change.
  await expect(twice.locator('.grid-row')).toHaveCount(2);
  await page.click('button:has-text("Apply changes")');
  await expect(page.locator('.schema-done')).toHaveText('Cleaned, 1 row removed');
});

test('results are set out to be read, and downloads keep the raw values', async ({ page }) => {
  await page.goto('/#/tool/query');
  await register(page, 'query', [['bills.csv', csv('Invoice No,Company Code,Bill Date,Amount\n5100001011,1000,2025-04-15,500\n5100001012,1000,2025-04-16,1000.25\n')]]);
  await page.click('.schema-open');
  const minimum = (c: string) => page.locator(`[data-column="${c}"] td`).nth(5);
  await expect(minimum('Invoice No')).toHaveText('5100001011');
  await expect(minimum('Amount')).toHaveText('500.00');
  await page.click('button:has-text("Back to query")');
  const rows = await sql(page, 'SELECT * FROM bills');
  // The reference and the code are not amounts, so they get no commas.
  expect(rows).toEqual([['5100001011', '1000', '15 Apr 2025', '500.00'], ['5100001012', '1000', '16 Apr 2025', '1,000.25']]);
  const head = page.locator('#result .grid-header .grid-cell').nth(4);
  await expect(head).toHaveText('Amount');
  await expect(head).toHaveCSS('text-transform', 'none');
  await expect(head).toHaveCSS('text-align', 'right');
  // No reference is cut off.
  expect(await page.locator('#result .grid-cell').evaluateAll((c) => c.filter((x) => x.scrollWidth > x.clientWidth).map((x) => x.textContent))).toEqual([]);
  const [file] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("Download result")')]);
  expect(await readFile((await file.path())!, 'utf8')).toContain('5100001011,1000,2025-04-15,500');
});

test('every font in use is one of ours, with its plain letters and the rupee sign', async ({ page }) => {
  await page.goto('/#/');
  await page.waitForSelector('.home-head h1');
  await page.evaluate(() => {
    for (const f of ['display', 'body', 'mono']) {
      const p = document.createElement('p');
      p.id = `f-${f}`;
      p.style.fontFamily = `var(--rgy-font-${f})`;
      p.style.fontWeight = '500';
      p.textContent = 'Purchase register 0123456789 ₹';
      document.body.append(p);
    }
  });
  await page.evaluate(() => document.fonts.ready);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('DOM.enable');
  await cdp.send('CSS.enable');
  const { root } = await cdp.send('DOM.getDocument');
  for (const [id, family] of [['.home-head h1', 'Serif'], ['#f-display', 'Serif'], ['#f-body', 'Sans'], ['#f-mono', 'Mono']]) {
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: id });
    const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
    expect(fonts.map((f) => f.isCustomFont && f.familyName.includes(`Plex ${family}`)), `${id}: ${fonts.map((f) => f.familyName)}`).not.toContain(false);
  }
});
