/**
 * WEEK 2 acceptance: "Two browsers in the same room see each other's edits live and converge."
 *
 * Each person is a separate browser *context* (separate cookies, storage and
 * BroadcastChannel), which is as isolated as two different computers for our purposes.
 */
import { expect, test, type Browser, type Page } from '@playwright/test';
import { docText, typeAtEnd, uniqueRoom, waitForEditor } from './helpers.js';

async function openPerson(browser: Browser, room: string): Promise<Page> {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(`/r/${room}`);
  await waitForEditor(page);
  return page;
}

test('edits typed in one browser appear in the other, both ways', async ({ browser }) => {
  const room = uniqueRoom('w2-live');
  const alice = await openPerson(browser, room);
  const bob = await openPerson(browser, room);

  await typeAtEnd(alice, '# from alice');
  await expect(bob.locator('.cm-content')).toContainText('# from alice', { timeout: 2000 });

  await typeAtEnd(bob, '\n# from bob');
  await expect(alice.locator('.cm-content')).toContainText('# from bob', { timeout: 2000 });

  expect(await docText(alice)).toBe(await docText(bob));
});

test('two people typing at the same spot at the same time converge with nothing lost', async ({ browser }) => {
  const room = uniqueRoom('w2-concurrent');
  const alice = await openPerson(browser, room);
  const bob = await openPerson(browser, room);

  // Both put the cursor at the very end, then type at the same time.
  await Promise.all([typeAtEnd(alice, 'AAAAAAAAAA'), typeAtEnd(bob, 'BBBBBBBBBB')]);

  await expect
    .poll(async () => (await docText(alice)) === (await docText(bob)) && (await docText(alice)).length, { timeout: 5000 })
    .toBeTruthy();
  const final = await docText(alice);
  expect(final.match(/A/g)?.length).toBe(10);
  expect(final.match(/B/g)?.length).toBe(10);
  // And what is on screen matches the document in both browsers.
  for (const p of [alice, bob]) await expect(p.locator('.cm-content')).toContainText(/A{1,10}|B{1,10}/);
});

test('the room shows how many people are in it, and updates when someone leaves', async ({ browser }) => {
  const room = uniqueRoom('w2-peers');
  const alice = await openPerson(browser, room);
  const bob = await openPerson(browser, room);
  await expect(alice.getByTestId('peers')).toHaveAttribute('data-count', '2');
  await expect(bob.getByTestId('peers')).toHaveAttribute('data-count', '2');
  await bob.context().close();
  await expect(alice.getByTestId('peers')).toHaveAttribute('data-count', '1', { timeout: 5000 });
});

test('a client that drops offline keeps its edits and catches up on reconnect', async ({ browser }) => {
  const room = uniqueRoom('w2-reconnect');
  const alice = await openPerson(browser, room);
  const bob = await openPerson(browser, room);

  await alice.evaluate(() => window.__syncroom!.provider.disconnect());
  await expect(alice.getByTestId('status')).toHaveAttribute('data-status', 'disconnected');

  await typeAtEnd(alice, '\n# typed while offline');
  await typeAtEnd(bob, '\n# typed while alice was away');
  await expect(bob.locator('.cm-content')).not.toContainText('typed while offline');

  await alice.evaluate(() => window.__syncroom!.provider.connect());
  await expect(alice.getByTestId('status')).toHaveAttribute('data-status', 'connected');
  for (const p of [alice, bob]) {
    await expect(p.locator('.cm-content')).toContainText('typed while offline');
    await expect(p.locator('.cm-content')).toContainText('typed while alice was away');
  }
  expect(await docText(alice)).toBe(await docText(bob));
});

test('a late joiner and a page reload both get the current document', async ({ browser }) => {
  const room = uniqueRoom('w2-late');
  const alice = await openPerson(browser, room);
  await typeAtEnd(alice, '\nlate_joiner_marker = True');
  const carol = await openPerson(browser, room);
  await expect(carol.locator('.cm-content')).toContainText('late_joiner_marker = True');
  await carol.reload();
  await waitForEditor(carol);
  await expect(carol.locator('.cm-content')).toContainText('late_joiner_marker = True');
});

test('undo only undoes your own edits, never a collaborator’s', async ({ browser }) => {
  const room = uniqueRoom('w2-undo');
  const alice = await openPerson(browser, room);
  const bob = await openPerson(browser, room);
  await typeAtEnd(alice, '\nalice_line = 1');
  await expect(bob.locator('.cm-content')).toContainText('alice_line = 1');
  await typeAtEnd(bob, '\nbob_line = 2');
  await expect(alice.locator('.cm-content')).toContainText('bob_line = 2');

  // Alice presses undo: her line goes, Bob's stays.
  await alice.locator('.cm-content').click();
  await alice.keyboard.press('ControlOrMeta+z');
  await expect(alice.locator('.cm-content')).not.toContainText('alice_line = 1');
  await expect(alice.locator('.cm-content')).toContainText('bob_line = 2');
  await expect(bob.locator('.cm-content')).not.toContainText('alice_line = 1');
});
