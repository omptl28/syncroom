import { useEffect, useRef } from 'react';
import * as Y from 'yjs';
import type { Awareness } from 'y-protocols/awareness';
import { yCollab, yUndoManagerKeymap } from 'y-codemirror.next';
import { remotePresence } from './remotePresence';
import { Compartment, EditorState } from '@codemirror/state';
import {
  EditorView,
  crosshairCursor,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
} from '@codemirror/view';
import {
  bracketMatching,
  defaultHighlightStyle,
  foldGutter,
  foldKeymap,
  indentOnInput,
  syntaxHighlighting,
} from '@codemirror/language';
import { defaultKeymap, indentWithTab } from '@codemirror/commands';
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search';
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete';
import { python } from '@codemirror/lang-python';
import { javascript } from '@codemirror/lang-javascript';
import { oneDark } from '@codemirror/theme-one-dark';

/** Cursor broadcasts are throttled to at most one per this many ms during bursts (see presence.ts). */
export const CURSOR_THROTTLE_MS = 50;

/**
 * `?cursorThrottleMs=0` in the URL overrides the throttle. Used by the week-3 benchmark to
 * measure the unthrottled baseline in a real browser; harmless for anyone else.
 */
function cursorThrottleMs(): number {
  const raw = new URLSearchParams(window.location.search).get('cursorThrottleMs');
  const n = raw === null ? NaN : Number(raw);
  return Number.isFinite(n) && n >= 0 && n <= 1000 ? n : CURSOR_THROTTLE_MS;
}

interface Props {
  text: Y.Text;
  awareness: Awareness;
  /** Hands the EditorView to the parent (for "jump to someone's cursor"). */
  onView?: (view: EditorView | null) => void;
  /** Syntax highlighting: the room's language. Changing it does NOT recreate the editor. */
  language?: string;
}

const languageExtension = (id: string | undefined) => (id === 'javascript' ? javascript() : python());

/**
 * CodeMirror 6 bound to a shared Y.Text.
 *
 * This is CodeMirror's `basicSetup` rebuilt by hand, with one deliberate difference:
 * NO `history()` / historyKeymap. CodeMirror's own undo history would happily undo a
 * collaborator's edits. Instead `yCollab` installs a Yjs UndoManager that only tracks
 * changes made by *this* client, bound to Mod-z / Mod-y / Mod-Shift-z via yUndoManagerKeymap.
 */
export function CodeEditor({ text, awareness, onView, language }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  // A Compartment is a swappable slot in the editor's configuration.
  const langSlot = useRef(new Compartment());
  const langRef = useRef(language);
  langRef.current = language;

  useEffect(() => {
    if (!hostRef.current) return;
    const undoManager = new Y.UndoManager(text);

    const state = EditorState.create({
      // Start from the shared text; yCollab keeps the two in sync from here on.
      doc: text.toString(),
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightSpecialChars(),
        foldGutter(),
        drawSelection(),
        dropCursor(),
        EditorState.allowMultipleSelections.of(true),
        indentOnInput(),
        syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
        bracketMatching(),
        closeBrackets(),
        autocompletion(),
        rectangularSelection(),
        crosshairCursor(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        keymap.of([
          ...yUndoManagerKeymap,
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...searchKeymap,
          ...foldKeymap,
          ...completionKeymap,
          indentWithTab, // Tab indents instead of moving focus (Esc then Tab still escapes)
        ]),
        langSlot.current.of(languageExtension(langRef.current)),
        oneDark,
        EditorView.theme({ '&': { height: '100%' }, '.cm-scroller': { fontFamily: 'var(--font-mono)' } }),
        // The binding: CodeMirror edits -> Y.Text and Y.Text changes -> CodeMirror, plus per-user undo.
        // Awareness is deliberately NOT passed: our own remotePresence handles cursors (see that file).
        yCollab(text, null, { undoManager }),
        // Live cursors + selections of everyone else, and broadcasting ours.
        remotePresence(text, awareness, { throttleMs: cursorThrottleMs() }),
      ],
    });

    const view = new EditorView({ state, parent: hostRef.current });
    viewRef.current = view;
    view.focus();
    onView?.(view);
    return () => {
      onView?.(null);
      viewRef.current = null;
      view.destroy();
      undoManager.destroy();
    };
  }, [text, awareness, onView]);

  // Swap the highlighter in place when anyone changes the room's language.
  useEffect(() => {
    viewRef.current?.dispatch({ effects: langSlot.current.reconfigure(languageExtension(language)) });
  }, [language]);

  return <div ref={hostRef} className="editor-host" data-testid="editor" />;
}
