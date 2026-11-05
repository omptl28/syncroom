/**
 * Live cursors for CodeMirror 6 + Yjs awareness.
 *
 * Adapted from y-codemirror.next's `yRemoteSelections` (MIT, Kevin Jahns), replacing it so we can:
 *   1. Show each person's NAME LABEL for a few seconds whenever their cursor moves (the original
 *      only shows it on hover), and keep it updated when they rename themselves (the original's
 *      widget equality only compared colors, so a renamed peer kept their old label). Carets
 *      ignore the mouse entirely, so you can click/drag right where someone else's cursor is.
 *   2. THROTTLE our own cursor broadcasts (leading + trailing, see presence.ts) so drag-selecting
 *      can't flood the room, while a single move is still sent instantly.
 *   3. Show "away" peers (tab hidden) dimmed, flash a peer's label on demand ("jump to"), and put
 *      the label below the caret on line 1 where there's no room above.
 *
 * Positions are Yjs RELATIVE positions: "just before character (client 3851, clock 17)", not
 * "index 42". When someone inserts text above your cursor, everyone still draws your cursor
 * next to the same character, with no position fix-ups needed.
 */
import { Annotation, StateEffect, type Extension, type Range } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import * as Y from 'yjs';
import type { Awareness } from 'y-protocols/awareness';
import { throttle, type Throttled } from '../../lib/presence';

interface CursorJSON {
  anchor: unknown;
  head: unknown;
}
interface PeerState {
  user?: { name?: string; color?: string; colorLight?: string };
  cursor?: CursorJSON | null;
  away?: boolean;
}

/** Tells the plugin "awareness changed, redraw remote cursors". */
const presenceChanged = Annotation.define<null>();

/** Dispatch `flashPeer.of(clientId)` to re-show that peer's name label (used by "jump to"). */
export const flashPeer = StateEffect.define<number>();

class CaretWidget extends WidgetType {
  constructor(
    readonly clientId: number,
    readonly name: string,
    readonly color: string,
    readonly away: boolean,
    /** Bumps whenever this peer's cursor moves; a new version = a fresh DOM = the label animates in again. */
    readonly version: number,
    readonly labelBelow: boolean,
  ) {
    super();
  }

  override eq(o: CaretWidget): boolean {
    return (
      o.clientId === this.clientId &&
      o.name === this.name &&
      o.color === this.color &&
      o.away === this.away &&
      o.version === this.version &&
      o.labelBelow === this.labelBelow
    );
  }

  toDOM(): HTMLElement {
    const caret = document.createElement('span');
    caret.className = `cm-remoteCaret${this.away ? ' cm-remoteCaret-away' : ''}`;
    caret.style.setProperty('--peer-color', this.color);
    caret.setAttribute('aria-hidden', 'true');
    caret.dataset.peer = String(this.clientId);
    caret.dataset.peerName = this.name;
    const label = document.createElement('span');
    label.className = `cm-remoteCaretLabel${this.labelBelow ? ' cm-remoteCaretLabel-below' : ''}`;
    label.textContent = this.away ? `${this.name} (away)` : this.name; // textContent: never parsed as HTML
    // Word joiners keep the zero-width caret from breaking lines.
    caret.append('⁠', label, '⁠');
    return caret;
  }

  override ignoreEvent(): boolean {
    return true; // the caret never receives pointer events anyway (pointer-events: none)
  }
}

const theme = EditorView.baseTheme({
  '.cm-remoteSelection': {},
  '.cm-remoteLineSelection': { padding: 0, margin: '0 2px 0 4px' },
  '.cm-remoteCaret': {
    position: 'relative',
    borderLeft: '2px solid var(--peer-color)',
    marginLeft: '-1px',
    marginRight: '-1px',
    boxSizing: 'border-box',
    display: 'inline',
    // Clicks and drags must go THROUGH someone else's caret to the text underneath. Without
    // this you couldn't place your cursor or start a selection where another person's cursor
    // was (found by the week-3 drag benchmark). Trade-off: no hover-to-show-name; labels
    // appear whenever the person moves, and via "jump to" in the people panel.
    pointerEvents: 'none',
    userSelect: 'none', // never part of a text selection
  },
  '.cm-remoteCaret-away': { borderLeftStyle: 'dashed', opacity: 0.55 },
  '.cm-remoteCaretLabel': {
    position: 'absolute',
    bottom: '100%',
    left: '-2px',
    zIndex: 10,
    padding: '0 5px',
    borderRadius: '3px 3px 3px 0',
    background: 'var(--peer-color)',
    color: '#0d1117',
    font: '600 11px/1.5 system-ui, -apple-system, sans-serif',
    whiteSpace: 'nowrap',
    pointerEvents: 'none',
    userSelect: 'none',
    // Visible for ~2 s after each move, then fades out.
    animation: 'cm-remote-label-fade 3s ease-in forwards',
  },
  '.cm-remoteCaretLabel-below': { bottom: 'auto', top: '100%', borderRadius: '0 3px 3px 3px' },
  '@keyframes cm-remote-label-fade': { '0%, 65%': { opacity: 1 }, '100%': { opacity: 0 } },
});

export interface RemotePresenceOptions {
  /** Minimum gap between our own cursor broadcasts during a burst (ms). 0 = no throttling. */
  throttleMs?: number;
}

export function remotePresence(ytext: Y.Text, awareness: Awareness, opts: RemotePresenceOptions = {}): Extension {
  const ydoc = ytext.doc!;

  const plugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet = Decoration.none;
      /** Per remote peer: serialized last cursor + a version counter. */
      private seen = new Map<number, { key: string; version: number }>();
      private lastPublished: { anchor: Y.RelativePosition; head: Y.RelativePosition } | null = null;
      private readonly publish: Throttled<CursorJSON>;
      private readonly onChange: (c: { added: number[]; updated: number[]; removed: number[] }) => void;

      constructor(readonly view: EditorView) {
        this.publish = throttle<CursorJSON>((cursor) => awareness.setLocalStateField('cursor', cursor), opts.throttleMs ?? 0);
        this.onChange = ({ added, updated, removed }) => {
          const others = [...added, ...updated, ...removed].filter((id) => id !== ydoc.clientID);
          if (others.length === 0) return;
          // Awareness events arrive from the network, outside any CodeMirror update, so dispatching is safe.
          view.dispatch({ annotations: presenceChanged.of(null) });
        };
        awareness.on('change', this.onChange);
        this.decorations = this.build(view);
      }

      update(u: ViewUpdate) {
        this.publishLocal(u);
        const flashed = u.transactions.flatMap((t) => t.effects.filter((e) => e.is(flashPeer)).map((e) => e.value as number));
        for (const id of flashed) {
          const s = this.seen.get(id);
          if (s) s.version++;
        }
        if (u.docChanged || flashed.length > 0 || u.transactions.some((t) => t.annotation(presenceChanged) !== undefined)) {
          this.decorations = this.build(u.view);
        }
      }

      /** Broadcast our own selection (only while we have focus, so a background tab doesn't steal the spotlight). */
      private publishLocal(u: ViewUpdate) {
        if (awareness.getLocalState() === null) return;
        const focused = u.view.hasFocus && u.view.dom.ownerDocument.hasFocus();
        if (!focused || !(u.selectionSet || u.docChanged || u.focusChanged)) return;
        const sel = u.state.selection.main;
        const anchor = Y.createRelativePositionFromTypeIndex(ytext, sel.anchor);
        const head = Y.createRelativePositionFromTypeIndex(ytext, sel.head);
        const prev = this.lastPublished;
        // Typing usually does NOT move the relative position (it's anchored to the character
        // after the cursor), so ordinary typing sends no presence traffic at all.
        if (prev && Y.compareRelativePositions(prev.anchor, anchor) && Y.compareRelativePositions(prev.head, head)) return;
        this.lastPublished = { anchor, head };
        this.publish({ anchor: Y.relativePositionToJSON(anchor), head: Y.relativePositionToJSON(head) });
      }

      private build(view: EditorView): DecorationSet {
        const decos: Range<Decoration>[] = [];
        const doc = view.state.doc;
        const live = new Set<number>();
        awareness.getStates().forEach((raw, clientId) => {
          if (clientId === ydoc.clientID) return;
          const state = raw as PeerState;
          const cursor = state.cursor;
          if (!cursor?.anchor || !cursor.head) return;
          const a = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(cursor.anchor), ydoc);
          const h = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(cursor.head), ydoc);
          if (!a || !h || a.type !== ytext || h.type !== ytext) return;
          const anchor = Math.min(a.index, doc.length);
          const head = Math.min(h.index, doc.length);
          live.add(clientId);

          const key = JSON.stringify(cursor);
          const prev = this.seen.get(clientId);
          const version = !prev ? 0 : prev.key === key ? prev.version : prev.version + 1;
          this.seen.set(clientId, { key, version });

          const color = state.user?.color ?? '#79c0ff';
          const colorLight = state.user?.colorLight ?? `${color}33`;
          const name = state.user?.name ?? 'Anonymous';
          const selStyle = { style: `background-color: ${colorLight}` };
          const from = Math.min(anchor, head);
          const to = Math.max(anchor, head);
          if (from !== to) {
            const fromLine = doc.lineAt(from);
            const toLine = doc.lineAt(to);
            if (fromLine.number === toLine.number) {
              decos.push(Decoration.mark({ attributes: selStyle, class: 'cm-remoteSelection' }).range(from, to));
            } else {
              decos.push(Decoration.mark({ attributes: selStyle, class: 'cm-remoteSelection' }).range(from, fromLine.to));
              for (let n = fromLine.number + 1; n < toLine.number; n++) {
                const line = doc.line(n);
                decos.push(Decoration.line({ attributes: { ...selStyle, class: 'cm-remoteLineSelection' } }).range(line.from));
              }
              decos.push(Decoration.mark({ attributes: selStyle, class: 'cm-remoteSelection' }).range(toLine.from, to));
            }
          }
          decos.push(
            Decoration.widget({
              widget: new CaretWidget(clientId, name, color, Boolean(state.away), version, doc.lineAt(head).number === 1),
              side: head - anchor > 0 ? -1 : 1, // keep the caret outside the peer's own selection
            }).range(head),
          );
        });
        for (const id of this.seen.keys()) if (!live.has(id)) this.seen.delete(id);
        return Decoration.set(decos, true);
      }

      destroy() {
        awareness.off('change', this.onChange);
        this.publish.flush(); // don't lose the final cursor position on unmount
      }
    },
    { decorations: (v) => v.decorations },
  );

  return [theme, plugin];
}

/** Absolute document index of a peer's cursor head, or null if unknown. */
export function peerHeadIndex(ytext: Y.Text, awareness: Awareness, clientId: number): number | null {
  const state = awareness.getStates().get(clientId) as PeerState | undefined;
  if (!state?.cursor?.head) return null;
  const pos = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(state.cursor.head), ytext.doc!);
  return pos && pos.type === ytext ? pos.index : null;
}
