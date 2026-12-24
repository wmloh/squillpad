import { autocompletion, completionStatus, startCompletion } from "@codemirror/autocomplete";
import {
  defaultKeymap,
  history,
  historyKeymap,
  redo,
  redoDepth,
  undo,
  undoDepth,
} from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { defaultHighlightStyle, HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { Compartment, EditorState, Prec } from "@codemirror/state";
import {
  drawSelection,
  EditorView,
  highlightSpecialChars,
  keymap,
  tooltips,
} from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { chordFromKeyEvent, localDateString } from "@squillpad/core-model";
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";

import {
  indentMarkdownLines,
  insertMarkdownLink,
  outdentMarkdownLines,
  toggleMarkdownInlineFormatting,
} from "./markdown-formatting";
import { externalSourceEdit, isExternalEdit } from "./markdown-external-edit";
import { lintMarkdown } from "./markdown-lint";
import {
  markdownIssueExtension,
  markdownIssueField,
  moveToMarkdownIssue,
  setMarkdownIssues,
} from "./markdown-lint-marks";
import {
  completionTabKeymap,
  createSlashCommandCompletionSource,
  type SlashTemplateSource,
} from "./markdown-slash-commands";
import {
  tableEditorChange,
  tableEditorGutter,
  tableEditorRequestAtCaret,
  tableEditorRequestForSlash,
  tableMetadataIndicator,
  type TableEditorRequest,
} from "./markdown-table-editor";
import {
  markdownPassageExtension,
  setMarkdownPassage,
  type MarkdownPassage,
} from "./markdown-passages";
import { tagCompletionSource, type TagCompletionSource } from "./markdown-tag-completion";
import { shortcutHint, useShortcutBindings } from "./keyboard-shortcut-context";
import { useMarkdownTemplates } from "./markdown-template-context";
import { pageLinkCompletionSource, usePageLinks } from "./page-links";
import { TagRegistryContext, tagTokenQuery } from "./tag-registry";
import { useTagReferences } from "./tag-references";

const MARKDOWN_EDITOR_SETUP = [
  highlightSpecialChars(),
  history(),
  drawSelection(),
  syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
  syntaxHighlighting(
    HighlightStyle.define([{ tag: tags.meta, color: "var(--markdown-editor-markup-color)" }]),
  ),
  keymap.of([
    { key: "Shift-Enter", run: insertMarkdownHardBreak },
    { key: "Mod-b", run: (view) => toggleMarkdownInlineFormatting(view, "**") },
    { key: "Mod-i", run: (view) => toggleMarkdownInlineFormatting(view, "*") },
    { key: "Mod-Shift-x", run: (view) => toggleMarkdownInlineFormatting(view, "~~") },
    { key: "Mod-`", run: (view) => toggleMarkdownInlineFormatting(view, "`") },
    { key: "Mod-k", run: insertMarkdownLink },
    { key: "Tab", run: indentMarkdownLines, shift: outdentMarkdownLines },
    ...defaultKeymap,
    ...historyKeymap,
  ]),
];
const MARKDOWN_HARD_BREAK = "\\" + "\n";

function insertMarkdownHardBreak(view: EditorView): boolean {
  const selection = view.state.selection.main;
  view.dispatch({
    changes: {
      from: selection.from,
      to: selection.to,
      insert: MARKDOWN_HARD_BREAK,
    },
    selection: { anchor: selection.from + MARKDOWN_HARD_BREAK.length },
    userEvent: "input",
  });
  return true;
}

/** Result of the last Markdown check: issues found then, and marks still unedited. */
export interface MarkdownCheckStatus {
  readonly found: number;
  readonly remaining: number;
}

export type MarkdownEditorPhase = "closed" | "opening" | "open" | "closing";

interface MarkdownEditorOptions {
  readonly initialCaretOffset: number | undefined;
  readonly editorPhase: MarkdownEditorPhase;
  readonly onChange: (source: string) => void;
  readonly onCommit: (source: string) => void;
  readonly onFinishEditing: () => void;
  readonly source: string;
  /** Takes focus when mounted. */
  readonly autoFocus?: boolean;
  /** Finishes editing when an emptied editor loses focus. */
  readonly finishWhenEmptied?: boolean;
  /** Called with the source offset of a Ctrl/Cmd+click instead of the usual press handling. */
  readonly onLinkedPress?: ((offset: number) => void) | undefined;
  /** Source range to mark, scrolled into view when `revealPassage` is set. */
  readonly passage?: MarkdownPassage | undefined;
  readonly revealPassage?: boolean;
}

export function useMarkdownEditor({
  initialCaretOffset,
  editorPhase,
  onChange,
  onCommit,
  onFinishEditing,
  source,
  autoFocus = true,
  finishWhenEmptied = true,
  onLinkedPress,
  passage,
  revealPassage = false,
}: MarkdownEditorOptions) {
  const hostRef = useRef<HTMLDivElement>(null);
  const initialSourceRef = useRef(source);
  const initialCaretOffsetRef = useRef(initialCaretOffset);
  const viewRef = useRef<EditorView | undefined>(undefined);
  const destroyingRef = useRef(false);
  const footerPointerDownRef = useRef(false);
  const callbacksRef = useRef({ onChange, onCommit, onFinishEditing });
  const [historyAvailability, setHistoryAvailability] = useState({
    canRedo: false,
    canUndo: false,
  });
  callbacksRef.current = { onChange, onCommit, onFinishEditing };
  const behaviorRef = useRef({ autoFocus, finishWhenEmptied, onLinkedPress });
  behaviorRef.current = { autoFocus, finishWhenEmptied, onLinkedPress };
  const [markdownCheck, setMarkdownCheck] = useState<MarkdownCheckStatus | undefined>(undefined);
  const pageLinks = usePageLinks();
  const pageLinksRef = useRef(pageLinks);
  pageLinksRef.current = pageLinks;
  const markdownTemplates = useMarkdownTemplates();
  const slashTemplatesRef = useRef<SlashTemplateSource | undefined>(undefined);
  slashTemplatesRef.current =
    markdownTemplates === undefined
      ? undefined
      : {
          templates: markdownTemplates.templates,
          values: () => ({ date: localDateString(), title: markdownTemplates.pageTitle }),
        };
  const shortcutBindings = useShortcutBindings();
  const shortcutBindingsRef = useRef(shortcutBindings);
  shortcutBindingsRef.current = shortcutBindings;
  // The floating table editor: open while a request is set; the source editor is locked meanwhile.
  const [tableEditor, setTableEditor] = useState<
    | { readonly key: number; readonly request: TableEditorRequest; readonly closing: boolean }
    | undefined
  >(undefined);
  const tableEditorOpenRef = useRef(false);
  const tableEditorKeyRef = useRef(0);
  const lockCompartmentRef = useRef(new Compartment());
  const openTableEditor = useCallback((request: TableEditorRequest) => {
    if (tableEditorOpenRef.current) return;
    tableEditorOpenRef.current = true;
    tableEditorKeyRef.current += 1;
    setTableEditor({ key: tableEditorKeyRef.current, request, closing: false });
    viewRef.current?.dispatch({
      effects: lockCompartmentRef.current.reconfigure([
        EditorState.readOnly.of(true),
        EditorView.editable.of(false),
      ]),
    });
  }, []);
  const openTableEditorRef = useRef(openTableEditor);
  openTableEditorRef.current = openTableEditor;
  const contextPageId = useTagReferences()?.contextPageId;
  const tagRegistry = useContext(TagRegistryContext);
  // The registry loads once a `{{tag:` token is typed, then stays loaded while the editor is open.
  const [tagsRequested, setTagsRequested] = useState(false);
  const retainTagRegistry = tagRegistry?.retain;
  useEffect(
    () => (tagsRequested ? retainTagRegistry?.() : undefined),
    [retainTagRegistry, tagsRequested],
  );
  const tagLookup = tagRegistry?.lookup;
  const tagSourceRef = useRef<TagCompletionSource | undefined>(undefined);
  tagSourceRef.current = {
    lookup: tagLookup,
    contextPageId,
    request: () => setTagsRequested(true),
  };
  // Suggestions asked for before the registry loaded appear once it arrives.
  useEffect(() => {
    const view = viewRef.current;
    if (view === undefined || tagLookup === undefined || !tagsRequested) return;
    const head = view.state.selection.main.head;
    const line = view.state.doc.lineAt(head);
    if (
      completionStatus(view.state) === null &&
      tagTokenQuery(line.text.slice(0, head - line.from)) !== undefined
    ) {
      startCompletion(view);
    }
  }, [tagLookup, tagsRequested]);

  useEffect(() => {
    const view = viewRef.current;
    const edit = view === undefined ? undefined : externalSourceEdit(view.state, source);
    if (edit !== undefined) view?.dispatch(edit);
  }, [source]);

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (host === null) return;
    const initialCaretOffset = initialCaretOffsetRef.current;
    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: initialSourceRef.current,
        ...(initialCaretOffset === undefined
          ? {}
          : {
              selection: {
                anchor: Math.max(0, Math.min(initialCaretOffset, initialSourceRef.current.length)),
              },
            }),
        extensions: [
          MARKDOWN_EDITOR_SETUP,
          markdown(),
          tableMetadataIndicator,
          lockCompartmentRef.current.of([]),
          tableEditorGutter({
            title: () => {
              const hint = shortcutHint(shortcutBindingsRef.current, "edit.tableEditor");
              return hint === undefined
                ? "Edit table in the table editor"
                : `Edit table in the table editor (${hint})`;
            },
            open: (request) => openTableEditorRef.current(request),
          }),
          // Ahead of the completion keymap, which would otherwise spend Escape on cancelling a
          // suggestion query that has not shown a menu yet, leaving the editor open.
          Prec.highest(
            keymap.of([
              {
                key: "Escape",
                run: (currentView) => {
                  if (completionStatus(currentView.state) === "active") return false;
                  callbacksRef.current.onCommit(currentView.state.doc.toString());
                  callbacksRef.current.onFinishEditing();
                  return true;
                },
              },
            ]),
          ),
          autocompletion({
            override: [
              pageLinkCompletionSource(() => pageLinksRef.current?.index),
              createSlashCommandCompletionSource(
                () => slashTemplatesRef.current,
                () => (currentView, from, to, prefix, size) =>
                  openTableEditorRef.current(
                    tableEditorRequestForSlash(currentView, from, to, prefix, size),
                  ),
              ),
              tagCompletionSource(() => tagSourceRef.current),
            ],
            icons: false,
          }),
          completionTabKeymap,
          markdownIssueExtension,
          markdownPassageExtension,
          // The editor, or the document pane holding it, clips overflow, so completion menus flip
          // or shrink to fit inside it.
          tooltips({
            tooltipSpace: (currentView) =>
              (
                currentView.dom.closest(".markdown-document__source") ?? currentView.dom
              ).getBoundingClientRect(),
          }),
          EditorView.lineWrapping,
          EditorView.updateListener.of((update) => {
            const issues = update.state.field(markdownIssueField);
            if (issues !== update.startState.field(markdownIssueField)) {
              setMarkdownCheck((check) => check && { ...check, remaining: issues.length });
            }
            // The owner already has a source that came from it.
            if (update.docChanged && !isExternalEdit(update.transactions)) {
              callbacksRef.current.onChange(update.state.doc.toString());
              const historyCommand = update.transactions.some(
                (transaction) => transaction.isUserEvent("undo") || transaction.isUserEvent("redo"),
              );
              if (historyCommand) {
                setHistoryAvailability({
                  canRedo: redoDepth(update.state) > 0,
                  canUndo: undoDepth(update.state) > 0,
                });
                return;
              }
              setHistoryAvailability({ canRedo: false, canUndo: true });
              return;
            }
            setHistoryAvailability({
              canRedo: redoDepth(update.state) > 0,
              canUndo: undoDepth(update.state) > 0,
            });
          }),
          EditorView.domEventHandlers({
            mousedown: (event, currentView) => {
              const linkedPress = behaviorRef.current.onLinkedPress;
              if (linkedPress === undefined || event.button !== 0) return false;
              if (!event.ctrlKey && !event.metaKey) return false;
              const offset = currentView.posAtCoords({ x: event.clientX, y: event.clientY }, false);
              event.preventDefault();
              currentView.dispatch({ selection: { anchor: offset } });
              currentView.focus();
              linkedPress(offset);
              return true;
            },
            blur: (event, currentView) => {
              if (destroyingRef.current || tableEditorOpenRef.current) return false;
              if (!behaviorRef.current.finishWhenEmptied) return false;
              const editor = currentView.dom.closest("[data-markdown-editor-surface]");
              if (
                footerPointerDownRef.current ||
                (event.relatedTarget instanceof Node && editor?.contains(event.relatedTarget))
              ) {
                return false;
              }
              if (currentView.state.doc.toString().trim().length === 0) {
                callbacksRef.current.onCommit(currentView.state.doc.toString());
                callbacksRef.current.onFinishEditing();
              }
              return false;
            },
            keydown: (event, currentView) => {
              const chord = chordFromKeyEvent(event);
              if (
                chord !== undefined &&
                shortcutBindingsRef.current["edit.tableEditor"].includes(chord)
              ) {
                event.preventDefault();
                const request = tableEditorRequestAtCaret(currentView);
                if (request !== undefined) openTableEditorRef.current(request);
                return true;
              }
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                callbacksRef.current.onCommit(currentView.state.doc.toString());
                callbacksRef.current.onFinishEditing();
                return true;
              }
              return false;
            },
          }),
        ],
      }),
    });
    viewRef.current = view;
    setHistoryAvailability({
      canRedo: redoDepth(view.state) > 0,
      canUndo: undoDepth(view.state) > 0,
    });
    if (behaviorRef.current.autoFocus) view.focus();
    return () => {
      destroyingRef.current = true;
      viewRef.current = undefined;
      view.destroy();
      destroyingRef.current = false;
    };
  }, []);

  const passageFrom = passage?.from;
  const passageTo = passage?.to;
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (view === undefined || passageFrom === undefined || passageTo === undefined) return;
    const from = Math.min(passageFrom, view.state.doc.length);
    view.dispatch({
      effects: [
        setMarkdownPassage.of({ from, to: passageTo }),
        ...(revealPassage ? [EditorView.scrollIntoView(from, { y: "center" })] : []),
      ],
    });
    return () => {
      viewRef.current?.dispatch({ effects: setMarkdownPassage.of(undefined) });
    };
  }, [passageFrom, passageTo, revealPassage]);

  useLayoutEffect(() => {
    const view = viewRef.current;
    if (view === undefined || initialCaretOffset === undefined) return;
    const anchor = Math.max(0, Math.min(initialCaretOffset, view.state.doc.length));
    view.dispatch({
      selection: { anchor },
      effects: EditorView.scrollIntoView(anchor, { y: "center" }),
      scrollIntoView: true,
    });
    view.focus();
  }, [initialCaretOffset]);

  useEffect(() => {
    if (editorPhase !== "open" || initialCaretOffset === undefined) return;
    const view = viewRef.current;
    if (view === undefined) return;
    const anchor = Math.max(0, Math.min(initialCaretOffset, view.state.doc.length));
    let frame: number;
    const deadline = performance.now() + 2_000;
    let stableSince: number | undefined;
    // Wrapped lines can change CodeMirror's height estimate even after the first successful scroll.
    // Keep the initial caret visible until the measurements settle, unless the user takes over.
    const cancelReveal = () => window.cancelAnimationFrame(frame);
    const revealCaret = () => {
      if (viewRef.current !== view || performance.now() >= deadline) return;
      if (view.state.selection.main.head !== anchor) return;
      const caret = view.coordsAtPos(anchor);
      const viewport = view.scrollDOM.getBoundingClientRect();
      if (caret !== null) {
        const offsetFromCenter =
          (caret.top + caret.bottom) / 2 - viewport.top - viewport.height / 2;
        const atStart = view.scrollDOM.scrollTop <= 1;
        const atEnd =
          view.scrollDOM.scrollTop >= view.scrollDOM.scrollHeight - view.scrollDOM.clientHeight - 1;
        if (
          caret.top >= viewport.top + 8 &&
          caret.bottom <= viewport.bottom - 8 &&
          (Math.abs(offsetFromCenter) <= viewport.height * 0.2 ||
            (offsetFromCenter < 0 && atStart) ||
            (offsetFromCenter > 0 && atEnd))
        ) {
          stableSince ??= performance.now();
          if (performance.now() - stableSince >= 250) return;
        } else {
          stableSince = undefined;
          view.scrollDOM.scrollTop += offsetFromCenter;
        }
      } else {
        stableSince = undefined;
        view.dispatch({ effects: EditorView.scrollIntoView(anchor, { y: "center" }) });
      }
      frame = window.requestAnimationFrame(revealCaret);
    };
    frame = window.requestAnimationFrame(revealCaret);
    view.dom.addEventListener("pointerdown", cancelReveal);
    view.dom.addEventListener("wheel", cancelReveal);
    view.dom.addEventListener("keydown", cancelReveal);
    return () => {
      cancelReveal();
      view.dom.removeEventListener("pointerdown", cancelReveal);
      view.dom.removeEventListener("wheel", cancelReveal);
      view.dom.removeEventListener("keydown", cancelReveal);
    };
  }, [editorPhase, initialCaretOffset]);

  /** Writes the table editor's result (or removes its `/table` query), then unlocks the source. */
  const finishTableEditor = (lines: readonly string[] | undefined) => {
    const view = viewRef.current;
    const current = tableEditor;
    if (current === undefined) return;
    setTableEditor({ ...current, closing: true });
    tableEditorOpenRef.current = false;
    if (view === undefined) return;
    view.dispatch({ effects: lockCompartmentRef.current.reconfigure([]) });
    // Unlock now rather than after the next render, so the caret can return at once.
    const popover = view.dom.closest("[data-markdown-editor-surface]");
    if (popover instanceof HTMLElement) popover.inert = false;
    const change = tableEditorChange(view.state, current.request, lines);
    if (change !== undefined) view.dispatch(change);
    view.focus();
  };
  const closeTableEditor = () =>
    setTableEditor((current) => (current?.closing === true ? undefined : current));

  const finishEditing = () => {
    onCommit(viewRef.current?.state.doc.toString() ?? source);
    onFinishEditing();
  };
  const runTextGroupAction = (action: (() => void) | undefined) => {
    if (action === undefined) return;
    const currentSource = viewRef.current?.state.doc.toString() ?? source;
    if (currentSource.trim().length > 0) onCommit(currentSource);
    action();
  };
  const keepEditorOpenForFooterInteraction = () => {
    footerPointerDownRef.current = true;
    window.setTimeout(() => {
      footerPointerDownRef.current = false;
    }, 0);
  };
  const runHistoryCommand = (command: typeof undo) => {
    const view = viewRef.current;
    if (view === undefined || !command(view)) return;
    view.focus();
    setHistoryAvailability({
      canRedo: redoDepth(view.state) > 0,
      canUndo: undoDepth(view.state) > 0,
    });
  };

  const checkMarkdown = () => {
    const view = viewRef.current;
    if (view === undefined) return;
    const issues = lintMarkdown(view.state.doc.toString(), {
      pageLinks: pageLinksRef.current?.index,
    });
    view.dispatch({ effects: setMarkdownIssues.of(issues) });
    setMarkdownCheck({ found: issues.length, remaining: issues.length });
  };
  const goToMarkdownIssue = (direction: 1 | -1) => {
    const view = viewRef.current;
    if (view === undefined || !moveToMarkdownIssue(view, direction)) return;
    view.focus();
  };

  return {
    hostRef,
    markdownCheck,
    checkMarkdown,
    previousMarkdownIssue: () => goToMarkdownIssue(-1),
    nextMarkdownIssue: () => goToMarkdownIssue(1),
    historyAvailability,
    finishEditing,
    runTextGroupAction,
    keepEditorOpenForFooterInteraction,
    manageMarkdownTemplates: markdownTemplates?.manage,
    tableEditor,
    finishTableEditor,
    closeTableEditor,
    undo: () => runHistoryCommand(undo),
    redo: () => runHistoryCommand(redo),
  };
}
