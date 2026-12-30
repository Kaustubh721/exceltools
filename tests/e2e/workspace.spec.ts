// A file is added once and used in every tool (core/workspace.ts).
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import * as XLSX from 'xlsx';
import { dropFile, dropXlsx, gridRows, xlsxBase64, xlsxSheets } from './helpers';

test.setTimeout(120_000);

const BILLS = xlsxBase64([['Party', 'Amount'], ['Acme', 10], ['Beta', 20]]);
const go = async (page: Page, tool: string): Promise<void> => {
  await page.goto(`/#/tool/${tool}`);
  await page.waitForSelector('.dropzone, .workbook-bar'); // Convert puts the file in place of the box
};
const added = (page: Page) => page.locator('.dz-file');
const add = async (page: Page, name = 'bills.xlsx', b64 = BILLS): Promise<void> => {
  const n = Number(/\d+/.exec((await page.textContent('#filesbtn'))!)?.[0] ?? 0);
  await dropXlsx(page, '.dropzone', name, b64);
  await expect(page.locator('#filesbtn')).toHaveText(`Files (${n + 1})`);
};

test('the only file added opens by itself in the next tool', async ({ page }) => {
  await go(page, 'clean');
  await expect(page.locator('.dz-loaded')).toBeHidden();
  await expect(page.locator('.first-steps')).toBeVisible();
  await add(page);
  await expect(page.locator('.first-steps')).toBeHidden();

  await go(page, 'convert');
  await expect(page.locator('.workbook-bar')).toContainText('bills.xlsx');
  // Asking for another file is not answered with the same one.
  await page.click('button:has-text("Open another")');
  await expect(added(page)).toHaveText(/bills\.xlsx\s*2 rows\s*Open/);
  await expect(page.locator('.workbook-bar')).toHaveCount(0);
  await added(page).click();
  await expect(page.locator('.workbook-bar')).toContainText('bills.xlsx');

  for (const tool of ['split', 'dedupe', 'merge', 'recipe']) {
    await go(page, tool);
    await expect(page.locator('.header-pick').first(), tool).toBeVisible();
    await expect(added(page), `${tool} offers a file it has open`).toHaveCount(0);
    await expect(page.locator('.first-steps'), tool).toBeHidden();
  }
  await go(page, 'compare');
  await expect(page.locator('#dzA .slot-loaded')).toContainText('bills.xlsx');
  await page.locator('#dzB .dz-file').click();
  await expect(page.locator('#config')).toContainText('Key in A');

  // PDFs have their own reader, so spreadsheets are not offered there.
  await go(page, 'pdf');
  await expect(added(page)).toHaveCount(0);
});

test('Query and Pivot use the file, and Pivot leaves the tables of Query alone', async ({ page }) => {
  await go(page, 'query');
  await add(page);
  await page.click('button:has-text("Register")');
  await page.waitForSelector('.schema-block');

  await go(page, 'pivot');
  await page.locator('.checkbox-list input').first().check({ timeout: 60_000 });
  await page.locator('#config select').nth(-2).selectOption('Amount');
  await page.click('button:has-text("Build pivot")');
  expect((await gridRows(page)).map((r) => r.slice(-2))).toEqual([['Acme', '10'], ['Beta', '20']]);

  await page.goto('/#/tool/query');
  await page.fill('.sql-editor', 'SELECT SUM(Amount) AS t FROM Bills');
  await page.click('button:has-text("Run query")');
  expect((await gridRows(page))[0].at(-1)).toBe('30');
});

test('Query sets the file out once, and can be told no', async ({ page }) => {
  await go(page, 'clean');
  await add(page);
  await go(page, 'query');
  await expect(page.locator('.sheet-stage-row input.col-name')).toHaveCount(1);
  // Left and come back to, it is not set out a second time.
  await page.goto('/#/privacy');
  await go(page, 'query');
  await page.waitForTimeout(500);
  await expect(page.locator('.sheet-stage-row input.col-name')).toHaveCount(1);
  await page.click('button:has-text("Discard these files")');
  await page.waitForTimeout(500);
  await expect(page.locator('#setup')).toBeEmpty();
  await expect(page.locator('.first-steps')).toBeVisible();
  await added(page).click();
  await page.click('button:has-text("Register")');
  await page.waitForSelector('.schema-block');
});

test('Python takes a file added elsewhere', async ({ page }) => {
  await go(page, 'clean');
  await add(page);
  await go(page, 'python');
  await page.click('button:has-text("Register")');
  await page.waitForSelector('.schema-block', { timeout: 100_000 });
  await expect(page.locator('.schema-block')).toContainText('Bills');
});

test('several files go in together, and none of them twice', async ({ page }) => {
  await go(page, 'merge');
  await add(page, 'april.xlsx');
  await add(page, 'may.xlsx', xlsxBase64([['Party', 'Amount'], ['Acme', 5]]));
  await page.goto('/#/'); // without the #, the page would reload and forget them
  await go(page, 'merge');
  await expect(page.locator('#preview')).toBeEmpty();
  await expect(page.locator('.dz-loaded-label')).toHaveText('Choose a file to use here:');
  await page.click('button:has-text("Open all 2")');
  await expect(page.locator('#preview .sheet-meta')).toContainText('3 rows');
  await expect(added(page)).toHaveCount(0);
  await dropXlsx(page, '.dropzone', 'april.xlsx', BILLS);
  await expect(page.locator('.toast', { hasText: 'already in the list' })).toBeVisible();
  await expect(page.locator('#preview .sheet-meta')).toContainText('3 rows');
  // A tab taken out of the list can be put back.
  await page.locator('.file-row .btn-x').first().click();
  await expect(page.locator('#preview .sheet-meta')).toContainText('1 rows');
  await added(page).first().click();
  await expect(page.locator('#preview .sheet-meta')).toContainText('3 rows');
});

test('a header row chosen in one tool holds in the next', async ({ page }) => {
  await go(page, 'clean');
  await add(page, 'report.xlsx', xlsxSheets([{ name: 'S', aoa: [['Code', 'Name', 'Total'], ['Party', 'City', 'Amount'], ['Acme', 'Pune', 10]] }]));
  await page.selectOption('.header-pick', '1');
  await go(page, 'split');
  await expect(page.locator('.header-pick')).toHaveValue('1');
  await page.click('#filesbtn');
  await expect(page.locator('.files-row')).toContainText('1 row');
});

test('files can be added and removed from the bar at the top', async ({ page }) => {
  await page.goto('/');
  await page.click('#filesbtn');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('#filespop').getByRole('button', { name: 'Add files' }).click()]);
  await chooser.setFiles([
    { name: 'a.csv', mimeType: 'text/csv', buffer: Buffer.from('x,y\n1,2') },
    { name: 'b.csv', mimeType: 'text/csv', buffer: Buffer.from('x,y\n1,2') },
    { name: 'c.exe', mimeType: 'x', buffer: Buffer.from('no') },
  ]);
  await expect(page.locator('.toast', { hasText: 'Unsupported file type' })).toBeVisible();
  await expect(page.locator('.files-row')).toHaveCount(2);
  await page.getByRole('button', { name: 'Remove a.csv' }).click();
  await expect(page.locator('.files-row')).toHaveCount(1); // and the list is still open
  await page.locator('#content').click({ position: { x: 5, y: 5 } });
  await expect(page.locator('#filespop')).toBeHidden();

  await go(page, 'clean');
  await expect(page.locator('.wb-name')).toHaveText('b.csv');
  await add(page);
  await page.click('#filesbtn');
  await page.click('button:has-text("Remove all")');
  await expect(page.locator('#filesbtn')).toHaveText('Files');
  await expect(page.locator('.dz-loaded')).toBeHidden();
  // Nothing is kept past a reload.
  await add(page);
  await page.reload();
  await page.waitForSelector('.dropzone');
  await expect(page.locator('#filesbtn')).toHaveText('Files');
});

test('says so when the file has changed on the computer since', async ({ page }) => {
  const dir = await mkdtemp(join(tmpdir(), 'xt-'));
  const path = join(dir, 'bills.xlsx');
  try {
    await writeFile(path, Buffer.from(BILLS, 'base64'));
    const pick = async (): Promise<void> => {
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('.dropzone').click()]);
      await chooser.setFiles(path);
    };
    await go(page, 'clean');
    await pick();
    await expect(page.locator('.wb-name')).toHaveText('bills.xlsx');
    await page.waitForTimeout(1100); // file times can be to the second
    await writeFile(path, Buffer.from(xlsxBase64([['Party', 'Amount'], ['Acme', 99]]), 'base64'));

    await go(page, 'convert');
    await expect(page.locator('.toast', { hasText: 'You are using the older version' })).toBeVisible();
    expect((await gridRows(page, '#content')).length).toBe(2);

    await go(page, 'clean');
    await pick();
    await expect(page.locator('#config')).toContainText('(1 rows)');
    await expect(page.locator('#filesbtn')).toHaveText('Files (1)'); // one entry, the new one
    await page.click('button:has-text("Clean & preview")');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("Download cleaned")')]);
    const book = XLSX.read(await readFile((await dl.path())!));
    expect(XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]])).toEqual([{ Party: 'Acme', Amount: 99 }]);
  } finally {
    await rm(dir, { recursive: true });
  }
});

test('a tool left while it was reading does not draw over the next one', async ({ page }) => {
  await go(page, 'convert');
  const rows = Array.from({ length: 60_000 }, (_, i) => `Party ${i},${i}`).join('\n');
  await dropFile(page, '.dropzone', 'big.csv', Buffer.from(`Party,Amount\n${rows}`).toString('base64'));
  await page.goto('/#/tool/clean');
  await expect(page.locator('#filesbtn')).toHaveText('Files (1)', { timeout: 30_000 });
  await page.waitForTimeout(500);
  await expect(page.locator('#datapanel')).toBeHidden();
  await expect(page.locator('#config')).toBeEmpty();
  await expect(added(page)).toHaveText(/60,000 rows/);
});

test('Pivot left while it was loading says nothing', async ({ page }) => {
  await go(page, 'clean');
  await add(page);
  await page.evaluate(() => (location.hash = '#/tool/pivot'));
  await page.waitForSelector('#config .loading');
  await go(page, 'clean');
  await expect(page.locator('.wb-name')).toHaveText('bills.xlsx');
  await page.waitForTimeout(3000);
  await expect(page.locator('.toast', { hasText: 'Could not' })).toHaveCount(0);
});

test('a removed file is let go of by every tool', async ({ page }) => {
  // Driven by script: a page element Playwright has touched is kept alive by it.
  const cdp = await page.context().newCDPSession(page);
  const heap = async (): Promise<number> => {
    await page.waitForTimeout(500);
    await cdp.send('HeapProfiler.collectGarbage');
    return (await cdp.send('Runtime.getHeapUsage')).usedSize / 1e6;
  };
  await page.goto('/#/tool/clean');
  await page.waitForTimeout(1500);
  const run = (tools: string[]): Promise<void> =>
    page.evaluate(async (tools) => {
      const until = async (sel: string): Promise<void> => {
        for (let i = 0; i < 400 && !document.querySelector(sel); i++) await new Promise((r) => setTimeout(r, 50));
        if (!document.querySelector(sel)) throw new Error(`no ${sel} at ${location.hash}`);
      };
      const press = (text: string): void => [...document.querySelectorAll<HTMLElement>('#filespop button')].find((b) => b.textContent === text)!.click();
      const text = `Doc,Party,Amount\n${Array.from({ length: 80_000 }, (_, i) => `D${i},Party ${i},${i}.5`).join('\n')}`;
      const data = new DataTransfer();
      data.items.add(new File([text], 'big.csv'));
      await until('.dropzone');
      document.querySelector('.dropzone')!.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true }));
      await until('.header-pick');
      for (const t of tools) {
        document.querySelector('#content')!.replaceChildren();
        location.hash = `#/tool/${t}`;
        await until('.header-pick, #dzA .slot-loaded');
      }
      document.querySelector<HTMLElement>('#filesbtn')!.click();
      press('Remove');
      document.querySelector<HTMLElement>('#filesbtn')!.click();
      location.hash = '#/';
    }, tools);
  await run([]); // the parser and its worker are there from now on
  const before = await heap();
  await page.evaluate(() => (location.hash = '#/tool/clean'));
  await run(['split', 'merge', 'dedupe', 'compare', 'recipe', 'convert', 'pivot']);
  expect((await heap()) - before).toBeLessThan(4); // the file alone is about 9 MB
});
