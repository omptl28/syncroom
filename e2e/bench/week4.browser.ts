/**
 * WEEK 4 BROWSER BENCHMARK: click Run in one browser -> output appears in the other.
 * BASELINE: the same output appearing in the clicking browser's own pane.
 * Needs Docker (Colima). Run: npm run browser-bench:w4 -w e2e
 */
import { chromium, type Browser, type Page } from '@playwright/test';
import { Run } from '../../bench/src/report.js';
import { startSyncRoom } from '../../bench/src/proc.js';
import { ecdf, fmt, fmtCI, quantile, summarizeLatency } from '../../bench/src/stats.js';
import { lineChart } from '../../bench/src/charts.js';

const SEED = 2026;
const N = 25;
const WARMUP = 3;
const NAME_SHIM = { content: 'window.__name = (f) => f;' };

type W = Window & { __armed: string | null; __seen: number | null; __click: number | null };

async function person(browser: Browser, url: string): Promise<Page> {
  const ctx = await browser.newContext();
  await ctx.addInitScript(NAME_SHIM);
  const page = await ctx.newPage();
  await page.goto(url);
  await page.waitForFunction(() => document.querySelector('.cm-content')?.textContent?.includes('Welcome to SyncRoom'));
  await page.evaluate(() => {
    const w = window as unknown as W;
    const abs = () => performance.timeOrigin + performance.now();
    w.__armed = null;
    w.__seen = null;
    const out = document.querySelector('[data-testid=output]')!;
    new MutationObserver(() => {
      if (w.__armed && w.__seen === null && out.textContent!.includes(w.__armed)) w.__seen = abs();
    }).observe(out, { subtree: true, childList: true, characterData: true });
    // Capture phase: the moment the click lands, before React handles it.
    document.addEventListener('pointerdown', (e) => {
      if ((e.target as Element).closest('[data-testid=run]')) w.__click = abs();
    }, true);
  });
  return page;
}

async function main() {
  const server = await startSyncRoom();
  const url = `http://127.0.0.1:${server.port}/r/bench-w4-${Date.now()}`;
  const browser = await chromium.launch();
  const run = await Run.create(4, 'browser', 'Week 4: Run click → output in another browser');
  const ada = await person(browser, url);
  const bob = await person(browser, url);

  const remote: number[] = [];
  const local: number[] = [];
  for (let i = 0; i < N + WARMUP; i++) {
    const marker = `out-${i}-${Math.random().toString(36).slice(2, 6)}`;
    await ada.evaluate((m) => {
      const t = window.__syncroom!.text as unknown as { length: number; delete(i: number, n: number): void; insert(i: number, s: string): void };
      t.delete(0, t.length);
      t.insert(0, `print("${m}")\n`);
    }, marker);
    await bob.waitForFunction((m) => document.querySelector('.cm-content')!.textContent!.includes(m), marker);
    for (const p of [ada, bob])
      await p.evaluate((m) => {
        const w = window as unknown as W;
        w.__armed = m;
        w.__seen = null;
      }, marker);
    await ada.waitForTimeout(600); // same idle gap before every run (the Docker VM is slower after idle, see week4.ts)
    await ada.getByTestId('run').click();
    await bob.waitForFunction(() => (window as unknown as W).__seen !== null, undefined, { timeout: 15000 });
    await ada.waitForFunction(() => (window as unknown as W).__seen !== null, undefined, { timeout: 15000 });
    await ada.waitForFunction(() => document.querySelector('[data-testid=output]')?.getAttribute('data-status') === 'done');
    const click = await ada.evaluate(() => (window as unknown as W).__click!);
    const a = await ada.evaluate(() => (window as unknown as W).__seen!);
    const b = await bob.evaluate(() => (window as unknown as W).__seen!);
    if (i >= WARMUP) {
      local.push(a - click);
      remote.push(b - click);
    }
  }
  await browser.close();
  await server.stop();

  const sr = summarizeLatency(remote, SEED);
  const sl = summarizeLatency(local, SEED);
  run.set('runToOutputMs', { remote: sr, local: sl, raw: { remote, local } });
  run.text(
    `Headless Chromium, two isolated contexts, production server + Colima Docker on the same Mac. n = ${N} runs (after ${WARMUP} warm-up), 600 ms idle before each. ` +
      'Timed from the Run click (pointerdown) in A to the printed line appearing in each browser’s output pane. **Baseline:** A’s own pane (what the person who clicked sees).',
  );
  await run.table(
    'run_to_output',
    ['Measurement', 'n', 'p50 ms', 'p50 95% CI', 'p95 ms', 'p95 95% CI', 'max ms'],
    [
      ['Clicker’s own pane (baseline)', sl.n, fmt(sl.p50, 1), fmtCI(sl.p50CI, 1), fmt(sl.p95, 1), fmtCI(sl.p95CI, 1), fmt(sl.max, 1)],
      ['Other person’s pane', sr.n, fmt(sr.p50, 1), fmtCI(sr.p50CI, 1), fmt(sr.p95, 1), fmtCI(sr.p95CI, 1), fmt(sr.max, 1)],
    ],
  );
  const sorted = (xs: number[]) => [...xs].sort((x, y) => x - y);
  await run.chart(
    'run_to_output_cdf',
    lineChart({
      title: 'Run click → output visible',
      subtitle: 'Share of runs whose first output line was visible within x ms',
      xLabel: 'ms after clicking Run',
      yLabel: 'share of runs',
      yIsFraction: true,
      xMax: Math.max(quantile(sorted(remote), 0.99), quantile(sorted(local), 0.99)),
      series: [
        { name: 'Other person', slot: 1, points: ecdf(remote) },
        { name: 'Clicker (baseline)', slot: 2, points: ecdf(local) },
      ],
    }),
    'Run-to-output latency in real browsers. Dots mark p50, p95, p99.',
  );
  run.headline(
    `Run click → output in the OTHER browser p50 ${fmt(sr.p50, 0)} ms (95% CI ${fmtCI(sr.p50CI, 0)}), p95 ${fmt(sr.p95, 0)} ms; clicker's own pane p50 ${fmt(sl.p50, 0)} ms`,
  );
  await run.finish();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
