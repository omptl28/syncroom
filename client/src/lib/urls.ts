/**
 * Where the sync server lives.
 *
 * Default: same origin as the page (`/ws` on the host that served the app). That is how
 * production runs (one Node process serves both) and how dev runs (Vite proxies /ws).
 *
 * Override with VITE_SYNC_URL / VITE_API_URL at build time if the frontend and backend are
 * hosted separately (for example the static app on Vercel and the server on Render;
 * Vercel's serverless functions cannot hold WebSocket connections open).
 */
export function buildWsUrl(loc: Pick<Location, 'protocol' | 'host'>, override?: string): string {
  if (override) return override.replace(/\/$/, '');
  const scheme = loc.protocol === 'https:' ? 'wss' : 'ws';
  return `${scheme}://${loc.host}/ws`;
}

export function apiBase(override?: string): string {
  return (override ?? '').replace(/\/$/, '');
}
