import { expect, type Page } from '@playwright/test';

export const STARTER_SNIPPET = 'Welcome to SyncRoom';

/** Waits until the room page shows a live, synced editor. */
export async function waitForEditor(page: Page): Promise<void> {
  await expect(page.locator('.cm-content')).toContainText(STARTER_SNIPPET, { timeout: 10_000 });
  await expect(page.getByTestId('status')).toHaveAttribute('data-status', 'connected');
}

/** The shared document as this page's Yjs copy sees it. */
export function docText(page: Page): Promise<string> {
  return page.evaluate(() => window.__syncroom!.text.toString());
}

/** Click at the very end of the document and type there. */
export async function typeAtEnd(page: Page, text: string): Promise<void> {
  await page.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type(text);
}

export function uniqueRoom(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

declare global {
  interface Window {
    __syncroom?: {
      text: { toString(): string; length: number };
      provider: { disconnect(): void; connect(): void; wsconnected: boolean };
    };
  }
}
