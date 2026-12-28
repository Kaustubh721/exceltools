// The app on a phone: touch, a narrow screen, and nothing hidden or out of reach.
import { test, expect, devices, type Page } from '@playwright/test';
import { gridRows } from './helpers';

const { defaultBrowserType: _, ...phone } = devices['Pixel 7'];
test.use(phone);

const BILLS = 'Bill No,Bill Date,Vendor Name,Amount\n' + Array.from({ length: 30 }, (_, i) => `INV/${101 + i},${String(1 + (i % 28)).padStart(2, '0')}/04/2025,Vendor ${i % 5},${1000 + i * 37.5}`).join('\n');

/** Through the file picker, as a finger would. */
async function pick(page: Page): Promise<void> {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('.dropzone').first().tap()]);
  await chooser.setFiles({ name: 'Purchase Register April 2025.csv', mimeType: 'text/csv', buffer: Buffer.from(BILLS) });
}
const covered = (page: Page, selector: string) =>
  page.locator(selector).first().evaluate((e) => {
    const r = e.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !(top && (e.contains(top) || top.contains(e)));
  });

test('phone: a table opens from the list, and the list gets out of the way', async ({ page }) => {
  await page.goto('/#/tool/query');
  await pick(page);
  // The name can be read and changed before it is registered.
  const name = page.locator('.sheet-stage-row input.col-name');
  await expect(name).toHaveValue('Purchase_Register_April_2025');
  expect((await name.boundingBox())!.width).toBeGreaterThan(200);
  await page.locator('button.btn:has-text("Register")').tap();
  await expect(page.locator('.src-chip-name')).toBeVisible();
  expect(await covered(page, '.src-chip-name')).toBe(false);
  await page.locator('#panelbtn').tap();
  await page.locator('.schema-open').tap();
  await expect(page.locator('.col-stats')).toBeVisible();
  await expect(page.locator('#datapanel')).not.toBeInViewport();
  // The type can be read, and typing in a box does not zoom an iPhone in.
  const type = page.getByLabel('Type of Amount');
  expect((await type.boundingBox())!.width).toBeGreaterThan(100);
  await expect(type).toHaveCSS('font-size', '16px');
  // The page itself never scrolls sideways; the tables inside it do.
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
});

test('phone: Merge shows which file is which, and a readable preview', async ({ page }) => {
  await page.goto('/#/tool/merge');
  await pick(page);
  const name = page.locator('.file-row .file-name').first();
  await expect(name).toContainText('Purchase Register April 2025');
  expect((await name.boundingBox())!.width).toBeGreaterThan(200);
  expect((await gridRows(page, '#content'))[1].at(-1)).toBe('1,037.50');
});
