import { describe, expect, it } from 'vitest';
import { normalizeRoomInput, parseRoute, roomPath } from './routes';
import { apiBase, buildWsUrl } from './urls';
import { CURSOR_COLORS, loadIdentity, randomIdentity } from './identity';

describe('routes', () => {
  it('parses the three routes', () => {
    expect(parseRoute('/')).toEqual({ name: 'home' });
    expect(parseRoute('/r/abc123')).toEqual({ name: 'room', roomId: 'abc123' });
    expect(parseRoute('/r/abc123/')).toEqual({ name: 'room', roomId: 'abc123' });
    expect(parseRoute('/r/a')).toEqual({ name: 'notfound' }); // too short
    expect(parseRoute('/r/a%20b')).toEqual({ name: 'notfound' }); // space not allowed
    expect(parseRoute('/r/%E0%A4%A')).toEqual({ name: 'notfound' }); // broken escape
    expect(parseRoute('/elsewhere')).toEqual({ name: 'notfound' });
  });

  it('round-trips room paths', () => {
    expect(parseRoute(roomPath('interview-7'))).toEqual({ name: 'room', roomId: 'interview-7' });
  });

  it('normalizes pasted links and ids', () => {
    expect(normalizeRoomInput('  abc123 ')).toBe('abc123');
    expect(normalizeRoomInput('/r/abc123')).toBe('abc123');
    expect(normalizeRoomInput('https://syncroom.example/r/abc123')).toBe('abc123');
    expect(normalizeRoomInput('https://syncroom.example/other')).toBeNull();
    expect(normalizeRoomInput('')).toBeNull();
    expect(normalizeRoomInput('no spaces please')).toBeNull();
  });
});

describe('urls', () => {
  it('uses wss on https pages and ws on http pages', () => {
    expect(buildWsUrl({ protocol: 'https:', host: 'syncroom.app' })).toBe('wss://syncroom.app/ws');
    expect(buildWsUrl({ protocol: 'http:', host: 'localhost:5173' })).toBe('ws://localhost:5173/ws');
  });
  it('honours an explicit override', () => {
    expect(buildWsUrl({ protocol: 'https:', host: 'a' }, 'wss://api.example/ws/')).toBe('wss://api.example/ws');
    expect(apiBase('https://api.example/')).toBe('https://api.example');
    expect(apiBase(undefined)).toBe('');
  });
});

describe('identity', () => {
  it('produces a name and a palette color', () => {
    const id = randomIdentity(() => 0.5);
    expect(id.name).toMatch(/^\w+ \w+$/);
    expect(CURSOR_COLORS).toContain(id.color);
    expect(id.colorLight).toBe(`${id.color}33`);
  });

  it('is stable across reloads and survives broken storage', () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    const first = loadIdentity(storage);
    expect(loadIdentity(storage)).toEqual(first);

    store.set('syncroom.identity', '{not json');
    expect(loadIdentity(storage).name).toBeTruthy();

    const throwing = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    expect(loadIdentity(throwing).name).toBeTruthy();
  });
});
