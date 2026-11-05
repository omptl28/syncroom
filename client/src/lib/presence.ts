/**
 * Presence helpers: pure functions (unit-tested without a browser).
 *
 * Presence = who is in the room, what they're called, where their cursor is. It travels on
 * Yjs's *awareness* channel, never in the document (see docs/GUIDE.md §4.4).
 *
 * Awareness state published by each client:
 *   {
 *     user:   { name, color, colorLight },             // identity (identity.ts)
 *     cursor: { anchor: RelPos, head: RelPos } | null, // selection, as Yjs relative positions
 *     away:   boolean                                  // tab hidden
 *   }
 */

export const MAX_NAME_LENGTH = 32;

/**
 * Cleans a display name typed by a person: strips control/invisible characters (which could
 * be used to spoof or break layouts), collapses whitespace, trims, and caps the length.
 * Returns null if nothing usable is left. (Rendering always uses textContent / React text,
 * so this is about tidiness and spoofing, not script injection.)
 */
export function sanitizeName(raw: string): string | null {
  const cleaned = raw
    // C0/C1 controls, zero-width & bidi-override characters
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁤﻿]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return null;
  return Array.from(cleaned).slice(0, MAX_NAME_LENGTH).join('').trim(); // Array.from: don't split emoji
}

/** 1-based line number of a character index in a text. */
export function lineOf(text: string, index: number): number {
  let line = 1;
  const end = Math.min(Math.max(index, 0), text.length);
  for (let i = 0; i < end; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

export function initials(name: string): string {
  return name
    .split(/\s+/)
    .map((w) => Array.from(w)[0] ?? '')
    .join('')
    .slice(0, 2)
    .toUpperCase();
}

export interface Throttled<T> {
  (value: T): void;
  /** Send any pending value now. */
  flush(): void;
  cancel(): void;
}

/**
 * Leading + trailing throttle.
 *
 *   - The first call in a quiet period is sent IMMEDIATELY (a single cursor move adds no delay).
 *   - During a burst (holding an arrow key, drag-selecting), at most one call per `ms`.
 *   - The LAST value of a burst is always sent (the final cursor position is never lost).
 *
 * Clock and timers are injectable so tests can drive time deterministically.
 */
export function throttle<T>(
  send: (value: T) => void,
  ms: number,
  clock: { now: () => number; set: (fn: () => void, ms: number) => unknown; clear: (t: unknown) => void } = {
    now: () => performance.now(),
    set: (fn, d) => setTimeout(fn, d),
    clear: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
  },
): Throttled<T> {
  let last = -Infinity;
  let pending: { value: T } | null = null;
  let timer: unknown = null;

  const fire = () => {
    timer = null;
    if (!pending) return;
    const { value } = pending;
    pending = null;
    last = clock.now();
    send(value);
  };

  const call = ((value: T) => {
    if (ms <= 0) return send(value);
    const now = clock.now();
    if (now - last >= ms && timer === null) {
      last = now;
      send(value);
      return;
    }
    pending = { value };
    if (timer === null) timer = clock.set(fire, Math.max(0, ms - (now - last)));
  }) as Throttled<T>;

  call.flush = () => {
    if (timer !== null) clock.clear(timer);
    fire();
  };
  call.cancel = () => {
    if (timer !== null) clock.clear(timer);
    timer = null;
    pending = null;
  };
  return call;
}
