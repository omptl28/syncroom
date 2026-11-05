import { useEffect, useRef } from 'react';
import * as Y from 'yjs';
import type { Awareness } from 'y-protocols/awareness';
import { yCollab, yUndoManagerKeymap } from 'y-codemirror.next';
import { EditorState } from '@codemirror/state';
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
import { oneDark } from '@codemirror/theme-one-dark';

interface Props {
  text: Y.Text;
  awareness: Awareness;
}

/**
 * CodeMirror 6 bound to a shared Y.Text.
 *
 * This is CodeMirror's `basicSetup` rebuilt by hand, with one deliberate difference:
 * NO `history()` / historyKeymap. CodeMirror's own undo history would happily undo a
 * collaborator's edits. Instead `yCollab` installs a Yjs UndoManager that only tracks
 * changes made by *this* client, bound to Mod-z / Mod-y / Mod-Shift-z via yUndoManagerKeymap.
 */
export function CodeEditor({ text, awareness }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);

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
        python(),
        oneDark,
        EditorView.theme({ '&': { height: '100%' }, '.cm-scroller': { fontFamily: 'var(--font-mono)' } }),
        // The binding: CodeMirror edits -> Y.Text, Y.Text changes -> CodeMirror,
        // and awareness -> remote cursors/selections drawn in each person's color.
        yCollab(text, awareness, { undoManager }),
      ],
    });

    const view = new EditorView({ state, parent: hostRef.current });
    view.focus();
    return () => {
      view.destroy();
      undoManager.destroy();
    };
  }, [text, awareness]);

  return <div ref={hostRef} className="editor-host" data-testid="editor" />;
}
