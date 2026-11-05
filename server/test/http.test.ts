import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startServer, type RunningServer } from '../src/server.js';
import { isValidRoomId, generateRoomId } from '../src/rooms/roomId.js';

describe('room ids', () => {
  it('generates valid, distinct ids without look-alike characters', () => {
    const ids = new Set(Array.from({ length: 2000 }, () => generateRoomId()));
    expect(ids.size).toBe(2000);
    for (const id of ids) {
      expect(isValidRoomId(id)).toBe(true);
      expect(id).toMatch(/^[2-9a-hjkmnp-z]{10}$/);
    }
  });

  it('rejects unsafe ids', () => {
    for (const bad of ['', 'ab', 'a b', '../etc', 'x'.repeat(65), 'room?x=1', 'é-room']) {
      expect(isValidRoomId(bad)).toBe(false);
    }
    expect(isValidRoomId('interview-1_A')).toBe(true);
  });
});

describe('REST API', () => {
  let srv: RunningServer;
  let staticDir: string;

  beforeAll(async () => {
    staticDir = mkdtempSync(path.join(tmpdir(), 'syncroom-static-'));
    mkdirSync(path.join(staticDir, 'assets'));
    writeFileSync(path.join(staticDir, 'index.html'), '<!doctype html><title>SyncRoom</title><div id="root"></div>');
    writeFileSync(path.join(staticDir, 'assets', 'app-abc123.js'), 'console.log(1)');
    srv = await startServer({ port: 0, host: '127.0.0.1', logLevel: 'silent', staticDir });
  });
  afterAll(async () => srv.close());

  it('GET /api/health reports ok', async () => {
    const res = await fetch(`${srv.httpUrl}/api/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.status).toBe('ok');
    expect(body.rooms).toBe(0);
  });

  it('POST /api/rooms returns a fresh id and url', async () => {
    const res = await fetch(`${srv.httpUrl}/api/rooms`, { method: 'POST' });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { id: string; url: string };
    expect(isValidRoomId(body.id)).toBe(true);
    expect(body.url).toBe(`/r/${body.id}`);
  });

  it('GET /api/rooms/:id validates ids and reports inactive rooms', async () => {
    expect((await fetch(`${srv.httpUrl}/api/rooms/a%20b`)).status).toBe(400);
    const res = await fetch(`${srv.httpUrl}/api/rooms/never-opened`);
    expect(await res.json()).toEqual({ id: 'never-opened', active: false, connections: 0, docChars: 0 });
  });

  it('unknown API routes are JSON 404s, not the SPA page', async () => {
    const res = await fetch(`${srv.httpUrl}/api/nope`);
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toMatch(/json/);
  });

  it('serves the SPA for room URLs and caches hashed assets', async () => {
    const page = await fetch(`${srv.httpUrl}/r/some-room`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('<div id="root">');
    expect(page.headers.get('cache-control')).toBe('no-cache');

    const asset = await fetch(`${srv.httpUrl}/assets/app-abc123.js`);
    expect(asset.status).toBe(200);
    expect(asset.headers.get('cache-control')).toMatch(/immutable/);
  });

  it('sets basic security headers', async () => {
    const res = await fetch(`${srv.httpUrl}/api/health`);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-powered-by')).toBeNull();
  });
});
