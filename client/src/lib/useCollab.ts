import { useCallback, useEffect, useRef, useState } from 'react';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { SYNC_URL } from './config';
import { loadIdentity, saveIdentity, type Identity } from './identity';
import { sanitizeName } from './presence';
import { refreshPresenceOnReconnect, sendOnlyOwnAwareness } from './awarenessEcho';

/** Name of the shared text inside the Y.Doc. Must match the server's TEXT_KEY. */
export const TEXT_KEY = 'code';

export type ConnectionStatus = 'connecting' | 'connected' | 'disconnected';

export interface CollabSession {
  doc: Y.Doc;
  text: Y.Text;
  provider: WebsocketProvider;
}

export interface CollabState {
  session: CollabSession | null;
  status: ConnectionStatus;
  /** True once the first full sync with the server has finished. */
  hasSynced: boolean;
  /** My current identity (name + color). */
  me: Identity;
  /** Change my display name everywhere, without reconnecting. Returns false if the name is unusable. */
  rename: (name: string) => boolean;
}

declare global {
  interface Window {
    /** Read-only handle used by end-to-end tests and benchmarks to inspect live state. */
    __syncroom?: { doc: Y.Doc; text: Y.Text; provider: WebsocketProvider };
  }
}

/**
 * Opens one Yjs document + WebSocket connection for the room and tracks its status.
 *
 * Lifecycle: created when the room page mounts, destroyed when it unmounts or the room
 * changes. React StrictMode mounts twice in dev, which simply opens and closes one extra
 * connection; the cleanup below makes that harmless.
 *
 * Identity lives here (not as an effect dependency) so a rename updates awareness in place
 * instead of tearing down and reopening the connection.
 */
export function useCollab(roomId: string): CollabState {
  const [me, setMe] = useState<Identity>(() => loadIdentity());
  const meRef = useRef(me);
  const [state, setState] = useState<Omit<CollabState, 'me' | 'rename'>>({
    session: null,
    status: 'connecting',
    hasSynced: false,
  });

  useEffect(() => {
    const doc = new Y.Doc();
    const text = doc.getText(TEXT_KEY);
    const provider = new WebsocketProvider(SYNC_URL, roomId, doc, {
      // BroadcastChannel would let two tabs of the same browser sync directly, without the
      // server. Disabled so every edit takes the same path (through the server) that a
      // remote collaborator's does, which keeps behavior and measurements honest.
      disableBc: true,
      // Reconnect quickly: y-websocket backs off exponentially up to this cap (ms).
      maxBackoffTime: 2500,
    });
    const { awareness } = provider;
    // Don't re-send other people's presence to the server (stock y-websocket does; see awarenessEcho.ts).
    const restoreEcho = sendOnlyOwnAwareness(provider as unknown as Parameters<typeof sendOnlyOwnAwareness>[0]);
    // ...and make presence reappear right after a reconnect (see awarenessEcho.ts).
    const stopRefresh = refreshPresenceOnReconnect(provider as unknown as Parameters<typeof refreshPresenceOnReconnect>[0]);
    awareness.setLocalStateField('user', meRef.current);
    awareness.setLocalStateField('away', document.visibilityState === 'hidden');

    const session: CollabSession = { doc, text, provider };
    window.__syncroom = session;

    const onStatus = ({ status }: { status: ConnectionStatus }) => setState((s) => ({ ...s, status }));
    const onSync = (isSynced: boolean) => setState((s) => ({ ...s, hasSynced: s.hasSynced || isSynced }));
    // "Away" = this tab is hidden (switched tab, minimized). Others see a dimmed cursor.
    const onVisibility = () => awareness.setLocalStateField('away', document.visibilityState === 'hidden');

    provider.on('status', onStatus);
    provider.on('sync', onSync);
    document.addEventListener('visibilitychange', onVisibility);
    setState({ session, status: 'connecting', hasSynced: false });

    return () => {
      provider.off('status', onStatus);
      provider.off('sync', onSync);
      document.removeEventListener('visibilitychange', onVisibility);
      restoreEcho();
      stopRefresh();
      provider.destroy(); // also tells the room our presence is gone
      doc.destroy();
      if (window.__syncroom === session) delete window.__syncroom;
    };
  }, [roomId]);

  const { session } = state;
  const rename = useCallback(
    (raw: string): boolean => {
      const name = sanitizeName(raw);
      if (!name) return false;
      const next = { ...meRef.current, name };
      meRef.current = next;
      setMe(next);
      saveIdentity(next);
      session?.provider.awareness.setLocalStateField('user', next);
      return true;
    },
    [session],
  );

  return { ...state, me, rename };
}
