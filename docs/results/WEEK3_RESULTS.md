# Week 3 results: presence (live cursors, selections, who's here)

**Status:** ✅ done · **Dates:** 2026-11-05 · **Plan row:** "Presence: live
cursors, selections, and who's in the room. Done when: each person sees the others' cursors
move in real time."

---

## 1. Goal

Everyone sees, in real time, where each other person's cursor is and what they have selected,
with their name and color; can see who is in the room (and where they are working); and can
rename themselves. All of it travels on the throwaway presence channel, never in the document.

## 2. Deliverables

| Deliverable | Where | Status |
| --- | --- | --- |
| Live remote cursors + selections with name labels (shown ~2 s after each move), dimmed when "away", label below the caret on line 1, label refreshes on rename | `client/src/components/editor/remotePresence.ts` | ✅ |
| Own-cursor broadcasting with a leading + trailing 50 ms throttle | `remotePresence.ts`, `client/src/lib/presence.ts` | ✅ |
| Rename yourself (sanitized, per tab, no reconnect) | `client/src/lib/useCollab.ts`, `PeoplePanel.tsx` | ✅ |
| "Who's here" panel: color, name, cursor line, away; click a name to jump to their cursor | `client/src/components/PeoplePanel.tsx`, `client/src/lib/usePresence.ts` | ✅ |
| Away status (tab hidden) | `useCollab.ts` | ✅ |
| **Presence echo fix** (client only sends its own presence) | `client/src/lib/awarenessEcho.ts` | ✅ (found by measurement, §6) |
| Server: presence size cap (16 KB), presence traffic counters in `/api/metrics` | `server/src/rooms/Room.ts`, `server/src/metrics.ts` | ✅ |
| Tests + benchmarks | `server/test/presence.test.ts`, `client/src/lib/presence.test.ts`, `e2e/tests/week3.spec.ts`, `bench/src/week3.ts`, `e2e/bench/week3.browser.ts` | ✅ |

## 3. Tasks done

1. Read y-codemirror.next's remote-selection plugin; found (a) labels only on hover and (b) a stale-label bug: its widget equality compared colors only, so a renamed person kept their old label.
2. Replaced it with our own CodeMirror extension (sync and undo still come from `yCollab`, called without awareness).
3. Cursors are Yjs *relative positions* (anchored to a character's ID), so they stay on the right code while others edit; verified in integration and browser tests.
4. Added rename, away status, the people panel with cursor line numbers and jump-to.
5. Server hardening: oversized presence updates dropped (connection kept), presence counters.
6. Measured presence latency and traffic; found and fixed the y-websocket echo (§6), and a click-through bug in our own carets (§6).

## 4. Results (95% confidence intervals, each with a baseline)

Machine: Apple M4, 10 cores, 16 GB, Node 24.22.2, headless Chromium 156. Runs:
`w3-presence-20261105-024048-36d9` (headless) and `w3-browser-20261105-025304-567b` (browsers).

### 4.1 Cursor move → redrawn in another browser (real browsers, n = 150)

| Measurement | p50 ms | p50 95% CI | p95 ms | p95 95% CI |
| --- | --- | --- | --- | --- |
| **Baseline:** typed character → other browser (same pages, interleaved) | 2.70 | [2.60, 2.90] | 4.21 | [3.76, 4.70] |
| **Cursor move → other browser** | **1.80** | [1.70, 1.80] | **2.56** | [2.36, 2.80] |

A cursor move shows up faster than a keystroke: presence carries no CRDT work and redraws one
widget rather than a line of text. (Here the typed-character baseline runs right after a cursor
move on a busier line, so it is slower than week 2's 1.2 ms.)

### 4.2 Cursor update vs document edit, by room size (headless, interleaved)

| Network | People | cursor p50 ms [95% CI] | cursor p95 ms [95% CI] | **baseline** edit p50 ms [95% CI] | edit p95 ms | server bytes out / cursor update |
| --- | --- | --- | --- | --- | --- | --- |
| loopback | 2 | 0.80 [0.76, 0.84] | 1.11 [1.06, 1.16] | 0.98 [0.93, 1.02] | 1.30 | 241 |
| loopback | 10 | 0.85 [0.83, 0.86] | 1.30 [1.28, 1.33] | 0.98 [0.96, 0.99] | 1.56 | 2,168 |
| loopback | 50 | 1.21 [1.19, 1.22] | 2.22 [2.19, 2.25] | 1.68 [1.66, 1.71] | 3.21 | 11,804 |
| 25±5 ms network | 2 | 51.9 [51.3, 52.7] | 58.9 | 51.1 [50.5, 51.7] | 58.2 | 241 |
| 25±5 ms network | 10 | 51.0 [50.7, 51.3] | 57.6 | 50.0 [49.7, 50.3] | 57.0 | 2,162 |

A cursor update is 241 bytes. The server sends it to each of the other N−1 people, which is
inherent to presence.

### 4.3 Presence echo: stock y-websocket vs SyncRoom's fix

| People in room | **Baseline:** stock y-websocket, msgs the server receives per cursor move | SyncRoom | reduction |
| --- | --- | --- | --- |
| 2 | 2.00 | 1.00 | 2× |
| 10 | 10.00 | 1.00 | 10× |
| 50 | 50.00 | 1.00 | **50×** |

Idle room, 10 people, 65 s × 3 repeats per variant:

| Variant | presence msgs / person / min [95% CI] | presence bytes up / person / min [95% CI] |
| --- | --- | --- |
| **SyncRoom** | **3.69** [3.69, 3.69] | 184 [184, 185] |
| **Baseline:** stock y-websocket | 36.92 [36.92, 36.92] | 1,839 [1,823, 1,855] |

(The heartbeat fires about every 15–18 s; the counts barely vary between repeats, hence the tight CIs.)

### 4.4 Presence traffic by real-browser scenario (5 reps each)

| Scenario | 50 ms throttle (SyncRoom): presence msgs [95% CI] | **Baseline** no throttle | document msgs | final cursor delivered | idle browser's presence msgs | actual ms between inputs |
| --- | --- | --- | --- | --- | --- | --- |
| Typing 100 characters | **0.0** [0, 0] | 0.0 | 100 | 10/10 | 0 | 35.6 |
| Holding an arrow key (60 presses) | **45.4** [44.7, 46.1] | 61.0 | 0 | 10/10 | 0 | 40.0 |
| Drag-selecting 7 lines (60 mouse moves) | 24.0 [24, 24] | 24.0 | 0 | 10/10 | 0 | 33.8 |

- **Typing sends no presence at all**: the cursor's relative position is anchored to the character
  after it, which doesn't change as you type.
- The throttle cut arrow-key presence messages by **26%** at ~40 ms key spacing. It only merges
  updates closer than 50 ms; the scripted drag produced 24 distinct positions about 85 ms
  apart, so there was nothing to merge (honest null result). Real key-repeat (≈30 ms) and fast
  drags (≈16 ms mousemove) are faster than the harness, so the real-world saving is larger.
- **The final cursor position arrived in all 30 runs** (throttle never loses the last move), and
  the idle browser sent **0** presence messages: the echo fix holds in real browsers.

## 5. Checks

| Check | Result |
| --- | --- |
| Week-3 acceptance: "each person sees the others' cursors move in real time" | ✅ E2E: caret at the right line and column, follows Home/End/click |
| Selection highlight in the other browser matches the selected text | ✅ E2E |
| Rename updates label + people list for others without reconnecting | ✅ E2E + integration |
| Names sanitized (control/zero-width/bidi chars, whitespace, 32-char cap), empty names rejected | ✅ unit + E2E |
| Cursor stays on the same code when someone inserts lines above it | ✅ integration + E2E |
| People panel shows each cursor's line; jump scrolls their caret into view | ✅ E2E |
| Away (tab hidden) shown to others | ✅ E2E |
| Leaving removes the cursor and the row | ✅ E2E |
| You can click and drag-select right where someone else's cursor is | ✅ E2E (regression for §6 #3; verified failing before the fix) |
| Oversized presence update dropped, connection kept; dead socket's presence removed via heartbeat | ✅ integration |
| Echo fix: exactly 1 server-received message per update (stock: N) | ✅ integration |
| Throttle: leading edge immediate, ≤ 1 per window, trailing value always sent | ✅ unit (fake clock) |
| `npm run verify` | ✅ typecheck clean · 42 server (incl. 14 week-4 sandbox tests) · 19 client · 8 bench · 23 E2E (8 + 6 + 9) |

## 6. Problems found and fixed

| # | Problem | How it was found | Fix |
| --- | --- | --- | --- |
| 1 | **Presence echo: O(N²) upstream traffic.** Stock y-websocket re-sends every presence update it receives back to the server, so each cursor move arrives N times; an idle person cost 36.9 msgs/min in a 10-person room | Idle-traffic benchmark showed 30–37 msgs/min where the protocol implies ~4 | `sendOnlyOwnAwareness()` swaps the provider's handler for one that only sends our own client's state. 50× fewer server-received messages at 50 people; 10× less idle traffic. Regression test asserts 1 vs N |
| 2 | Stale name label after a rename (library widget compared colors only) | Source review of y-codemirror.next | Own caret widget; equality includes name, away, version |
| 3 | **Couldn't click or start a selection where someone else's cursor was**: the caret widget swallowed mouse events and the drag selected its invisible characters | Drag scenario in the browser benchmark sent 0 messages; a replay showed the selection was "⁠⁠" (word joiners) | Remote carets are `pointer-events: none` and unselectable. Trade-off: no hover-to-show-name (labels appear on movement and via jump-to). E2E regression test, verified to fail without the fix |
| 4 | Remote name labels only visible on hover | Source review | Label animates in for ~2 s after each move, then fades |
| 5 | Label above line 1 is clipped by the editor's top edge | Visual check | Label drawn below the caret on line 1 |
| 6 | Benchmark scenarios claimed input spacings (16 / 33 ms) the harness couldn't actually deliver | Added measured spacing column | Scenarios renamed; actual spacing (34–40 ms) reported |
| 7 | A racy E2E test measured Bob's caret before his second (throttled, trailing) update arrived | Test failure analysis | Wait for the caret to reach the expected spot before acting |

## 7. Artifacts

| Artifact | Path / ID |
| --- | --- |
| Headless presence benchmark | `reports/runs/w3-presence-20261105-024048-36d9/` (`presence_latency.csv`, `presence_echo.csv`, `idle_presence.csv`, `presence_p50_by_room_size.svg`, `presence_p95_by_room_size.svg`, `results.json`) |
| Browser presence benchmark | `reports/runs/w3-browser-20261105-025304-567b/` (`cursor_latency.csv`, `cursor_latency_cdf.svg`, `presence_traffic.csv`, `presence_traffic.svg`) |
| Code | `client/src/components/editor/remotePresence.ts`, `client/src/lib/{presence,awarenessEcho,usePresence,useCollab}.ts`, `client/src/components/PeoplePanel.tsx`, `server/src/rooms/Room.ts` |
| Tests | `server/test/presence.test.ts`, `client/src/lib/presence.test.ts`, `e2e/tests/week3.spec.ts` |
| Explanation | `docs/GUIDE.md` §13 (week 3 addendum) |

## 8. How to reproduce

```bash
npm run build
npm run bench:week3        # ≈ 10 min (includes 6 × 65 s idle-traffic runs)
npx playwright test e2e/tests/week3.spec.ts   # or: npm run e2e
```
Throttle baseline in a browser: open a room with `?cursorThrottleMs=0`.

## 9. Open items

1. Real-network presence latency against the deployed URL (week 6; needs deployment).
2. Throttle effect at true key-repeat / mousemove rates (≈16–30 ms); the scripted harness can't drive inputs that fast. Could be measured with synthetic CodeMirror dispatches.
3. No hover-to-reveal labels (traded for click-through). A hover could be re-added at the line level later.
4. The echo fix touches a y-websocket internal (`_awarenessUpdateHandler`); it checks at runtime and falls back to stock behavior if the internal disappears. Re-check when upgrading y-websocket.
