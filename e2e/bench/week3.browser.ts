/**
 * WEEK 3 BROWSER BENCHMARK: live cursors in real browsers.
 *
 *   D. Cursor-move latency: arrow key in browser A -> A's caret redrawn at the new spot in
 *      browser B's editor. BASELINE: a typed character's latency, same pages, interleaved.
 *   E. Presence traffic per scenario (typing, holding an arrow key, drag-selecting), counted
 *      from the messages browser A actually sends, with the default 50 ms cursor throttle vs
 *      no throttle (BASELINE: `?cursorThrottleMs=0`). Also checks the FINAL cursor position
 *      always arrives (throttling must never drop the last move), and that browser B sends no
 *      presence while only A moves (the echo fix, in real browsers).
 *
 * Run: npm run browser-bench:w3 -w e2e   (needs `npm run build`)
 */
import { chromium, type Browser, type Page } from '@playwright/test';
import { Run } from '../../bench/src/report.js';
import { getJson, startSyncRoom } from '../../bench/src/proc.js';
import { ecdf, fmt, fmtCI, meanCI, quantile, summarizeLatency } from '../../bench/src/stats.js';
import { dotWhiskerChart, lineChart } from '../../bench/src/charts.js';

const SEED = 2026;
const N = 150;
const WARMUP = 10;
const REPS = 5;

// tsx wraps named functions in __name(); define it in the page (see week1.browser.ts).
const NAME_SHIM = { content: 'window.__name = (f) => f;' };

/** Counts WebSocket messages this page sends, split into document sync (type 0) and presence (type 1). */
const SEND_COUNTER = {
  content: `
  window.__sent = { sync: 0, aw: 0, syncBytes: 0, awBytes: 0 };
  const origSend = WebSocket.prototype.send;
  WebSocket.prototype.send = function (data) {
    const u8 = data instanceof Uint8Array ? data : data instanceof ArrayBuffer ? new Uint8Array(data) : null;
    if (u8 && u8.length) {
      if (u8[0] === 1) { window.__sent.aw++; window.__sent.awBytes += u8.length; }
      else if (u8[0] === 0) { window.__sent.sync++; window.__sent.syncBytes += u8.length; }
    }
    return origSend.call(this, data);
  };`,
};

type Sent = { sync: number; aw: number; syncBytes: number; awBytes: number };
type W = Window & {
  __sent: Sent;
  __armed: string | null;
  __seen: number | null;
  __keydown: number | null;
  __syncroom: { provider: { awareness: { getLocalState(): any; getStates(): Map<number, any>; clientID: number } } };
};

async function person(browser: Browser, url: string, name: string, color: string): Promise<Page> {
  const ctx = await browser.newContext();
  await ctx.addInitScript(NAME_SHIM);
  await ctx.addInitScript(SEND_COUNTER);
  await ctx.addInitScript({
    content: `sessionStorage.setItem('syncroom.identity', JSON.stringify({ name: ${JSON.stringify(name)}, color: '${color}', colorLight: '${color}33' }));`,
  });
  const page = await ctx.newPage();
  await page.goto(url);
  await page.waitForFunction(() => document.querySelector('.cm-content')?.textContent?.includes('Welcome to SyncRoom'));
  return page;
}

/** In B: note when `name`'s caret is (re)drawn, or when `token` appears, after being armed. */
async function installObserver(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as W;
    const abs = () => performance.timeOrigin + performance.now();
    w.__armed = null;
    w.__seen = null;
    const content = document.querySelector('.cm-content')!;
    new MutationObserver((records) => {
      const armed = w.__armed;
      if (!armed || w.__seen !== null) return;
      if (armed.startsWith('caret:')) {
        const sel = `.cm-remoteCaret[data-peer-name="${armed.slice(6)}"]`;
        for (const r of records)
          for (const n of Array.from(r.addedNodes))
            if (n instanceof Element && (n.matches(sel) || n.querySelector(sel))) {
              w.__seen = abs();
              return;
            }
      } else if (content.textContent!.includes(armed.slice(5))) {
        w.__seen = abs();
      }
    }).observe(content, { subtree: true, childList: true, characterData: true });
    window.addEventListener('keydown', () => (w.__keydown = abs()), true);
  });
}

const arm = (page: Page, what: string) =>
  page.evaluate((x) => {
    const w = window as unknown as W;
    w.__armed = x;
    w.__seen = null;
  }, what);

async function latencySuite(browser: Browser, base: string) {
  const url = `${base}/r/bench-w3-lat-${Date.now()}`;
  const ada = await person(browser, url, 'Ada', '#f78166');
  const bob = await person(browser, url, 'Bob', '#79c0ff');
  await installObserver(ada);
  await installObserver(bob);
  await ada.locator('.cm-content').click();
  await ada.keyboard.press('ControlOrMeta+End');
  await ada.keyboard.press('Enter');
  await ada.keyboard.press('Enter');
  await ada.keyboard.press('ArrowUp');
  await ada.waitForTimeout(300);

  const cursor: number[] = [];
  const typing: number[] = [];
  for (let i = 0; i < N + WARMUP; i++) {
    // Cursor move (alternate down/up so we stay on two lines).
    await arm(bob, 'caret:Ada');
    await ada.keyboard.press(i % 2 === 0 ? 'ArrowDown' : 'ArrowUp');
    await bob.waitForFunction(() => (window as unknown as W).__seen !== null, undefined, { timeout: 5000 });
    const kd1 = await ada.evaluate(() => (window as unknown as W).__keydown!);
    const seen1 = await bob.evaluate(() => (window as unknown as W).__seen!);
    await ada.waitForTimeout(60); // let the throttle window pass: we measure an isolated move

    // Typed character (baseline).
    const token = `c${i};`;
    await arm(bob, `text:${token}`);
    await ada.keyboard.type(`c${i}`);
    await ada.keyboard.press(';');
    await bob.waitForFunction(() => (window as unknown as W).__seen !== null, undefined, { timeout: 5000 });
    const kd2 = await ada.evaluate(() => (window as unknown as W).__keydown!);
    const seen2 = await bob.evaluate(() => (window as unknown as W).__seen!);
    await ada.waitForTimeout(60);
    if (i >= WARMUP) {
      cursor.push(seen1 - kd1);
      typing.push(seen2 - kd2);
    }
  }
  await ada.context().close();
  await bob.context().close();
  return { cursor, typing };
}

interface ScenarioResult {
  throttleMs: number;
  scenario: string;
  rep: number;
  adaPresenceMsgs: number;
  adaPresenceBytes: number;
  adaSyncMsgs: number;
  bobPresenceMsgs: number;
  finalCursorDelivered: boolean;
  /** Wall-clock length of the scenario's input phase (ms): the harness adds overhead per step. */
  durationMs: number;
  /** Number of input events (keys / mouse moves) in the scenario. */
  inputEvents: number;
}

async function trafficSuite(browser: Browser, base: string, metricsUrl: string): Promise<ScenarioResult[]> {
  const out: ScenarioResult[] = [];
  for (const throttleMs of [50, 0]) {
    for (let rep = 0; rep < REPS; rep++) {
      const room = `${base}/r/bench-w3-traffic-${throttleMs}-${rep}-${Date.now()}`;
      const ada = await person(browser, `${room}?cursorThrottleMs=${throttleMs}`, 'Ada', '#f78166');
      const bob = await person(browser, room, 'Bob', '#79c0ff');
      await ada.locator('.cm-content').click();
      await ada.waitForTimeout(300);

      const scenarios: [string, number, () => Promise<void>][] = [
        [
          'typing 100 characters',
          100,
          async () => {
            await ada.keyboard.press('ControlOrMeta+End');
            await ada.keyboard.type('abcdefghij'.repeat(10), { delay: 30 });
          },
        ],
        [
          'holding an arrow key (60 key presses)',
          60,
          async () => {
            await ada.keyboard.press('ControlOrMeta+Home');
            await ada.waitForTimeout(100);
            for (let k = 0; k < 60; k++) {
              await ada.keyboard.press('ArrowRight');
              await ada.waitForTimeout(33);
            }
          },
        ],
        [
          'drag-selecting 7 lines (60 mouse moves)',
          60,
          async () => {
            const first = await ada.locator('.cm-line').nth(0).boundingBox();
            const last = await ada.locator('.cm-line').nth(6).boundingBox();
            await ada.mouse.move(first!.x + 2, first!.y + first!.height / 2);
            await ada.mouse.down();
            for (let k = 1; k <= 60; k++) {
              const t = k / 60;
              await ada.mouse.move(first!.x + 2 + t * 300, first!.y + first!.height / 2 + t * (last!.y - first!.y));
              await ada.waitForTimeout(16);
            }
            await ada.mouse.up();
          },
        ],
      ];

      for (const [scenario, inputEvents, act] of scenarios) {
        const reset = (p: Page) => p.evaluate(() => Object.assign((window as unknown as W).__sent, { sync: 0, aw: 0, syncBytes: 0, awBytes: 0 }));
        await Promise.all([reset(ada), reset(bob)]);
        const t0 = performance.now();
        await act();
        const durationMs = performance.now() - t0;
        await ada.waitForTimeout(400); // trailing edge + delivery
        const a = await ada.evaluate(() => ({ ...(window as unknown as W).__sent }));
        const b = await bob.evaluate(() => ({ ...(window as unknown as W).__sent }));
        // Did Bob receive Ada's FINAL cursor? Compare Ada's own state with Bob's view of it.
        const adaState = await ada.evaluate(() => {
          const aw = (window as unknown as W).__syncroom.provider.awareness;
          return { id: aw.clientID, cursor: JSON.stringify(aw.getLocalState()?.cursor ?? null) };
        });
        const bobView = await bob.evaluate(
          (id) => JSON.stringify((window as unknown as W).__syncroom.provider.awareness.getStates().get(id)?.cursor ?? null),
          adaState.id,
        );
        out.push({
          throttleMs,
          scenario,
          rep,
          adaPresenceMsgs: a.aw,
          adaPresenceBytes: a.awBytes,
          adaSyncMsgs: a.sync,
          bobPresenceMsgs: b.aw,
          finalCursorDelivered: adaState.cursor !== 'null' && adaState.cursor === bobView,
          durationMs,
          inputEvents,
        });
      }
      await ada.context().close();
      await bob.context().close();
    }
  }
  void metricsUrl;
  return out;
}

async function main() {
  const server = await startSyncRoom();
  const base = `http://127.0.0.1:${server.port}`;
  const browser = await chromium.launch();
  const run = await Run.create(3, 'browser', 'Week 3: live cursors in real browsers (latency + traffic)');

  const lat = await latencySuite(browser, base);
  const traffic = await trafficSuite(browser, base, `${base}/api/metrics`);
  const metrics = await getJson<Record<string, number>>(`${base}/api/metrics`);
  await browser.close();
  await server.stop();

  const sc = summarizeLatency(lat.cursor, SEED);
  const st = summarizeLatency(lat.typing, SEED);
  run.set('cursorLatencyMs', { cursorMove: sc, typedChar: st, raw: lat });
  run.set('traffic', traffic);
  run.set('serverMetricsAtEnd', metrics);

  run.heading('D. Cursor move → redrawn in the other browser');
  run.text(
    `Headless Chromium, two isolated contexts, production server on loopback. n = ${N} isolated arrow-key moves (60 ms apart, so each is the first in its throttle window) interleaved with ${N} typed characters, after ${WARMUP} warm-up each. ` +
      'Timed from keydown in the mover’s page to the moment the caret is redrawn in the other page (DOM mutation). **Baseline:** a typed character, same pages, same run.',
  );
  await run.table(
    'cursor_latency',
    ['Measurement', 'n', 'p50 ms', 'p50 95% CI', 'p95 ms', 'p95 95% CI', 'p99 ms'],
    [
      ['Typed character → other browser (baseline)', st.n, fmt(st.p50, 2), fmtCI(st.p50CI, 2), fmt(st.p95, 2), fmtCI(st.p95CI, 2), fmt(st.p99, 2)],
      ['Cursor move → other browser', sc.n, fmt(sc.p50, 2), fmtCI(sc.p50CI, 2), fmt(sc.p95, 2), fmtCI(sc.p95CI, 2), fmt(sc.p99, 2)],
    ],
  );
  const sorted = (xs: number[]) => [...xs].sort((a, b) => a - b);
  await run.chart(
    'cursor_latency_cdf',
    lineChart({
      title: 'Cursor move vs typed character → other browser',
      subtitle: 'Share of events visible within x ms (x axis clipped at p99)',
      xLabel: 'ms after keydown',
      yLabel: 'share of events',
      yIsFraction: true,
      xMax: Math.max(quantile(sorted(lat.cursor), 0.99), quantile(sorted(lat.typing), 0.99)),
      series: [
        { name: 'Cursor move', slot: 1, points: ecdf(lat.cursor) },
        { name: 'Typed character (baseline)', slot: 2, points: ecdf(lat.typing) },
      ],
    }),
    'Latency CDF in real browsers. Dots mark p50, p95, p99.',
  );

  run.heading('E. Presence traffic by scenario: 50 ms throttle vs none');
  run.text(
    `Messages browser A sends, counted inside the page (WebSocket.send, split by message type). ${REPS} repetitions per scenario per variant, each in a fresh room. ` +
      '**Baseline:** no throttle (`?cursorThrottleMs=0`). "Final cursor delivered" = after the scenario, browser B’s copy of A’s cursor equals A’s own (the throttle must never lose the last move). ' +
      '"B presence msgs" = presence messages the *idle* browser B sent meanwhile (0 = the echo fix works in real browsers). ' +
      '"actual ms between inputs" = measured spacing of the scripted inputs (the automation adds overhead per step); the 50 ms throttle only merges updates that come closer together than 50 ms.',
  );
  const scenarios = [...new Set(traffic.map((t) => t.scenario))];
  const rows: (string | number)[][] = [];
  const chartVals: Record<number, { v: number; lo: number; hi: number }[]> = { 50: [], 0: [] };
  for (const s of scenarios) {
    for (const th of [50, 0]) {
      const rs = traffic.filter((t) => t.scenario === s && t.throttleMs === th);
      const m = meanCI(rs.map((r) => r.adaPresenceMsgs));
      chartVals[th]!.push({ v: m.mean, lo: m.lo, hi: m.hi });
      rows.push([
        s,
        th === 0 ? 'none (baseline)' : `${th} ms`,
        rs.length,
        fmt(m.mean, 1),
        fmtCI(m, 1),
        fmt(meanCI(rs.map((r) => r.adaPresenceBytes)).mean, 0),
        fmt(meanCI(rs.map((r) => r.adaSyncMsgs)).mean, 1),
        `${rs.filter((r) => r.finalCursorDelivered).length}/${rs.length}`,
        fmt(meanCI(rs.map((r) => r.bobPresenceMsgs)).mean, 1),
        fmt(meanCI(rs.map((r) => r.durationMs / r.inputEvents)).mean, 1),
      ]);
    }
  }
  await run.table(
    'presence_traffic',
    ['Scenario', 'Cursor throttle', 'reps', 'A presence msgs (mean)', '95% CI', 'A presence bytes', 'A document msgs', 'final cursor delivered', 'B presence msgs', 'actual ms between inputs'],
    rows,
  );
  await run.chart(
    'presence_traffic',
    dotWhiskerChart({
      title: 'Presence messages sent per scenario',
      subtitle: `Mean of ${REPS} repetitions, whisker = 95% CI (t)`,
      xLabel: 'Scenario',
      yLabel: 'presence messages sent',
      categories: scenarios.map((s) => s.split(' (')[0]!),
      series: [
        { name: '50 ms throttle (SyncRoom)', slot: 1, values: chartVals[50]! },
        { name: 'No throttle (baseline)', slot: 2, values: chartVals[0]! },
      ],
    }),
    'Presence messages per scenario, throttled vs unthrottled.',
  );

  const typingTh = traffic.filter((t) => t.scenario.startsWith('typing') && t.throttleMs === 50);
  const dragTh = meanCI(traffic.filter((t) => t.scenario.startsWith('drag') && t.throttleMs === 50).map((r) => r.adaPresenceMsgs));
  const dragNo = meanCI(traffic.filter((t) => t.scenario.startsWith('drag') && t.throttleMs === 0).map((r) => r.adaPresenceMsgs));
  const delivered = traffic.filter((t) => t.finalCursorDelivered).length;
  run.headline(
    `Cursor move → other browser p50 ${fmt(sc.p50, 2)} ms (95% CI ${fmtCI(sc.p50CI, 2)}), p95 ${fmt(sc.p95, 2)} ms; typed-character baseline p50 ${fmt(st.p50, 2)} ms`,
  );
  run.headline(
    `Typing 100 characters sends ${fmt(meanCI(typingTh.map((r) => r.adaPresenceMsgs)).mean, 1)} presence messages (vs ${fmt(meanCI(typingTh.map((r) => r.adaSyncMsgs)).mean, 0)} document messages)`,
  );
  run.headline(`Drag-select: ${fmt(dragTh.mean, 1)} presence messages with the 50 ms throttle vs ${fmt(dragNo.mean, 1)} without; final cursor delivered in ${delivered}/${traffic.length} scenario runs`);
  await run.finish();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
