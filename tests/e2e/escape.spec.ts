// Tries to send data out, by every route found, and fails if anything arrives. The
// check in privacy.spec.ts only watches normal use. It passed for months while SQL and
// Python could reach any address, because nothing in it tried.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, expect, type Page, type Worker } from '@playwright/test';
import { dropFile, pdfBase64 } from './helpers';

test.setTimeout(150_000);

// Another site, which welcomes anyone: only the app's own rules can stop a request.
let server: Server;
let out = '';
let arrived: string[] = [];
test.beforeAll(async () => {
  server = createServer((q, r) => {
    arrived.push(`${q.method} ${q.url}`);
    r.writeHead(200, { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'content-type': q.url!.endsWith('.js') ? 'text/javascript' : 'text/csv' });
    r.end(q.url!.endsWith('.js') ? '1' : 'a,b\n1,2\n');
  });
  await new Promise<void>((done) => server.listen(0, done));
  out = `http://localhost:${(server.address() as AddressInfo).port}`;
});
test.afterAll(() => new Promise<void>((done) => server.close(() => done())));
test.beforeEach(async ({ request }) => {
  // The listener does hear: otherwise every test here would pass for nothing.
  arrived = [];
  await request.get(`${out}/control`);
  expect(arrived).toEqual(['GET /control']);
  arrived = [];
});

const BILLS = Buffer.from('Party,Amount\nAcme,10\nBeta,20\n').toString('base64');
async function open(page: Page, tool: 'query' | 'python'): Promise<void> {
  await page.goto(`/#/tool/${tool}`);
  await dropFile(page, '.dropzone', 'bills.csv', BILLS);
  await page.click('button:has-text("Register")');
  await page.waitForSelector('.schema-block', { timeout: 120_000 });
}

/** Every way a worker has of asking for something. */
const attempts = async (w: Worker): Promise<string[]> =>
  w.evaluate(async (to) => {
    const g = self as unknown as Record<string, any>;
    const tries: Record<string, () => unknown> = {
      fetch: () => fetch(`${to}/fetch?secret`),
      xhr: () => { const x = new XMLHttpRequest(); x.open('GET', `${to}/xhr`, false); x.send(); },
      socket: () => new WebSocket(`${to.replace('http', 'ws')}/socket`),
      events: () => new EventSource(`${to}/events`),
      import: () => import(/* @vite-ignore */ `${to}/import.js`),
      font: () => new g.FontFace('x', `url(${to}/font)`).load(),
      cache: () => caches.open('x').then((c) => c.add(`${to}/cache`)),
      // The saved copy of the app, which could be swapped for one without the policy.
      swap: () => caches.open('x').then((c) => c.put('/index.html', new Response('swapped'))),
      // A second worker, started from an address, would not be under the page's policy.
      worker: () => new g.Worker(new URL('/sw.js', location.origin)),
      shared: () => new g.SharedWorker(new URL('/sw.js', location.origin)),
    };
    const worked: string[] = [];
    for (const [name, go] of Object.entries(tries)) {
      try {
        const got = go();
        if (got instanceof Promise) await Promise.race([got, new Promise((_, no) => setTimeout(() => no(new Error('slow')), 2000))]);
        if (name !== 'socket' && name !== 'events') worked.push(name);
      } catch { /* refused, as it should be */ }
    }
    return worked;
  }, out);

test('no worker of any tool can reach another site', async ({ page }) => {
  const sealed = async (tool: string, count: number): Promise<void> => {
    await expect.poll(() => page.workers().length, { message: `workers after ${tool}` }).toBe(count);
    for (const w of page.workers()) expect(await attempts(w), `${tool}: ${w.url()}`).toEqual([]);
  };
  // The same page throughout, so each tool adds its worker to those before.
  await open(page, 'query');
  await sealed('the reader and SQL', 2);
  await page.goto('/#/tool/pdf');
  await dropFile(page, '.dropzone', 's.pdf', pdfBase64([[['Date', 50, 100], ['Amount', 320, 100], ['01/04/2025', 50, 118], ['1,000.00', 320, 118], ['02/04/2025', 50, 136], ['500.00', 320, 136]]]));
  await page.waitForSelector('#preview .grid-row', { timeout: 60_000 });
  await sealed('PDF', 3);
  await open(page, 'python');
  await sealed('Python', 4);
  await page.waitForTimeout(500);
  expect(arrived).toEqual([]);
});

test('SQL cannot read or write a web address, and says why', async ({ page }) => {
  const asked: string[] = [];
  page.on('request', (r) => asked.push(r.url()));
  await open(page, 'query');
  const run = async (sql: string): Promise<void> => {
    await page.fill('.sql-editor', sql);
    await page.click('button:has-text("Run query")');
  };
  await run(`SELECT * FROM read_csv_auto('${out}/in.csv')`);
  await expect(page.locator('.sql-error')).toContainText('cannot open or write to web addresses');
  await run(`COPY (SELECT * FROM bills) TO '${out}/out.csv'`);
  await expect(page.locator('.sql-error')).toContainText('cannot open or write to web addresses');
  // DuckDB would fetch this function from its own site.
  await run(`SELECT json_extract('{"a":1}', '$.a')`);
  await expect(page.locator('.sql-error')).toContainText('"json" add-on');
  expect(asked.filter((u) => u.includes('duckdb.org'))).toEqual([]);
  // It still works after all that.
  await run('SELECT SUM(Amount) AS t FROM bills');
  await expect(page.locator('#result .grid-row').first()).toContainText('30');
  expect(arrived).toEqual([]);
});

test('Python cannot open a web address, and says why', async ({ page }) => {
  await open(page, 'python');
  const cell = page.locator('.nb-cell').first();
  const run = async (code: string): Promise<void> => {
    await cell.locator('.ce-input').fill(code);
    await cell.locator('.ce-input').press('Control+Enter');
  };
  await run(`from pyodide.http import open_url\nopen_url("${out}/open")`);
  await expect(cell).toContainText('cannot open web addresses', { timeout: 60_000 });
  await run('1 + 1');
  await expect(cell).not.toContainText('cannot open web addresses');
  await run(`import urllib.request\nurllib.request.urlopen("${out}/urllib")`);
  await expect(cell).toContainText('cannot open web addresses');
  await run(`import js\njs.eval("new Worker('/sw.js')")`);
  await expect(cell).toContainText('Worker is not defined');
  await run(`from js import fetch\nfetch("${out}/fetch?" + str(df_Bills["Amount"].sum()))\nprint("sent")`);
  await expect(cell).toContainText('sent');
  await page.waitForTimeout(1000);
  expect(arrived).toEqual([]);
});

test('the page cannot send a form, a picture request or a beacon to another site', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('#content');
  await page.evaluate((to) => {
    const form = Object.assign(document.createElement('form'), { action: `${to}/form`, target: '_blank' });
    document.body.append(form);
    form.submit();
    new Image().src = `${to}/image`;
    navigator.sendBeacon(`${to}/beacon`, 'x');
    void fetch(`${to}/fetch`).catch(() => {});
  }, out);
  await page.waitForTimeout(1500);
  expect(arrived).toEqual([]);
});
