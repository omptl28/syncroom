/**
 * WEEK 2 BROWSER BENCHMARK: keystroke on one screen -> character on another screen.
 *
 * Two isolated browser contexts (two "people") in one room. Person A presses real keys;
 * we timestamp the keydown event inside A's page, and the moment the character appears in
 * B's editor DOM (MutationObserver) and B's next animation frame (≈ when it is painted).
 *
 * Baseline: the same keystroke's LOCAL echo in A's own editor. That is the cost of the
 * editor itself; anything above it is the network + server + Yjs + remote render.
 *
 * Clocks: both pages use performance.timeOrigin + performance.now(), an absolute
 * high-resolution timestamp from the same machine clock, so cross-page subtraction is valid.
 * Run: npm run browser-bench:w2 -w e2e
 */
import { chromium, type Page } from '@playwright/test';
import { Run } from '../../bench/src/report.js';
import { startSyncRoom } from '../../bench/src/proc.js';
import { ecdf, fmt, fmtCI, quantile, summarizeLatency } from '../../bench/src/stats.js';
import { lineChart } from '../../bench/src/charts.js';

const N = 200;
const WARMUP = 10;
const SEED = 2026;

// tsx (esbuild) wraps named functions in a `__name(fn, "name")` helper. Functions we hand to
// page.evaluate/addInitScript are serialized into the browser, where that helper doesn't
// exist, so define a no-op version of it in every page first.
const NAME_SHIM = { content: 'window.__name = (f) => f;' };

type ProbeWindow = Window & {
  __expect: string | null;
  __seen: number | null;
  __frame: number | null;
  __keydown: number | null;
};

/** Installed in BOTH pages: notes when the expected token first shows up in the editor DOM. */
function installProbe(page: Page) {
  return page.evaluate(() => {
    const w = window as unknown as ProbeWindow;
    const abs = () => performance.timeOrigin + performance.now();
    w.__expect = null;
    w.__seen = null;
    w.__frame = null;
    w.__keydown = null;
    const content = document.querySelector('.cm-content')!;
    new MutationObserver(() => {
      if (w.__expect && w.__seen === null && content.textContent!.includes(w.__expect)) {
        w.__seen = abs();
        requestAnimationFrame(() => (w.__frame = abs()));
      }
    }).observe(content, { subtree: true, childList: true, characterData: true });
    // Capture phase on window: runs before CodeMirror handles the key.
    window.addEventListener('keydown', (e) => e.key === ';' && (w.__keydown = abs()), true);
  });
}

async function openPerson(browser: import('@playwright/test').Browser, url: string) {
  const ctx = await browser.newContext();
  await ctx.addInitScript(NAME_SHIM);
  const page = await ctx.newPage();
  await page.goto(url);
  await page.waitForFunction(() => document.querySelector('.cm-content')?.textContent?.includes('Welcome to SyncRoom'));
  await installProbe(page);
  return page;
}

async function main() {
  const server = await startSyncRoom();
  const url = `http://127.0.0.1:${server.port}/r/bench-w2-${Date.now()}`;
  const browser = await chromium.launch();
  const run = await Run.create(2, 'browser', 'Week 2: keystroke-to-screen latency between two browsers');
  const alice = await openPerson(browser, url);
  const bob = await openPerson(browser, url);

  await alice.locator('.cm-content').click();
  await alice.keyboard.press('ControlOrMeta+End');
  await alice.keyboard.press('Enter');

  const remoteDom: number[] = [];
  const remoteFrame: number[] = [];
  const localDom: number[] = [];
  for (let i = 0; i < N + WARMUP; i++) {
    const token = `k${i};`;
    const arm = (p: Page) =>
      p.evaluate((t) => {
        const w = window as unknown as ProbeWindow;
        w.__expect = t;
        w.__seen = null;
        w.__frame = null;
      }, token);
    await Promise.all([arm(alice), arm(bob)]);
    await alice.keyboard.type(`k${i}`);
    await alice.keyboard.press(';'); // the timed keystroke
    await bob.waitForFunction(() => (window as unknown as ProbeWindow).__frame !== null, undefined, { timeout: 5000 });
    await alice.waitForFunction(() => (window as unknown as ProbeWindow).__seen !== null, undefined, { timeout: 5000 });
    const kd = await alice.evaluate(() => (window as unknown as ProbeWindow).__keydown!);
    const local = await alice.evaluate(() => (window as unknown as ProbeWindow).__seen!);
    const [seen, frame] = await bob.evaluate(() => {
      const w = window as unknown as ProbeWindow;
      return [w.__seen!, w.__frame!] as const;
    });
    if (i >= WARMUP) {
      remoteDom.push(seen - kd);
      remoteFrame.push(frame - kd);
      localDom.push(local - kd);
    }
    if (i % 8 === 7) {
      await alice.keyboard.press('Escape'); // close any autocomplete popup so Enter is a newline
      await alice.keyboard.press('Enter');
    }
  }
  const same = (await alice.evaluate(() => window.__syncroom!.text.toString())) === (await bob.evaluate(() => window.__syncroom!.text.toString()));
  await browser.close();
  await server.stop();

  const rd = summarizeLatency(remoteDom, SEED);
  const rf = summarizeLatency(remoteFrame, SEED);
  const ld = summarizeLatency(localDom, SEED);
  run.set('keystrokeLatencyMs', { remoteDom: rd, remoteNextFrame: rf, localEcho: ld, convergedAtEnd: same, raw: { remoteDom, remoteFrame, localDom } });
  run.text(
    `Headless Chromium, two separate browser contexts in one room, production server on loopback. n = ${N} keystrokes after ${WARMUP} warm-up. ` +
      'Timed from the keydown event in the typing page. **Baseline:** local echo (the same keystroke appearing in the typist’s own editor). ' +
      `Both documents identical at the end: **${same ? 'yes' : 'NO'}**.`,
  );
  await run.table(
    'keystroke_latency',
    ['Measurement', 'n', 'p50 ms', 'p50 95% CI', 'p95 ms', 'p95 95% CI', 'p99 ms', 'max ms'],
    [
      ['Local echo in own editor (baseline)', ld.n, fmt(ld.p50, 2), fmtCI(ld.p50CI, 2), fmt(ld.p95, 2), fmtCI(ld.p95CI, 2), fmt(ld.p99, 2), fmt(ld.max, 2)],
      ['Other browser: DOM updated', rd.n, fmt(rd.p50, 2), fmtCI(rd.p50CI, 2), fmt(rd.p95, 2), fmtCI(rd.p95CI, 2), fmt(rd.p99, 2), fmt(rd.max, 2)],
      ['Other browser: next frame (≈ painted)', rf.n, fmt(rf.p50, 2), fmtCI(rf.p50CI, 2), fmt(rf.p95, 2), fmtCI(rf.p95CI, 2), fmt(rf.p99, 2), fmt(rf.max, 2)],
    ],
  );
  const sorted = (xs: number[]) => [...xs].sort((a, b) => a - b);
  await run.chart(
    'keystroke_latency_cdf',
    lineChart({
      title: 'Keystroke → other person’s screen (2 browsers, loopback)',
      subtitle: 'Share of keystrokes visible within x ms (x axis clipped at p99)',
      xLabel: 'ms after keydown',
      yLabel: 'share of keystrokes',
      yIsFraction: true,
      xMax: Math.max(quantile(sorted(remoteDom), 0.99), quantile(sorted(localDom), 0.99)), // size the axis to the plotted series
      series: [
        { name: 'Other browser (DOM)', slot: 1, points: ecdf(remoteDom) },
        { name: 'Local echo (baseline)', slot: 2, points: ecdf(localDom) },
      ],
    }),
    'Keystroke latency CDF: remote vs local echo. Dots mark p50, p95, p99.',
  );
  run.headline(
    `Keystroke → other browser's DOM p50 ${fmt(rd.p50, 2)} ms (95% CI ${fmtCI(rd.p50CI, 2)}), p95 ${fmt(rd.p95, 2)} ms (95% CI ${fmtCI(rd.p95CI, 2)}); local-echo baseline p50 ${fmt(ld.p50, 2)} ms`,
  );
  run.headline(`Keystroke → other browser's next frame p50 ${fmt(rf.p50, 1)} ms, p95 ${fmt(rf.p95, 1)} ms; documents identical at end: ${same ? 'yes' : 'no'}`);
  await run.finish();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
