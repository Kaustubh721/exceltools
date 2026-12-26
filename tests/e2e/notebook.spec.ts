// What the notebook tells you must be true: values arrive as the file has them,
// results show whole, and a figure that no longer holds says so.
import { test, expect, type Page } from '@playwright/test';
import * as XLSX from 'xlsx';
import { existsSync, readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dropFile, gridRows } from './helpers';

const pandas = existsSync('public/pyodide') && readdirSync('public/pyodide').some((f) => f.startsWith('pandas-'));
test.skip(!pandas, 'pandas is not staged in this build');
test.setTimeout(150_000);

/** 300 rows with an awkward value well past the first 200. */
function register(oddAmount: string | number): string {
  const rows: (string | number | null)[][] = [['ABC Ltd'], ['Vendor', 'Inv Date', 'Amount', 'Filed', 'Days']];
  for (let i = 0; i < 300; i++) rows.push([`V${i % 3}`, 45748 + (i % 40), i === 250 ? oddAmount : i === 7 ? null : 10, i % 2 ? 'Yes' : 'No', i]);
  const ws = XLSX.utils.aoa_to_sheet(rows);
  for (let i = 0; i < 300; i++) ws[`B${i + 3}`].z = 'dd-mmm-yyyy';
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'S');
  return XLSX.write(wb, { type: 'base64' });
}

async function open(page: Page, b64: string): Promise<void> {
  await page.goto('/#/tool/python');
  await dropFile(page, '.dropzone', 'reg.xlsx', b64);
  await page.click('button:has-text("Register")');
  await page.waitForSelector('.schema-block', { timeout: 120_000 });
}

const cell = (page: Page, i = 0) => page.locator('.nb-cell').nth(i);

/** Run code in a cell and return what it shows. */
async function run(page: Page, code: string, i = 0): Promise<{ text: string; rows: string[][] }> {
  await cell(page, i).locator('.ce-input').fill(code);
  const before = await cell(page, i).locator('.nb-count').innerText();
  await cell(page, i).locator('.nb-run').click();
  await expect(cell(page, i).locator('.nb-count')).not.toHaveText(before);
  await expect(cell(page, i)).toHaveClass(/is-ok|is-error/);
  const table = (await cell(page, i).locator('.out-table').count()) > 0;
  if (table) await cell(page, i).locator('.grid-row').first().waitFor();
  const rows = table ? (await gridRows(page, `.nb-cell:nth-child(${i + 1})`)).map((r) => r.slice(1)) : [];
  return { text: await cell(page, i).locator('.nb-out-host').innerText(), rows };
}

test('values arrive as the file has them', async ({ page }) => {
  await open(page, register('1,00,000'));
  // One row past 200 written as Indian text, and one blank.
  expect((await run(page, 'df_reg["Amount"].sum(), int(df_reg["Amount"].isna().sum())')).text).toContain('(102980.0, 1)');
  expect((await run(page, 'df_reg["Inv Date"].dt.month.value_counts()')).rows).toEqual([['4', '230'], ['5', '70']]);
  // "Yes" is still "Yes".
  expect((await run(page, 'len(df_reg[df_reg["Filed"] == "Yes"])')).text).toContain('150');
  await expect(page.locator('.schema-col', { hasText: 'Inv Date' })).toContainText('date');
  await expect(page.locator('.schema-look')).toHaveCount(0);
});

test('every kind of result shows, and shows as data', async ({ page }) => {
  await open(page, register(10));
  expect((await run(page, 'df_reg.head(2)[["Vendor", "Inv Date"]]')).rows).toEqual([['V0', '01 Apr 2025'], ['V1', '02 Apr 2025']]);
  expect((await run(page, '{"total": df_reg["Days"].sum(), "last": df_reg["Inv Date"].max()}')).rows).toEqual([['total', '44850'], ['last', '2025-05-10']]);
  expect((await run(page, 'df_reg.groupby("Vendor")["Vendor"].count()')).rows).toEqual([['V0', '100'], ['V1', '100'], ['V2', '100']]);
  expect((await run(page, 'pd.DataFrame({"r": [1.0, float("inf")], "acct": [1, 12345678901234567]})')).rows).toEqual([['1', '1'], ['inf', '12345678901234567']]);
  expect((await run(page, 'df_reg["Days"].mean()')).text).toMatch(/Value\s+149\.5/i);
  expect((await run(page, 'print("one")\nprint("two")')).text).toMatch(/one\ntwo/);
  const shown = await run(page, 'display(df_reg.head(1))\ndisplay(df_reg.tail(1))');
  expect(shown.rows).toHaveLength(2);
  // A cell cannot break the notebook by reusing a name it depends on.
  await run(page, 'json = 1\ntables = 2');
  expect((await run(page, 'json + tables')).text).toContain('3');
});

test('a column that cannot be read safely is flagged, and can be settled', async ({ page }) => {
  await open(page, register('N/A'));
  await expect(page.locator('.schema-look')).toHaveText('1 to check');
  await run(page, 'df_reg["Days"].sum()');
  await page.locator('.schema-open').click();
  const amount = page.locator('[data-column="Amount"]');
  await expect(amount.locator('.tv-note')).toContainText('"Amount" is mostly figures, but 1 value is not, such as "N/A"');
  await page.locator('.tv-look button').click();
  await expect(amount).toBeInViewport();
  await amount.locator('select').selectOption('number');
  await page.click('.table-manager button:has-text("Apply changes")');
  await page.locator('.schema-open').click();
  await expect(amount.locator('.tv-note')).toContainText('1 value could not be read as a number and became blank, such as "N/A"');
  await page.click('button:has-text("Back to notebook")');
  // The result above was made from the old table.
  await expect(cell(page).locator('.nb-stale')).toHaveText('Your data has changed since this ran. Run it again.');
  expect((await run(page, 'df_reg["Amount"].sum()')).text).toContain('2980.0');
  await expect(cell(page).locator('.nb-stale')).toBeEmpty();
});

test('Run all gives the same answer twice, and old results are marked', async ({ page }) => {
  await open(page, register(10));
  await cell(page).locator('.ce-input').fill('df_reg["Days"] *= 2\nleft_over = 1\ndf_reg["Days"].sum()');
  const all = page.locator('.nb-toolbar button:has-text("Run all")');
  for (let i = 0; i < 2; i++) {
    await all.click();
    await expect(page.locator('.toast').last()).toContainText('starting from your files as loaded');
    await expect(cell(page).locator('.nb-repr')).toHaveText('89700');
    await page.locator('.toast').last().waitFor({ state: 'detached' });
  }
  await cell(page).locator('.ce-input').fill('left_over');
  await expect(cell(page).locator('.nb-stale')).toHaveText('The code has changed since this ran. Run it again.');
  // Nothing made by a step that is gone may prop up a step that is still here.
  await all.click();
  await expect(cell(page).locator('.nb-err-title')).toContainText('"left_over" hasn\'t been created yet');
});

test('Export is checked against the notebook, and dates reach Excel as dates', async ({ page }) => {
  await open(page, register(10));
  await run(page, 'df_reg.groupby("Inv Date", as_index=False)["Days"].sum()');
  const exportNow = () => page.locator('.nb-toolbar button:has-text("Export")').click();
  const [dl] = await Promise.all([page.waitForEvent('download'), exportNow()]);
  await expect(page.locator('#nbchecks .checks-status')).toHaveText('All agree');
  await expect(page.locator('#nbchecks .checks-table.is-figures')).toContainText('Step 1: Days');
  await expect(page.locator('#nbchecks')).toContainText('reg.xlsx');
  const ws = XLSX.read(await readFile(await dl.path()), { cellNF: true }).Sheets['Step 1'];
  expect(ws.A2).toMatchObject({ t: 'n', v: 45748 });
  expect(ws.B2.v).toBe(0 + 40 + 80 + 120 + 160 + 200 + 240 + 280);

  // A result from code that has since changed is not exported without asking.
  await cell(page).locator('.ce-input').fill('1');
  let asked = '';
  page.once('dialog', (d) => {
    asked = d.message();
    void d.dismiss();
  });
  await exportNow();
  expect(asked).toContain('Step 1: the code or data has changed');
});
