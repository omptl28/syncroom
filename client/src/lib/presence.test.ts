import { describe, expect, it } from 'vitest';
import { initials, lineOf, MAX_NAME_LENGTH, sanitizeName, throttle } from './presence';
import { saveIdentity, loadIdentity } from './identity';

describe('sanitizeName', () => {
  it('trims, collapses whitespace and keeps normal names', () => {
    expect(sanitizeName('  Ada   Lovelace ')).toBe('Ada Lovelace');
    expect(sanitizeName('Zoë 🚀')).toBe('Zoë 🚀');
  });
  it('strips control, zero-width and bidi-override characters', () => {
    expect(sanitizeName('Ad\u0000a​‮B')).toBe('AdaB');
    expect(sanitizeName('​​')).toBeNull();
    expect(sanitizeName('   ')).toBeNull();
  });
  it(`caps length at ${MAX_NAME_LENGTH} characters without splitting emoji`, () => {
    const long = '🚀'.repeat(40);
    const out = sanitizeName(long)!;
    expect(Array.from(out)).toHaveLength(MAX_NAME_LENGTH);
    expect(out).toBe('🚀'.repeat(MAX_NAME_LENGTH));
  });
  it('leaves HTML-looking text alone (rendering uses textContent, so it is inert)', () => {
    expect(sanitizeName('<img src=x onerror=alert(1)>')).toBe('<img src=x onerror=alert(1)>');
  });
});

describe('lineOf / initials', () => {
  it('maps character index to 1-based line', () => {
    const t = 'a\nbc\n\nd';
    expect(lineOf(t, 0)).toBe(1);
    expect(lineOf(t, 2)).toBe(2);
    expect(lineOf(t, 5)).toBe(3);
    expect(lineOf(t, 6)).toBe(4);
    expect(lineOf(t, 999)).toBe(4);
    expect(lineOf(t, -3)).toBe(1);
  });
  it('builds initials', () => {
    expect(initials('Swift Otter')).toBe('SO');
    expect(initials('ada')).toBe('A');
    expect(initials('Élan Vital Extra')).toBe('ÉV');
  });
});

/** Deterministic fake clock for the throttle. */
function fakeClock() {
  let t = 0;
  const timers: { at: number; fn: () => void; id: number }[] = [];
  let next = 1;
  return {
    now: () => t,
    set: (fn: () => void, ms: number) => {
      const id = next++;
      timers.push({ at: t + ms, fn, id });
      return id;
    },
    clear: (id: unknown) => {
      const i = timers.findIndex((x) => x.id === id);
      if (i >= 0) timers.splice(i, 1);
    },
    advance(ms: number) {
      const end = t + ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const due = timers[0];
        if (!due || due.at > end) break;
        timers.shift();
        t = due.at;
        due.fn();
      }
      t = end;
    },
  };
}

describe('throttle (leading + trailing)', () => {
  it('sends the first call immediately', () => {
    const clock = fakeClock();
    const sent: number[] = [];
    const f = throttle<number>((v) => sent.push(v), 50, clock);
    f(1);
    expect(sent).toEqual([1]);
  });

  it('collapses a burst to one send per window and always sends the last value', () => {
    const clock = fakeClock();
    const sent: [number, number][] = [];
    const f = throttle<number>((v) => sent.push([v, clock.now()]), 50, clock);
    for (let i = 1; i <= 20; i++) {
      f(i);
      clock.advance(5); // 20 calls over 100 ms
    }
    clock.advance(100);
    expect(sent[0]).toEqual([1, 0]); // leading edge, no delay
    expect(sent.at(-1)![0]).toBe(20); // trailing edge: final value delivered
    expect(sent.length).toBeLessThanOrEqual(4); // vs 20 unthrottled
    for (let i = 1; i < sent.length; i++) expect(sent[i]![1] - sent[i - 1]![1]).toBeGreaterThanOrEqual(50);
  });

  it('a call after a quiet period is immediate again', () => {
    const clock = fakeClock();
    const sent: number[] = [];
    const f = throttle<number>((v) => sent.push(v), 50, clock);
    f(1);
    clock.advance(200);
    f(2);
    expect(sent).toEqual([1, 2]);
  });

  it('flush sends a pending value now; cancel drops it', () => {
    const clock = fakeClock();
    const sent: number[] = [];
    const f = throttle<number>((v) => sent.push(v), 50, clock);
    f(1);
    f(2);
    f.flush();
    expect(sent).toEqual([1, 2]);
    f(3); // within window -> pending
    f.cancel();
    clock.advance(100);
    expect(sent).toEqual([1, 2]);
  });

  it('ms = 0 disables throttling', () => {
    const sent: number[] = [];
    const f = throttle<number>((v) => sent.push(v), 0, fakeClock());
    f(1);
    f(2);
    f(3);
    expect(sent).toEqual([1, 2, 3]);
  });
});

describe('identity persistence', () => {
  it('saveIdentity round-trips through loadIdentity', () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    const first = loadIdentity(storage);
    saveIdentity({ ...first, name: 'Renamed Person' }, storage);
    expect(loadIdentity(storage).name).toBe('Renamed Person');
  });
});
