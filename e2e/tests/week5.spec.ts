/**
 * WEEK 5 (browser part): a second language, chosen per room and shared by everyone.
 * Persistence across restarts and multi-instance behavior are covered by server integration
 * tests (server/test/persistence.test.ts, scale.test.ts) and the week-5 benchmark, because
 * they need to restart / multiply the server, which the Playwright web server can't do.
 */
import { expect, test, type Browser, type Page } from '@playwright/test';
import { uniqueRoom, waitForEditor } from './helpers.js';

async function openPerson(browser: Browser, room: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto(`/r/${room}`);
  await waitForEditor(page);
  return page;
}

async function setCode(page: Page, code: string) {
  await page.evaluate((c) => {
    const t = window.__syncroom!.text as unknown as { length: number; delete(i: number, n: number): void; insert(i: number, s: string): void };
    t.delete(0, t.length);
    t.insert(0, c);
  }, code);
}

test('switching the room to JavaScript switches it for everyone, and Run uses Node', async ({ browser, request }) => {
  const info = (await (await request.get('/api/sandbox')).json()) as { available: boolean };
  test.skip(!info.available, 'Docker is not available');
  const room = uniqueRoom('w5-js');
  const ada = await openPerson(browser, room);
  const bob = await openPerson(browser, room);
  await expect(bob.getByTestId('language')).toHaveValue('python');

  await ada.getByTestId('language').selectOption('javascript');
  await expect(bob.getByTestId('language')).toHaveValue('javascript');

  await setCode(ada, 'const xs = [1, 2, 3];\nconsole.log("sum is", xs.reduce((a, b) => a + b, 0));\n');
  await expect(bob.locator('.cm-content')).toContainText('const xs');
  await bob.getByTestId('run').click(); // Bob runs it: the room's language, not a per-person setting
  for (const p of [ada, bob]) {
    await expect(p.getByTestId('output')).toContainText('sum is 6');
    await expect(p.getByTestId('run-banner')).toContainText('main.js (JavaScript (Node 24))');
  }
});

test('the language choice is part of the document: it is still there after a reload', async ({ browser }) => {
  const room = uniqueRoom('w5-lang-persist');
  const ada = await openPerson(browser, room);
  await ada.getByTestId('language').selectOption('javascript');
  await ada.reload();
  await expect(ada.locator('.cm-content')).toBeVisible();
  await expect(ada.getByTestId('language')).toHaveValue('javascript');
});

test('JavaScript syntax highlighting turns on without reloading the editor', async ({ browser }) => {
  const room = uniqueRoom('w5-highlight');
  const ada = await openPerson(browser, room);
  await setCode(ada, 'const answer = 42;\n');
  const colorOf = (word: string) =>
    ada.evaluate((w) => {
      const span = [...document.querySelectorAll('.cm-line span')].find((el) => el.textContent === w);
      return span ? getComputedStyle(span).color : getComputedStyle(document.querySelector('.cm-line')!).color;
    }, word);
  // Under Python, "const" is an ordinary name; under JavaScript it is a keyword, colored differently.
  const before = await colorOf('const');
  await ada.getByTestId('language').selectOption('javascript');
  await expect.poll(() => colorOf('const')).not.toBe(before);
  // And the editor was not torn down: the text is intact.
  await expect(ada.locator('.cm-content')).toContainText('const answer = 42;');
});
