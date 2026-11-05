/**
 * Records the ~2-minute SyncRoom demo video automatically (Playwright screen recording).
 *
 * One recorded page shows TWO people side by side: two iframes of the same room, one loaded
 * from http://127.0.0.1:<port> ("Ada") and one from http://localhost:<port> ("Bob"). Different
 * hostnames are different origins, so each iframe has its own storage = its own identity.
 * A caption bar on top narrates each step.
 *
 * Output: docs/demo/syncroom-demo.webm (+ screenshots used by the README).
 * Needs: `npm run build`, Docker (for Run). Run: npm run demo -w e2e
 */
import { mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { chromium, type FrameLocator } from '@playwright/test';
import { startSyncRoom } from '../../bench/src/proc.js';
import { REPO_ROOT } from '../../bench/src/report.js';

const OUT = path.join(REPO_ROOT, 'docs', 'demo');
const W = 1600;
const H = 900;

const IDENTITIES = `
  (() => {
    const who = location.hostname === '127.0.0.1'
      ? { name: 'Ada', color: '#f78166', colorLight: '#f7816633' }
      : location.hostname === 'localhost' ? { name: 'Bob', color: '#79c0ff', colorLight: '#79c0ff33' } : null;
    if (who) try { sessionStorage.setItem('syncroom.identity', JSON.stringify(who)); } catch {}
  })();`;

async function main() {
  mkdirSync(OUT, { recursive: true });
  const videoTmp = path.join(OUT, '.video-tmp');
  rmSync(videoTmp, { recursive: true, force: true });
  const srv = await startSyncRoom({ RUN_TIMEOUT_MS: '3000' });
  const port = srv.port;
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, recordVideo: { dir: videoTmp, size: { width: W, height: H } } });
  await ctx.addInitScript({ content: 'window.__name = (f) => f;' + IDENTITIES });
  const page = await ctx.newPage();

  await page.setContent(`<!doctype html><html><head><style>
    body{margin:0;background:#0d1117;font:600 20px system-ui,-apple-system,sans-serif;color:#e6edf3}
    #cap{height:56px;display:flex;align-items:center;gap:14px;padding:0 20px;border-bottom:1px solid #30363d}
    #cap b{color:#7ee787;font-family:ui-monospace,Menlo,monospace}
    #row{display:flex;gap:8px;padding:8px;height:${H - 56 - 16}px}
    .col{flex:1;display:flex;flex-direction:column;border:1px solid #30363d;border-radius:8px;overflow:hidden}
    .who{font-size:14px;padding:6px 10px;background:#161b22;color:#8b949e}
    iframe{flex:1;border:0;width:100%}
  </style></head><body>
    <div id="cap"><b>&lt;/&gt; SyncRoom</b><span id="text">Two people, two browsers, one room</span></div>
    <div id="row">
      <div class="col"><div class="who">Ada's browser</div><iframe id="ada" src="http://127.0.0.1:${port}/"></iframe></div>
      <div class="col"><div class="who">Bob's browser</div><iframe id="bob" src="about:blank"></iframe></div>
    </div></body></html>`);

  const caption = (t: string) => page.evaluate((x) => (document.getElementById('text')!.textContent = x), t);
  const pause = (ms: number) => page.waitForTimeout(ms);
  const ada: FrameLocator = page.frameLocator('#ada');
  const bob: FrameLocator = page.frameLocator('#bob');
  const shot = (name: string) => page.screenshot({ path: path.join(OUT, `${name}.png`) });
  /**
   * Types at the CURRENT cursor (no click). Real key events for every character, but newlines go
   * in as plain text input: a real Enter triggers the editor's auto-indent, and the code below
   * already carries its own indentation (typing both would double-indent it).
   */
  const typeCode = async (text: string, delay = 85) => {
    for (const ch of text) {
      if (ch === '\n') await page.keyboard.insertText('\n');
      else await page.keyboard.type(ch);
      await page.waitForTimeout(delay);
    }
  };

  // 1. Create a room and share it
  await caption('Ada opens SyncRoom and creates a room');
  await pause(2400);
  await ada.getByTestId('create-room').click();
  await ada.locator('.cm-content').waitFor();
  const roomUrl = await page.frames().find((f) => f.url().includes('/r/'))!.url();
  await pause(1920);
  await caption('She shares the link; Bob opens it in his browser');
  await page.evaluate((u) => ((document.getElementById('bob') as HTMLIFrameElement).src = u), roomUrl.replace('127.0.0.1', 'localhost'));
  await bob.locator('.cm-content').waitFor();
  await pause(3200);
  await shot('01-room');

  // 2. Live editing with cursors
  await caption('Ada types: Bob sees every keystroke and her cursor, live');
  await ada.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+End');
  await typeCode('\ndef fib(n: int) -> int:\n    a, b = 0, 1\n    for _ in range(n):\n        a, b = b, a + b\n    return a\n');
  await pause(1920);
  await shot('02-live-typing');

  await caption('Bob selects code: Ada sees his selection highlighted');
  await bob.locator('.cm-line', { hasText: 'def fib' }).click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
  await pause(4000);
  await shot('03-selection');

  // 3. Simultaneous typing: no conflicts
  await caption('Both type at the same time: the CRDT merges everything, nothing lost');
  await bob.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+End');
  await typeCode('\nprint([fib(i) for i in range(10)])', 70);
  await ada.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+Home');
  await typeCode('# fibonacci demo\n', 70);
  await pause(2400);

  // 4. Who's here
  await caption("Who's here: names, colors, and which line each person is on");
  await bob.getByTestId('peers').click();
  await pause(4000);
  await shot('04-people');
  await page.keyboard.press('Escape');

  // 5. Run in the sandbox, output for everyone
  await caption('Ada presses Run: the code runs in a locked-down Docker sandbox');
  await ada.getByTestId('run').click();
  await ada.getByTestId('run-exit').waitFor();
  await caption('…and the output streams to everyone in the room');
  await pause(4000);
  await shot('05-run');

  // 6. Isolation
  await caption('The sandbox has no network…');
  const replaceAll = async (who: FrameLocator, code: string) => {
    await who.locator('.cm-content').click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('Backspace');
    await page.keyboard.insertText(code);
  };
  await replaceAll(bob, 'import urllib.request\ntry:\n    urllib.request.urlopen("http://example.com", timeout=2)\nexcept Exception as e:\n    print("blocked:", type(e).__name__)\n');
  await pause(1280);
  await bob.getByTestId('run').click();
  await bob.getByTestId('run-exit').waitFor();
  await pause(4000);
  await caption('…and a time limit: an infinite loop gets stopped');
  await replaceAll(bob, 'while True:\n    pass\n');
  await pause(1280);
  await bob.getByTestId('run').click();
  await bob.locator('[data-testid=run-exit][data-reason=timeout]').waitFor({ timeout: 15000 });
  await pause(4000);
  await shot('06-timeout');

  // 7. Second language
  await caption('Switch the room to JavaScript: it changes for everyone');
  await ada.getByTestId('language').selectOption('javascript');
  await replaceAll(ada, 'const squares = [1, 2, 3, 4].map((x) => x * x);\nconsole.log("squares:", squares);\n');
  await pause(1600);
  await ada.getByTestId('run').click();
  await ada.getByTestId('run-exit').waitFor();
  await pause(4000);
  await shot('07-javascript');

  // 8. Offline + reconnect
  await caption('Bob loses his connection, but keeps typing…');
  await bob.locator('[data-testid=status]').waitFor();
  await page.frames().find((f) => f.url().includes('localhost'))!.evaluate(() => (window as unknown as { __syncroom: { provider: { disconnect(): void } } }).__syncroom.provider.disconnect());
  await bob.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+End');
  await typeCode('\n// typed while offline', 70);
  await pause(2400);
  await caption('…and when he reconnects, his edits merge in: nothing lost');
  await page.frames().find((f) => f.url().includes('localhost'))!.evaluate(() => (window as unknown as { __syncroom: { provider: { connect(): void } } }).__syncroom.provider.connect());
  await ada.locator('.cm-content', { hasText: 'typed while offline' }).waitFor();
  await pause(4000);
  await shot('08-reconnect');

  // 9. Persistence
  await caption('Rooms are saved: Bob reloads and everything is still there');
  // (The parent can't call reload() inside a cross-origin iframe; re-assigning src does the same.)
  await page.evaluate(() => {
    const f = document.getElementById('bob') as HTMLIFrameElement;
    f.src = f.src;
  });
  await bob.locator('.cm-content').waitFor();
  await pause(4800);
  await caption('SyncRoom: React + CodeMirror + Yjs (CRDT) + WebSockets + Docker sandbox + Postgres/Redis');
  await pause(5600);

  const video = page.video();
  await ctx.close();
  await browser.close();
  await srv.stop();
  const src = await video!.path();
  renameSync(src, path.join(OUT, 'syncroom-demo.webm'));
  rmSync(videoTmp, { recursive: true, force: true });
  console.log('demo written:', path.relative(REPO_ROOT, path.join(OUT, 'syncroom-demo.webm')), readdirSync(OUT).filter((f) => f.endsWith('.png')).length, 'screenshots');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

