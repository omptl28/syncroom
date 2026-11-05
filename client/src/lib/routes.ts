/**
 * A three-route app does not need a router library. The URL is the source of truth:
 *   /          -> landing page
 *   /r/<id>    -> a room
 *   anything else -> not found
 */
export type Route = { name: 'home' } | { name: 'room'; roomId: string } | { name: 'notfound' };

/** Must match the server's ROOM_ID_PATTERN (server/src/rooms/roomId.ts). */
export const ROOM_ID_PATTERN = /^[A-Za-z0-9_-]{3,64}$/;

export function parseRoute(pathname: string): Route {
  if (pathname === '/' || pathname === '') return { name: 'home' };
  const m = /^\/r\/([^/]+)\/?$/.exec(pathname);
  if (m?.[1]) {
    const id = safeDecode(m[1]);
    if (id && ROOM_ID_PATTERN.test(id)) return { name: 'room', roomId: id };
  }
  return { name: 'notfound' };
}

export function roomPath(roomId: string): string {
  return `/r/${encodeURIComponent(roomId)}`;
}

/**
 * Accepts what a person might paste into "Join": a bare ID, "/r/<id>", or a full link
 * such as "https://syncroom.app/r/<id>". Returns the room ID or null.
 */
export function normalizeRoomInput(input: string): string | null {
  const s = input.trim();
  if (!s) return null;
  if (ROOM_ID_PATTERN.test(s)) return s;
  let pathname = s;
  try {
    pathname = new URL(s).pathname;
  } catch {
    /* not a full URL; treat as a path */
  }
  const route = parseRoute(pathname);
  return route.name === 'room' ? route.roomId : null;
}

function safeDecode(s: string): string | null {
  try {
    return decodeURIComponent(s);
  } catch {
    return null;
  }
}
