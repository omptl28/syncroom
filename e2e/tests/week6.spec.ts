/**
 * WEEK 6: polish + a regression found while recording the demo.
 */
import { expect, test, type Browser, type Page } from '@playwright/test';
import { uniqueRoom, waitForEditor } from './helpers.js';

async function openAs(browser: Browser, room: string, name: string): Promise<Page> {
  const ctx = await browser.newContext();
  await ctx.addInitScript({
    content: `sessionStorage.setItem('syncroom.identity', JSON.stringify({ name: ${JSON.stringify(name)}, color: '#f78166', colorLight: '#f7816633' }));`,
  });
  const page = await ctx.newPage();
  await page.goto(`/r/${room}`);
  await waitForEditor(page);
  return page;
}

test('after a reconnect, both people see each other again immediately (not after the 15 s heartbeat)', async ({ browser }) => {
  const room = uniqueRoom('w6-reconnect-presence');
  const ada = await openAs(browser, room, 'Ada');
  const bob = await openAs(browser, room, 'Bob');
  await expect(bob.getByTestId('peers')).toHaveAttribute('data-count', '2');

  await bob.evaluate(() => window.__syncroom!.provider.disconnect());
  await expect(ada.getByTestId('peers')).toHaveAttribute('data-count', '1');
  await bob.evaluate(() => window.__syncroom!.provider.connect());

  await expect(bob.getByTestId('peers')).toHaveAttribute('data-count', '2', { timeout: 3000 });
  await expect(ada.getByTestId('peers')).toHaveAttribute('data-count', '2', { timeout: 3000 });
});

test('the landing page explains what SyncRoom does', async ({ page }) => {
  await page.goto('/');
  const features = page.getByRole('list', { name: 'What you get' });
  await expect(features.getByRole('listitem')).toHaveCount(4);
  await expect(features).toContainText('sandbox');
});

test('phone-sized screens: the room has no horizontal page scroll and Run stays reachable', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 375, height: 812 } });
  const page = await ctx.newPage();
  await page.goto(`/r/${uniqueRoom('w6-mobile')}`);
  await waitForEditor(page);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await expect(page.getByTestId('run')).toBeInViewport();
});
