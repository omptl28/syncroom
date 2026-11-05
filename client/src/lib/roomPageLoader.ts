import { useEffect, useState } from 'react';

/**
 * Loads the room page's code (CodeMirror + Yjs, most of the app's JavaScript) on demand.
 *
 * Why not React.lazy + <Suspense>? React 19 deliberately waits ~300 ms before revealing
 * content that was suspended (it batches reveals to avoid flicker). Measured here, that
 * throttle was ~85% of the time to open a room on a fast connection. A plain dynamic
 * import + state renders the room the moment its code arrives.
 */
type RoomPageModule = typeof import('../components/RoomPage');

let cached: RoomPageModule | null = null;
let inflight: Promise<RoomPageModule> | null = null;

export function loadRoomPage(): Promise<RoomPageModule> {
  if (cached) return Promise.resolve(cached);
  inflight ??= import('../components/RoomPage').then((m) => (cached = m));
  return inflight;
}

/** Returns the module once loaded (synchronously if it already is), else null. */
export function useRoomPageModule(): RoomPageModule | null {
  const [mod, setMod] = useState<RoomPageModule | null>(cached);
  useEffect(() => {
    if (mod) return;
    let alive = true;
    void loadRoomPage().then((m) => alive && setMod(m));
    return () => {
      alive = false;
    };
  }, [mod]);
  return mod;
}

/** Warm the cache while the person is still on the landing page, so "Create a room" opens instantly. */
export function prefetchRoomPage(): void {
  const go = () => void loadRoomPage().catch(() => {});
  if ('requestIdleCallback' in window) window.requestIdleCallback(go, { timeout: 2000 });
  else setTimeout(go, 500);
}
