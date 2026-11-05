/**
 * Stop y-websocket from echoing other people's presence back to the server.
 *
 * Stock y-websocket (3.x) listens to the awareness 'update' event and sends EVERY update to the
 * server, including the ones it just received from the server about other people. In a room of
 * N people, each cursor move or heartbeat therefore comes back to the server N-1 times as
 * duplicates the server must decode and discard: O(N²) upstream presence traffic. (Measured in
 * the week-3 benchmark: ~30 messages per idle person per minute in a 10-person room, vs ~3-4.)
 *
 * The fix: replace the provider's handler with one that only sends updates about OUR OWN
 * client id. That covers everything the server needs from us:
 *   - our cursor/name changes and the 15 s heartbeat ("local" origin),
 *   - our removal when the page closes ("app closed").
 * Joining is unaffected: the provider sends our state itself whenever the socket (re)opens.
 *
 * Kept free of browser/React imports so the Node benchmarks use the exact same code.
 */
import * as encoding from 'lib0/encoding';
import * as awarenessProtocol from 'y-protocols/awareness';

const MESSAGE_AWARENESS = 1;

interface ProviderLike {
  awareness: awarenessProtocol.Awareness;
  on(event: 'status', fn: (e: { status: string }) => void): void;
  off(event: 'status', fn: (e: { status: string }) => void): void;
  ws: { readyState: number; send(data: Uint8Array): void } | null;
  wsconnected: boolean;
  /** y-websocket's internal handler (an implementation detail; checked at runtime). */
  _awarenessUpdateHandler?: (...args: unknown[]) => void;
}

type AwarenessChange = { added: number[]; updated: number[]; removed: number[] };

/** Returns an undo function. Safe to call if the provider's internals ever change (it then does nothing). */
export function sendOnlyOwnAwareness(provider: ProviderLike): () => void {
  const { awareness } = provider;
  const original = provider._awarenessUpdateHandler;
  if (typeof original !== 'function') return () => {}; // y-websocket changed: keep stock behavior

  const me = awareness.clientID;
  const handler = ({ added, updated, removed }: AwarenessChange) => {
    if (!added.includes(me) && !updated.includes(me) && !removed.includes(me)) return; // someone else's: don't echo
    const ws = provider.ws;
    if (!provider.wsconnected || !ws || ws.readyState !== 1) return; // reconnect re-sends our state anyway
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MESSAGE_AWARENESS);
    encoding.writeVarUint8Array(enc, awarenessProtocol.encodeAwarenessUpdate(awareness, [me]));
    ws.send(encoding.toUint8Array(enc));
  };

  awareness.off('update', original);
  awareness.on('update', handler);
  return () => {
    awareness.off('update', handler);
    awareness.on('update', original);
  };
}

/**
 * Make presence come back IMMEDIATELY after a reconnect (found in week 6).
 *
 * Awareness ignores any state whose version (clock) it has already seen. When the socket drops,
 * y-websocket deletes everyone else's presence but keeps their clocks; on reconnect the server
 * re-sends the same clocks, so they're ignored, and the people list stays empty until each peer's
 * next heartbeat (up to 15 s). The same happens in reverse for MY state on the other clients.
 *
 *   on disconnect: forget the clocks of peers whose state was just removed
 *   on connect:    bump my own clock (re-set my state), so every peer accepts it as new
 */
export function refreshPresenceOnReconnect(provider: ProviderLike): () => void {
  const { awareness } = provider;
  const me = awareness.clientID;
  const onStatus = ({ status }: { status: string }) => {
    if (status === 'disconnected') {
      for (const id of [...awareness.meta.keys()]) if (id !== me && !awareness.states.has(id)) awareness.meta.delete(id);
    } else if (status === 'connected') {
      const local = awareness.getLocalState();
      if (local !== null) awareness.setLocalState({ ...local });
    }
  };
  provider.on('status', onStatus);
  return () => provider.off('status', onStatus);
}
