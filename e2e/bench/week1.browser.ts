/**
 * WEEK 1 BROWSER BENCHMARK: how fast does a real browser get to something usable?
 *
 *   - Landing ready: navigation start -> "Create a room" button exists        (baseline)
 *   - Room ready:    navigation start -> editor shows the synced starter code
 *     (= HTML + JS + lazy editor chunk + WebSocket connect + Yjs sync + first render)
 *
 * Each visit uses a fresh browser context (empty cache, cold start), headless Chromium,
 * against the production server on loopback. Run: npm run browser-bench:w1 -w e2e
 */
import { chromium } from '@playwright/test';
import { Run } from '../../bench/src/report.js';
import { startSyncRoom } from '../../bench/src/proc.js';
import { fmt, fmtCI, summarizeLatency } from '../../bench/src/stats.js';
import { dotWhiskerChart } from '../../bench/src/charts.js';

const N = 20;
const SEED = 2026;

// tsx (esbuild) wraps named functions in a `__name(fn, "name")` helper. Functions we hand to
// page.evaluate/addInitScript are serialized into the browser, where that helper doesn't
// exist, so define a no-op version of it in every page first.
const NAME_SHIM = { content: 'window.__name = (f) => f;' };

// Runs inside the page before any app code: records when key elements first appear.
const READY_PROBE = () => {
  const w = window as unknown as { __ready: Record<string, number> };
  w.__ready = {};
  const check = () => {
    if (!w.__ready.landing && document.querySelector('[data-testid=create-room]')) w.__ready.landing = performance.now();
    const cm = document.querySelector('.cm-content');
    if (!w.__ready.editor && cm?.textContent?.includes('Welcome to SyncRoom')) w.__ready.editor = performance.now();
  };
  new MutationObserver(check).observe(document, { subtree: true, childList: true, characterData: true });
  // Paint timings are delivered asynchronously; observe them instead of reading them once.
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) if (e.name === 'first-contentful-paint') w.__ready.fcp = e.startTime;
    }).observe({ type: 'paint', buffered: true });
  } catch {
    /* paint timing unsupported */
  }
};

async function main() {
  const server = await startSyncRoom();
  const base = `http://127.0.0.1:${server.port}`;
  const browser = await chromium.launch();
  const run = await Run.create(1, 'browser', 'Week 1: page-ready times in headless Chromium');

  const landing: number[] = [];
  const landingFcp: number[] = [];
  const room: number[] = [];
  for (let i = 0; i < N + 2; i++) {
    for (const kind of ['landing', 'room'] as const) {
      const ctx = await browser.newContext();
      await ctx.addInitScript(NAME_SHIM);
      await ctx.addInitScript(READY_PROBE);
      const page = await ctx.newPage();
      await page.goto(kind === 'landing' ? `${base}/` : `${base}/r/bench-w1-${Date.now()}-${i}`);
      const key = kind === 'landing' ? 'landing' : 'editor';
      await page.waitForFunction((k) => (window as unknown as { __ready: Record<string, number> }).__ready[k] !== undefined, key);
      const t = await page.evaluate((k) => (window as unknown as { __ready: Record<string, number> }).__ready[k]!, key);
      // FCP arrives a frame or two after the DOM is ready; give it up to 1 s.
      const fcp = await page
        .waitForFunction(() => (window as unknown as { __ready: Record<string, number> }).__ready.fcp, undefined, { timeout: 1000 })
        .then((h) => h.jsonValue() as Promise<number>)
        .catch(() => NaN);
      if (i >= 2) {
        // first 2 visits warm up the server and the OS file cache
        if (kind === 'landing') {
          landing.push(t);
          landingFcp.push(fcp);
        } else room.push(t);
      }
      await ctx.close();
    }
  }
  await browser.close();
  await server.stop();

  const sl = summarizeLatency(landing, SEED);
  const sf = summarizeLatency(landingFcp.filter(Number.isFinite), SEED);
  const sr = summarizeLatency(room, SEED);
  run.set('pageReadyMs', { landingReady: sl, landingFirstContentfulPaint: sf, roomEditorReady: sr, raw: { landing, landingFcp, room } });
  run.text(
    `Headless Chromium, fresh browser context (cold cache) per visit, production build served from loopback. n = ${N} visits each after 2 warm-up visits. ` +
      'Times are from navigation start (performance.now() = 0). **Baseline:** the landing page, which loads no editor and opens no WebSocket.',
  );
  await run.table(
    'page_ready',
    ['Milestone', 'n', 'p50 ms', 'p50 95% CI', 'p95 ms', 'p95 95% CI', 'mean ms'],
    [
      // Headless browsers may not report paint timing; show the row only when we have samples.
      ...(sf.n > 0 ? [['Landing: first contentful paint', sf.n, fmt(sf.p50, 1), fmtCI(sf.p50CI, 1), fmt(sf.p95, 1), fmtCI(sf.p95CI, 1), fmt(sf.mean, 1)]] : []),
      ['Landing: Create button ready (baseline)', sl.n, fmt(sl.p50, 1), fmtCI(sl.p50CI, 1), fmt(sl.p95, 1), fmtCI(sl.p95CI, 1), fmt(sl.mean, 1)],
      ['Room: editor synced & rendered', sr.n, fmt(sr.p50, 1), fmtCI(sr.p50CI, 1), fmt(sr.p95, 1), fmtCI(sr.p95CI, 1), fmt(sr.mean, 1)],
    ],
  );
  await run.chart(
    'page_ready',
    dotWhiskerChart({
      title: 'Time to usable page (cold cache, loopback)',
      subtitle: `p50 with 95% bootstrap CI, n = ${N} visits each`,
      xLabel: 'Milestone',
      yLabel: 'ms from navigation start',
      categories: [...(sf.n > 0 ? ['Landing FCP'] : []), 'Landing ready*', 'Room editor ready'],
      series: [
        {
          name: 'p50',
          slot: 1,
          values: [...(sf.n > 0 ? [sf] : []), sl, sr].map((s) => ({ v: s.p50, lo: s.p50CI.lo, hi: s.p50CI.hi })),
        },
      ],
      unit: ' ms',
    }),
    'Median time to each milestone (* = baseline).',
  );
  run.headline(
    `Room page usable (editor synced) at p50 ${fmt(sr.p50, 0)} ms (95% CI ${fmtCI(sr.p50CI, 0)}), p95 ${fmt(sr.p95, 0)} ms; landing baseline p50 ${fmt(sl.p50, 0)} ms`,
  );
  await run.finish();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
