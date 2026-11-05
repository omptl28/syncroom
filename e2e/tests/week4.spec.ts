/**
 * WEEK 4 acceptance: "Pressing Run executes code in isolation and streams output to everyone."
 * Needs Docker (Colima/Docker Desktop). The E2E server runs with RUN_TIMEOUT_MS=3000.
 */
import { expect, test, type Browser, type Page } from '@playwright/test';
import { uniqueRoom, waitForEditor } from './helpers.js';

async function openPerson(browser: Browser, room: string, name: string, expectText?: string): Promise<Page> {
  const ctx = await browser.newContext();
  await ctx.addInitScript({
    content: `sessionStorage.setItem('syncroom.identity', JSON.stringify({ name: ${JSON.stringify(name)}, color: '#f78166', colorLight: '#f7816633' }));`,
  });
  const page = await ctx.newPage();
  await page.goto(`/r/${room}`);
  if (expectText) await expect(page.locator('.cm-content')).toContainText(expectText);
  else await waitForEditor(page);
  return page;
}

/** Replace the whole shared document (same effect as a collaborator typing it). */
async function setCode(page: Page, code: string) {
  await page.evaluate((c) => {
    const t = window.__syncroom!.text as unknown as { length: number; delete(i: number, n: number): void; insert(i: number, s: string): void };
    t.delete(0, t.length);
    t.insert(0, c);
  }, code);
  await expect(page.locator('.cm-content')).toContainText(code.split('\n')[0]!);
}

test.beforeEach(async ({ request }) => {
  const info = (await (await request.get('/api/sandbox')).json()) as { available: boolean };
  test.skip(!info.available, 'Docker is not available on this machine');
});

test('Run executes the room’s code and BOTH people see the output', async ({ browser }) => {
  const room = uniqueRoom('w4-run');
  const ada = await openPerson(browser, room, 'Ada');
  const bob = await openPerson(browser, room, 'Bob');
  await setCode(ada, 'print("hello from", "the sandbox")\nprint(sum(range(10)))\n');
  await expect(bob.locator('.cm-content')).toContainText('the sandbox');

  await ada.getByTestId('run').click();
  for (const p of [ada, bob]) {
    await expect(p.getByTestId('output')).toContainText('hello from the sandbox\n45');
    await expect(p.getByTestId('run-banner')).toContainText('Ada ran main.py (Python 3.12)');
    await expect(p.getByTestId('run-exit')).toHaveAttribute('data-reason', 'ok');
    await expect(p.getByTestId('run-exit')).toContainText('Finished');
  }
});

test('Ctrl/⌘+Enter runs the file from inside the editor (and does not insert a line)', async ({ browser }) => {
  const room = uniqueRoom('w4-shortcut');
  const ada = await openPerson(browser, room, 'Ada');
  await setCode(ada, 'print("via shortcut")\n');
  await ada.locator('.cm-content').click();
  await ada.keyboard.press('ControlOrMeta+Enter');
  await expect(ada.getByTestId('output')).toContainText('via shortcut');
  expect(await ada.evaluate(() => window.__syncroom!.text.toString())).toBe('print("via shortcut")\n');
});

test('output streams live: the other person sees early lines before the program ends', async ({ browser }) => {
  const room = uniqueRoom('w4-stream');
  const ada = await openPerson(browser, room, 'Ada');
  const bob = await openPerson(browser, room, 'Bob');
  await setCode(ada, 'import time\nprint("first", flush=True)\ntime.sleep(1.5)\nprint("second")\n');
  await ada.getByTestId('run').click();
  await expect(bob.getByTestId('output')).toContainText('first');
  // At this moment the run is still going and "second" has not arrived yet.
  await expect(bob.getByTestId('output')).toHaveAttribute('data-status', 'running');
  await expect(bob.getByTestId('output')).not.toContainText('second');
  await expect(bob.getByTestId('output')).toContainText('second');
  await expect(bob.getByTestId('output')).toHaveAttribute('data-status', 'done');
});

test('anyone can Stop a run; everyone sees it stopped', async ({ browser }) => {
  const room = uniqueRoom('w4-stop');
  const ada = await openPerson(browser, room, 'Ada');
  const bob = await openPerson(browser, room, 'Bob');
  await setCode(ada, 'import time\nwhile True:\n    print("tick", flush=True)\n    time.sleep(0.2)\n');
  await ada.getByTestId('run').click();
  await expect(bob.getByTestId('output')).toContainText('tick');
  await bob.getByTestId('stop').click();
  for (const p of [ada, bob]) {
    await expect(p.getByTestId('run-exit')).toHaveAttribute('data-reason', 'stopped');
    await expect(p.getByTestId('run-exit')).toContainText('Stopped by a user');
    await expect(p.getByTestId('run')).toBeEnabled();
  }
});

test('errors go to stderr (shown in red) with the exit code', async ({ browser }) => {
  const room = uniqueRoom('w4-error');
  const ada = await openPerson(browser, room, 'Ada');
  await setCode(ada, 'print("ok so far")\n1 / 0\n');
  await ada.getByTestId('run').click();
  await expect(ada.getByTestId('run-exit')).toHaveAttribute('data-reason', 'error');
  await expect(ada.getByTestId('run-exit')).toContainText('Exited with code 1');
  await expect(ada.locator('.output-body .stderr')).toContainText('ZeroDivisionError');
});

test('an infinite loop is stopped by the time limit', async ({ browser }) => {
  const room = uniqueRoom('w4-timeout');
  const ada = await openPerson(browser, room, 'Ada');
  await setCode(ada, 'while True:\n    pass\n');
  await ada.getByTestId('run').click();
  await expect(ada.getByTestId('run-exit')).toHaveAttribute('data-reason', 'timeout', { timeout: 15_000 });
  await expect(ada.getByTestId('run-exit')).toContainText('time limit (3 s)');
});

test('someone who joins after a run sees its output', async ({ browser }) => {
  const room = uniqueRoom('w4-late');
  const ada = await openPerson(browser, room, 'Ada');
  await setCode(ada, 'print("for whoever comes next")\n');
  await ada.getByTestId('run').click();
  await expect(ada.getByTestId('run-exit')).toHaveAttribute('data-reason', 'ok');
  const carol = await openPerson(browser, room, 'Carol', 'for whoever comes next');
  await expect(carol.getByTestId('output')).toContainText('for whoever comes next');
  await expect(carol.getByTestId('run-banner')).toContainText('Ada ran');
});

test('the sandboxed program cannot reach the network', async ({ browser }) => {
  const room = uniqueRoom('w4-net');
  const ada = await openPerson(browser, room, 'Ada');
  await setCode(
    ada,
    'import urllib.request\ntry:\n    urllib.request.urlopen("http://example.com", timeout=2)\n    print("NETWORK OPEN")\nexcept Exception as e:\n    print("blocked:", type(e).__name__)\n',
  );
  await ada.getByTestId('run').click();
  await expect(ada.getByTestId('output')).toContainText('blocked:');
  await expect(ada.getByTestId('output')).not.toContainText('NETWORK OPEN');
});
