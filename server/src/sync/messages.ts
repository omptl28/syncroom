/**
 * Wire format shared with the browser's `y-websocket` WebsocketProvider.
 *
 * Every binary WebSocket frame starts with a varint "message type", then a payload:
 *
 *   [0 = SYNC]      [sync sub-type][Yjs bytes]  -> document data (y-protocols/sync)
 *   [1 = AWARENESS] [awareness update bytes]   -> cursors / presence (y-protocols/awareness)
 *   [3 = QUERY_AWARENESS]                      -> "please send me everyone's presence"
 *
 * Sync sub-types (handled inside y-protocols/sync):
 *   0 = step1  "here is my state vector (a summary of what I have)"
 *   1 = step2  "here are the updates you are missing"
 *   2 = update "here is a new incremental change"
 *
 * The numbers must match y-websocket exactly, otherwise the stock browser provider can't talk to us.
 */
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import type * as Y from 'yjs';

export const MESSAGE_SYNC = 0;
export const MESSAGE_AWARENESS = 1;
export const MESSAGE_AUTH = 2; // reserved by y-websocket; unused here
export const MESSAGE_QUERY_AWARENESS = 3;

/** "Here is my state vector": the first thing the server sends to a new client. */
export function encodeSyncStep1(doc: Y.Doc): Uint8Array {
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, MESSAGE_SYNC);
  syncProtocol.writeSyncStep1(enc, doc);
  return encoding.toUint8Array(enc);
}

/** Wraps a raw Yjs incremental update so it can be broadcast to a room. */
export function encodeSyncUpdate(update: Uint8Array): Uint8Array {
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, MESSAGE_SYNC);
  syncProtocol.writeUpdate(enc, update);
  return encoding.toUint8Array(enc);
}

/** Presence for the given client IDs (or for everyone when `clients` is omitted). */
export function encodeAwareness(awareness: awarenessProtocol.Awareness, clients?: number[]): Uint8Array {
  const ids = clients ?? Array.from(awareness.getStates().keys());
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, MESSAGE_AWARENESS);
  encoding.writeVarUint8Array(enc, awarenessProtocol.encodeAwarenessUpdate(awareness, ids));
  return encoding.toUint8Array(enc);
}
