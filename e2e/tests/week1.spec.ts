/**
 * WEEK 1 acceptance: "You can open a room and type in the editor."
 */
import { expect, test } from '@playwright/test';
import { docText, typeAtEnd, uniqueRoom, waitForEditor } from './helpers.js';

test('landing page → Create a room → lands in a fresh room with the editor', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: /SyncRoom/ })).toBeVisible();
  await page.getByTestId('create-room').click();
  await expect(page).toHaveURL(/\/r\/[2-9a-hjkmnp-z]{10}$/);
  await waitForEditor(page);
  const roomId = page.url().split('/r/')[1]!;
  await expect(page.getByTestId('room-id')).toHaveText(roomId);
  await expect(page).toHaveTitle(`${roomId} · SyncRoom`);
});

test('typing in the editor changes the shared document', async ({ page }) => {
  await page.goto(`/r/${uniqueRoom('w1-type')}`);
  await waitForEditor(page);
  await typeAtEnd(page, 'answer = 42');
  await expect(page.locator('.cm-content')).toContainText('answer = 42');
  expect(await docText(page)).toContain('answer = 42');
});

test('a room URL opened directly works (server falls back to the SPA)', async ({ page }) => {
  const id = uniqueRoom('w1-deeplink');
  const res = await page.goto(`/r/${id}`);
  expect(res?.status()).toBe(200);
  await waitForEditor(page);
  await expect(page.getByTestId('room-id')).toHaveText(id);
});

test('join form accepts a pasted full link', async ({ page, baseURL }) => {
  const id = uniqueRoom('w1-join');
  await page.goto('/');
  await page.getByPlaceholder('Paste a room link or ID').fill(`${baseURL}/r/${id}`);
  await page.getByRole('button', { name: 'Join' }).click();
  await expect(page).toHaveURL(new RegExp(`/r/${id}$`));
  await waitForEditor(page);
});

test('join form rejects garbage with a helpful message', async ({ page }) => {
  await page.goto('/');
  await page.getByPlaceholder('Paste a room link or ID').fill('not a room!');
  await page.getByRole('button', { name: 'Join' }).click();
  await expect(page.getByRole('alert')).toContainText('does not look like a room');
  await expect(page).toHaveURL(/\/$/);
});

test('unknown pages show a not-found screen with a way back', async ({ page }) => {
  await page.goto('/definitely/not/here');
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  await page.getByRole('button', { name: 'Go to start' }).click();
  await expect(page.getByTestId('create-room')).toBeVisible();
});

test('browser back/forward moves between landing and room', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('create-room').click();
  await waitForEditor(page);
  await page.goBack();
  await expect(page.getByTestId('create-room')).toBeVisible();
  await page.goForward();
  await waitForEditor(page);
});

test('the page has no console errors during a normal session', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto('/');
  await page.getByTestId('create-room').click();
  await waitForEditor(page);
  await typeAtEnd(page, 'x = 1');
  expect(errors).toEqual([]);
});
