import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import WebSocket from 'ws';
import { TEXT_KEY } from '../src/server.js';

export interface TestClient {
  doc: Y.Doc;
  text: Y.Text;
  provider: WebsocketProvider;
  destroy: () => void;
}

/**
 * A headless collaborator: the same y-websocket provider the browser uses, with the `ws`
 * package standing in for the browser's WebSocket.
 *
 * `disableBc: true` matters. Node has a global BroadcastChannel, and y-websocket uses it to
 * sync providers in the same process directly, skipping the server. Left on, tests would
 * "pass" even if the server relayed nothing.
 */
export function connectClient(wsUrl: string, roomId: string, opts: { connect?: boolean } = {}): TestClient {
  const doc = new Y.Doc();
  const provider = new WebsocketProvider(wsUrl, roomId, doc, {
    WebSocketPolyfill: WebSocket as unknown as typeof globalThis.WebSocket,
    disableBc: true,
    connect: opts.connect ?? true,
  });
  return {
    doc,
    text: doc.getText(TEXT_KEY),
    provider,
    destroy: () => {
      provider.destroy();
      doc.destroy();
    },
  };
}

export async function waitFor(pred: () => boolean, timeoutMs = 5000, label = 'condition'): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

export function waitSynced(c: TestClient, timeoutMs = 5000): Promise<void> {
  return waitFor(() => c.provider.synced, timeoutMs, 'provider synced');
}
