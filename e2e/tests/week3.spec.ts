/**
 * WEEK 3 acceptance: "Each person sees the others' cursors move in real time."
 * Plus: names (rename), who's-here list with cursor lines, jump to cursor, away status,
 * and cursors staying attached to the right text while others edit.
 */
import { expect, test, type Browser, type Page } from '@playwright/test';
import { typeAtEnd, uniqueRoom, waitForEditor } from './helpers.js';

async function openPerson(browser: Browser, room: string, name: string): Promise<Page> {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(`/r/${room}`);
  await waitForEditor(page);
  await renameTo(page, name);
  return page;
}

async function renameTo(page: Page, name: string) {
  await page.getByTestId('peers').click();
  const input = page.getByTestId('rename-input');
  await input.fill(name);
  await input.press('Enter');
  await page.keyboard.press('Escape'); // close the panel
}

/** In `page`, where is `name`'s caret? Returns the text of its line and how much of that line is before it. */
function caretOf(page: Page, name: string) {
  return page.evaluate((n) => {
    const caret = document.querySelector(`.cm-remoteCaret[data-peer-name="${CSS.escape(n)}"]`);
    if (!caret) return null;
    const line = caret.closest('.cm-line')!;
    const r = document.createRange();
    r.setStart(line, 0);
    r.setEndBefore(caret);
    const label = caret.querySelector('.cm-remoteCaretLabel')!.textContent;
    const lineText = (line.textContent ?? '').replace(label ?? '', '').replace(/⁠/g, '');
    return { lineText, before: r.toString().replace(/⁠/g, ''), label };
  }, name);
}

async function clickLine(page: Page, contains: string, key: 'Home' | 'End') {
  await page.locator('.cm-line', { hasText: contains }).first().click();
  await page.keyboard.press(key);
}

test('I see where the other person’s cursor is, with their name, and it follows them', async ({ browser }) => {
  const room = uniqueRoom('w3-cursor');
  const ada = await openPerson(browser, room, 'Ada');
  const bob = await openPerson(browser, room, 'Bob');

  await clickLine(ada, 'def greet', 'Home');
  await expect.poll(() => caretOf(bob, 'Ada')).toMatchObject({ before: '', label: 'Ada' });
  expect((await caretOf(bob, 'Ada'))!.lineText).toContain('def greet');

  await ada.keyboard.press('End');
  await expect.poll(async () => (await caretOf(bob, 'Ada'))?.before).toBe('def greet(name: str) -> str:');

  await clickLine(ada, 'print(greet', 'Home');
  await expect.poll(async () => (await caretOf(bob, 'Ada'))?.lineText).toContain('print(greet');
});

test('a selection shows up highlighted in the other browser', async ({ browser }) => {
  const room = uniqueRoom('w3-select');
  const ada = await openPerson(browser, room, 'Ada');
  const bob = await openPerson(browser, room, 'Bob');
  await clickLine(ada, 'def greet', 'Home');
  await ada.keyboard.press('Shift+End');
  await expect(bob.locator('.cm-remoteSelection')).toHaveText('def greet(name: str) -> str:');
});

test('renaming updates my label and the people list for everyone, without reconnecting', async ({ browser }) => {
  const room = uniqueRoom('w3-rename');
  const ada = await openPerson(browser, room, 'Ada');
  const bob = await openPerson(browser, room, 'Bob');
  await clickLine(ada, 'def greet', 'Home');
  await expect.poll(async () => (await caretOf(bob, 'Ada'))?.label).toBe('Ada');

  await renameTo(ada, 'Ada Lovelace');
  await expect.poll(async () => (await caretOf(bob, 'Ada Lovelace'))?.label).toBe('Ada Lovelace');
  await bob.getByTestId('peers').click();
  await expect(bob.getByTestId('peer-row').filter({ hasText: 'Ada Lovelace' })).toBeVisible();
  await expect(ada.getByTestId('status')).toHaveAttribute('data-status', 'connected');
});

test('names are cleaned up; empty names are rejected', async ({ browser }) => {
  const room = uniqueRoom('w3-names');
  const ada = await openPerson(browser, room, '   Ada​   L.  ');
  await ada.getByTestId('peers').click();
  await expect(ada.getByTestId('rename-input')).toHaveValue('Ada L.');
  await ada.getByTestId('rename-input').fill('   ');
  await ada.getByTestId('rename-input').press('Enter');
  await expect(ada.getByTestId('rename-input')).toHaveValue('Ada L.');
});

test('a cursor stays on the same code when someone else inserts lines above it', async ({ browser }) => {
  const room = uniqueRoom('w3-anchor');
  const ada = await openPerson(browser, room, 'Ada');
  const bob = await openPerson(browser, room, 'Bob');
  await clickLine(ada, 'print(greet', 'Home');
  await expect.poll(async () => (await caretOf(bob, 'Ada'))?.lineText).toContain('print(greet');

  // Bob inserts lines at the very top of the file.
  await bob.locator('.cm-content').click();
  await bob.keyboard.press('ControlOrMeta+Home');
  await bob.keyboard.type('import os\nimport sys\n');
  await expect.poll(async () => (await caretOf(bob, 'Ada'))?.lineText).toContain('print(greet');
  expect((await caretOf(bob, 'Ada'))!.before).toBe('');
});

test('the people list shows each cursor line, and "jump" scrolls to it', async ({ browser }) => {
  const room = uniqueRoom('w3-jump');
  const ada = await openPerson(browser, room, 'Ada');
  const bob = await openPerson(browser, room, 'Bob');
  // Make a long file and park Ada near the bottom.
  await typeAtEnd(ada, Array.from({ length: 80 }, (_, i) => `x${i} = ${i}`).join('\n'));
  await ada.keyboard.press('ControlOrMeta+End');
  await bob.locator('.cm-content').click();
  await bob.keyboard.press('ControlOrMeta+Home');
  const adaCaret = bob.locator('.cm-remoteCaret[data-peer-name="Ada"]');
  await expect(adaCaret).not.toBeInViewport();

  await bob.getByTestId('peers').click();
  const row = bob.getByTestId('peer-row').filter({ hasText: 'Ada' });
  await expect(row).toHaveAttribute('data-line', /^(8[0-9])$/);
  await row.getByRole('button', { name: 'Ada' }).click();
  await expect(adaCaret).toBeInViewport();
});

test('a person whose tab is hidden shows as away', async ({ browser }) => {
  const room = uniqueRoom('w3-away');
  const ada = await openPerson(browser, room, 'Ada');
  const bob = await openPerson(browser, room, 'Bob');
  await clickLine(ada, 'def greet', 'Home');
  await expect.poll(async () => (await caretOf(bob, 'Ada'))?.label).toBe('Ada');

  // Simulate Ada switching to another tab.
  await ada.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(async () => (await caretOf(bob, 'Ada'))?.label).toBe('Ada (away)');
  await bob.getByTestId('peers').click();
  await expect(bob.getByTestId('peer-row').filter({ hasText: 'Ada' })).toHaveAttribute('data-away', 'true');
});

test('I can click and drag-select right where someone else’s cursor is', async ({ browser }) => {
  const room = uniqueRoom('w3-click-through');
  const ada = await openPerson(browser, room, 'Ada');
  const bob = await openPerson(browser, room, 'Bob');
  // Park Bob's cursor at the very start of the file, then Ada drags from exactly there.
  await bob.locator('.cm-content').click();
  await bob.keyboard.press('ControlOrMeta+Home');
  const bobCaret = ada.locator('.cm-remoteCaret[data-peer-name="Bob"]');
  // Wait until Ada sees Bob's caret at the START of line 1 (his click landed elsewhere first).
  await expect.poll(async () => (await caretOf(ada, 'Bob'))?.lineText.includes('Welcome to SyncRoom') && (await caretOf(ada, 'Bob'))?.before).toBe('');
  const box = await bobCaret.boundingBox();
  const line3 = await ada.locator('.cm-line').nth(3).boundingBox();
  await ada.mouse.move(box!.x + 1, box!.y + box!.height / 2);
  await ada.mouse.down();
  await ada.mouse.move(line3!.x + 200, line3!.y + line3!.height / 2, { steps: 10 });
  await ada.mouse.up();
  const selected = await ada.evaluate(() => getSelection()?.toString() ?? '');
  expect(selected.startsWith('# Welcome to SyncRoom!')).toBe(true);
  expect(selected).not.toContain('\u2060');
});

test('leaving removes my cursor and my row for everyone else', async ({ browser }) => {
  const room = uniqueRoom('w3-leave');
  const ada = await openPerson(browser, room, 'Ada');
  const bob = await openPerson(browser, room, 'Bob');
  await clickLine(ada, 'def greet', 'Home');
  await expect(bob.locator('.cm-remoteCaret[data-peer-name="Ada"]')).toHaveCount(1);
  await ada.context().close();
  await expect(bob.locator('.cm-remoteCaret[data-peer-name="Ada"]')).toHaveCount(0);
  await expect(bob.getByTestId('peers')).toHaveAttribute('data-count', '1');
});
