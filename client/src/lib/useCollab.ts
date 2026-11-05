import { useEffect, useState } from 'react';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { SYNC_URL } from './config';
import type { Identity } from './identity';

/** Name of the shared text inside the Y.Doc. Must match the server's TEXT_KEY. */
export const TEXT_KEY = 'code';

export type ConnectionStatus = 'connecting' | 'connected' | 'disconnected';

export interface Peer {
  clientId: number;
  name: string;
  color: string;
  isMe: boolean;
}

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
  peers: Peer[];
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
 */
export function useCollab(roomId: string, identity: Identity): CollabState {
  const [state, setState] = useState<CollabState>({ session: null, status: 'connecting', hasSynced: false, peers: [] });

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
    awareness.setLocalStateField('user', identity);

    const session: CollabSession = { doc, text, provider };
    window.__syncroom = session;

    const readPeers = (): Peer[] => {
      const peers: Peer[] = [];
      awareness.getStates().forEach((s, clientId) => {
        const user = (s as { user?: Partial<Identity> }).user;
        if (user?.name) {
          peers.push({ clientId, name: user.name, color: user.color ?? '#888', isMe: clientId === doc.clientID });
        }
      });
      return peers.sort((a, b) => Number(b.isMe) - Number(a.isMe) || a.clientId - b.clientId);
    };

    const onStatus = ({ status }: { status: ConnectionStatus }) => setState((s) => ({ ...s, status }));
    const onSync = (isSynced: boolean) => setState((s) => ({ ...s, hasSynced: s.hasSynced || isSynced }));
    const onAwareness = () => setState((s) => ({ ...s, peers: readPeers() }));

    provider.on('status', onStatus);
    provider.on('sync', onSync);
    awareness.on('change', onAwareness);
    setState({ session, status: 'connecting', hasSynced: false, peers: readPeers() });

    return () => {
      provider.off('status', onStatus);
      provider.off('sync', onSync);
      awareness.off('change', onAwareness);
      provider.destroy(); // also tells the room our presence is gone
      doc.destroy();
      if (window.__syncroom === session) delete window.__syncroom;
    };
  }, [roomId, identity]);

  return state;
}
