import { test, expect } from '@playwright/test';
import { xlsxWithTable, xlsxSheets, dropFile, dropXlsx, gridRows } from './helpers';

// A workbook whose data is a real Excel Table named "Sales" with numeric-looking
// amounts stored as text (to exercise typing).
const FILE = xlsxWithTable(
  [
    ['Order', 'Amount', 'City'],
    ['ORD-1', '1000', 'Pune'],
    ['ORD-2', '2500', 'Delhi'],
    ['ORD-3', '500', 'Pune'],
  ],
  'Sales',
);

test('detects the Excel Table, lets you rename it, registers typed columns', async ({ page }) => {
  await page.goto('/#/tool/query');
  await dropXlsx(page, '.dropzone', 'sales.xlsx', FILE);

  // Setup card appears with the table's real name, as SQL will take it.
  await page.waitForSelector('.source-card', { timeout: 60_000 });
  const nameInput = page.locator('.source-card .field-input').first();
  await expect(nameInput).toHaveValue('sales');

  // Rename the table, then register.
  await nameInput.fill('orders');
  await page.click('button:has-text("Register")');
  await page.waitForSelector('.schema-block summary:has-text("orders")');

  // Amount auto-detects as numeric → SUM works.
  await page.fill('.sql-editor', 'SELECT SUM(Amount) AS total FROM orders');
  await page.click('button:has-text("Run query")');
  await page.waitForSelector('#result .grid-row');
  const rows = await gridRows(page);
  expect(rows[0][1]).toBe('4,000');
});

test('skip type detection imports the column as text', async ({ page }) => {
  await page.goto('/#/tool/query');
  await dropXlsx(page, '.dropzone', 'sales.xlsx', FILE);
  await page.waitForSelector('.source-card', { timeout: 60_000 });

  // Tick "Skip type detection", register.
  await page.locator('.source-card-head .stage-skip').check();
  await page.click('button:has-text("Register")');
  await page.waitForSelector('.schema-block summary:has-text("sales")');

  await page.fill('.sql-editor', "SELECT typeof(Amount) AS t FROM sales LIMIT 1");
  await page.click('button:has-text("Run query")');
  await page.waitForSelector('#result .grid-row');
  const rows = await gridRows(page);
  expect(rows[0][1]).toBe('VARCHAR');
});

const BOOK = xlsxSheets([
  { name: 'Sheet3', aoa: [['Plant', 'Total'], ['P1', 30]] },
  { name: 'GLs', aoa: [['GL', 'Amount'], ['Sales', 10], ['Scrap', 20]] },
  { name: 'Order', aoa: [['Order No', 'Amount'], ['O-1', 30]] },
]);

test('SQL: each sheet is registered under the name shown, and plain SQL takes it', async ({ page }) => {
  await page.goto('/#/tool/query');
  await dropFile(page, '.dropzone', 'By Product Sales.xlsx', BOOK);
  const names = page.locator('.sheet-stage-row input.col-name');
  await expect(names).toHaveCount(3);
  const shown = () => names.evaluateAll((all) => all.map((x) => (x as HTMLInputElement).value));
  expect(await shown()).toEqual(['by_product_sales_sheet3', 'gls', 'order_table']);
  // What is typed takes its final form at once, and never doubles another.
  await names.nth(0).fill('Plant Totals');
  await names.nth(0).blur();
  await names.nth(1).fill('Plant totals');
  await names.nth(1).blur();
  expect(await shown()).toEqual(['plant_totals', 'plant_totals_2', 'order_table']);
  await names.nth(1).fill('GLs');
  await page.click('button:has-text("Register")');
  await expect(page.locator('.schema-block .schema-name')).toHaveText(['gls', 'order_table', 'plant_totals']);
  await page.fill('.sql-editor', 'SELECT sum(g.Amount) AS total FROM gls g, order_table');
  await page.click('button:has-text("Run query")');
  await expect(page.locator('#result .grid-row').first()).toContainText('30');
});

test('notebook: the names shown are the names in the code', async ({ page }) => {
  await page.goto('/#/tool/python');
  await dropFile(page, '.dropzone', 'By Product Sales.xlsx', BOOK);
  const names = page.locator('.sheet-stage-row input.col-name');
  await expect(names.nth(1)).toHaveValue('gls');
  await expect(page.locator('.name-as-pre').first()).toHaveText('df_');
  await names.nth(2).fill('df_Orders');
  await names.nth(2).blur();
  await expect(names.nth(2)).toHaveValue('orders');
  await page.locator('.sheet-stage-row input[type=checkbox]').first().uncheck();
  await page.click('button:has-text("Register")');
  await expect(page.locator('.schema-block .schema-name')).toHaveText([/^(df_)?gls$/, /^(df_)?orders$/], { timeout: 60_000 });
});
