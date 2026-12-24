import type { MarkdownColorStyle } from "@squillpad/core-model";
import {
  useDeferredValue,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from "react";

import { MarkdownPreview } from "./MarkdownPreview";
import { TableGridEditor } from "./TableGridEditor";
import { ToolIcon } from "./ToolIcon";
import { markdownAppearanceVariables } from "./markdown-appearance";
import { findMarkdownFragmentTarget } from "./markdown-fragments";
import {
  markdownPassageAround,
  markdownPassageAt,
  markdownPassageElements,
  type MarkdownPassage,
} from "./markdown-passages";
import { useMarkdownEditor } from "./useMarkdownEditor";
import { useModalDialog } from "./useModalDialog";

/** One Markdown text box shown in a document; a text box group shows several. */
export interface MarkdownDocumentBlock {
  readonly id: string;
  readonly source: string;
  readonly locked: boolean;
  readonly colorStyle?: MarkdownColorStyle;
}

/** Which panes are shown; both together are the split view. */
export interface MarkdownDocumentPanes {
  readonly read: boolean;
  readonly edit: boolean;
}

/** Flips one pane. A document always shows something, so hiding the last pane swaps to the other. */
export function toggleDocumentPane(
  panes: MarkdownDocumentPanes,
  pane: keyof MarkdownDocumentPanes,
): MarkdownDocumentPanes {
  const next = { ...panes, [pane]: !panes[pane] };
  return next.read || next.edit ? next : { read: pane === "edit", edit: pane === "read" };
}

interface LinkedPassage extends MarkdownPassage {
  readonly blockId: string;
  /** The pane that was pressed; the other one scrolls to the passage. */
  readonly pressed: keyof MarkdownDocumentPanes;
}

export interface MarkdownDocumentViewProps {
  readonly open: boolean;
  /** The document's text boxes in reading order. */
  readonly blocks: readonly MarkdownDocumentBlock[];
  /** The text box the document was opened from, shown first. */
  readonly initialBlockId: string;
  readonly panes: MarkdownDocumentPanes;
  readonly readOnly: boolean;
  readonly fontSize: number;
  readonly theme: "light" | "dark";
  readonly trigger: () => HTMLElement | null | undefined;
  readonly fallbackFocus: () => HTMLElement | null | undefined;
  readonly onPanesChange: (panes: MarkdownDocumentPanes) => void;
  readonly onSourceChange: (id: string, source: string) => void;
  readonly onClose: () => void;
  readonly onClosed: () => void;
}

/** A floating window for reading and editing a text box, or a whole text box group, as a document. */
export function MarkdownDocumentView({
  open,
  blocks: currentBlocks,
  initialBlockId,
  panes,
  readOnly,
  fontSize,
  theme,
  trigger,
  fallbackFocus,
  onPanesChange,
  onSourceChange,
  onClose,
  onClosed,
}: MarkdownDocumentViewProps) {
  const titleId = useId();
  const renderedRef = useRef<HTMLDivElement>(null);
  const sourceRef = useRef<HTMLDivElement>(null);
  const [linked, setLinked] = useState<LinkedPassage>();
  const [dialogElement, setDialogElement] = useState<HTMLDialogElement | null>(null);
  const modal = useModalDialog({
    open,
    onDismiss: onClose,
    dismissOnBackdrop: true,
    initialFocusRef: renderedRef,
    trigger,
    fallbackFocus,
  });

  // Keep the document while it animates closed, even if closing removed an emptied box.
  const shownBlocksRef = useRef(currentBlocks);
  if (open && currentBlocks.length > 0) shownBlocksRef.current = currentBlocks;
  const blocks = shownBlocksRef.current;

  const editable = !readOnly && blocks.some((block) => !block.locked);
  const showSource = editable && panes.edit;
  const showRendered = panes.read || !showSource;
  const split = showSource && showRendered;

  const openedRef = useRef(false);
  const onClosedRef = useRef(onClosed);
  onClosedRef.current = onClosed;
  useEffect(() => {
    if (modal.visible) openedRef.current = true;
    else if (openedRef.current && !open) {
      openedRef.current = false;
      onClosedRef.current();
    }
  }, [modal.visible, open]);

  useEffect(() => {
    if (!split) setLinked(undefined);
  }, [split]);

  useScrollToBlock(renderedRef, modal.visible && showRendered, initialBlockId);
  useScrollToBlock(sourceRef, modal.visible && showSource, initialBlockId);

  const linkFromSource = (blockId: string, offset: number) => {
    const root = documentBlockElement(renderedRef.current, blockId);
    const passage = root === undefined ? undefined : markdownPassageAt(root, offset);
    setLinked(passage === undefined ? undefined : { ...passage, blockId, pressed: "edit" });
  };
  const handleRenderedClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (event.ctrlKey || event.metaKey) {
      if (!split) return;
      // In the split view a modified click finds the source, even on a link.
      event.preventDefault();
      event.stopPropagation();
      const root = target.closest<HTMLElement>("[data-document-block]");
      const blockId = root?.dataset.documentBlock;
      const passage = root === null ? undefined : markdownPassageAround(target, root);
      if (blockId !== undefined && passage !== undefined) {
        setLinked({ ...passage, blockId, pressed: "read" });
      }
      return;
    }
    setLinked(undefined);
    if (event.shiftKey || event.altKey) return;
    // Page links and tag references lead away from the document, so it closes first.
    if (target.closest("a.page-link, a.tag-reference-chip") !== null) {
      onClose();
      return;
    }
    const anchor = target.closest<HTMLAnchorElement>("a[href^='#']");
    if (anchor === null) return;
    event.preventDefault();
    findMarkdownFragmentTarget(
      anchor,
      event.currentTarget,
      anchor.getAttribute("href") ?? "",
    )?.scrollIntoView({ block: "center" });
  };

  if (!modal.visible) return null;
  return (
    <dialog
      ref={(element) => {
        modal.dialogRef.current = element;
        setDialogElement(element);
      }}
      className="markdown-document"
      data-dialog-phase={modal.phase}
      data-canvas-editor="active"
      aria-labelledby={titleId}
      style={modal.originStyle}
      {...modal.dialogProps}
      onKeyDown={(event) => {
        // Escape already spent inside, on a suggestion list or a table cell, stops there.
        if (event.key === "Escape" && event.defaultPrevented) event.stopPropagation();
        else modal.dialogProps.onKeyDown(event);
      }}
    >
      <header className="markdown-document__heading">
        <h2 id={titleId}>Document view</h2>
        {split && (
          <p className="markdown-document__hint">
            <kbd>Ctrl</kbd>/<kbd>Cmd</kbd>+click text to find it in the other pane
          </p>
        )}
        <div className="markdown-document__actions">
          {editable && (
            <div className="markdown-document__panes" role="group" aria-label="Document panes">
              <button
                type="button"
                aria-pressed={showSource}
                title={showSource ? "Hide the Markdown source" : "Show the Markdown source"}
                onClick={() =>
                  onPanesChange(
                    toggleDocumentPane({ read: showRendered, edit: showSource }, "edit"),
                  )
                }
              >
                <ToolIcon>
                  <path d="m4 20 1-4L16 5l3 3L8 19zM14 7l3 3" />
                </ToolIcon>
                Edit
              </button>
              <button
                type="button"
                aria-pressed={showRendered}
                title={showRendered ? "Hide the rendered document" : "Show the rendered document"}
                onClick={() =>
                  onPanesChange(
                    toggleDocumentPane({ read: showRendered, edit: showSource }, "read"),
                  )
                }
              >
                <ToolIcon>
                  <path d="M12 6c-2-1.5-5-2-9-2v14c4 0 7 .5 9 2 2-1.5 5-2 9-2V4c-4 0-7 .5-9 2zM12 6v14" />
                </ToolIcon>
                Read
              </button>
            </div>
          )}
          <button
            className="markdown-document__close"
            type="button"
            aria-label="Close document view"
            title="Close document view (Escape)"
            onClick={onClose}
          >
            <ToolIcon>
              <path d="m7 7 10 10M17 7 7 17" />
            </ToolIcon>
          </button>
        </div>
      </header>
      <div className="markdown-document__body" data-markdown-editor-surface>
        {showSource && (
          <div
            ref={sourceRef}
            className="markdown-document__source"
            role="region"
            aria-label="Markdown source"
            onMouseDown={(event) => {
              if (!event.ctrlKey && !event.metaKey) setLinked(undefined);
            }}
          >
            {blocks.map((block) => (
              <div key={block.id} data-document-block={block.id}>
                {block.locked ? (
                  <LockedSource source={block.source} />
                ) : (
                  <DocumentSourceEditor
                    source={block.source}
                    autoFocus={block.id === initialBlockId}
                    portalTarget={dialogElement}
                    passage={linked?.blockId === block.id ? linked : undefined}
                    revealPassage={linked?.pressed === "read"}
                    onChange={(source) => {
                      setLinked(undefined);
                      onSourceChange(block.id, source);
                    }}
                    onFinish={onClose}
                    onLinkedPress={split ? (offset) => linkFromSource(block.id, offset) : undefined}
                  />
                )}
              </div>
            ))}
          </div>
        )}
        {showRendered && (
          <div
            ref={renderedRef}
            className="markdown-document__rendered"
            role="region"
            aria-label="Rendered document"
            tabIndex={0}
            onClickCapture={handleRenderedClick}
          >
            <article>
              {blocks.map((block) => (
                <DocumentRenderedBlock
                  key={block.id}
                  block={block}
                  fontSize={fontSize}
                  theme={theme}
                  passage={linked?.blockId === block.id ? linked : undefined}
                  revealPassage={linked?.pressed === "edit"}
                />
              ))}
            </article>
          </div>
        )}
      </div>
    </dialog>
  );
}

function documentBlockElement(pane: HTMLElement | null, blockId: string): HTMLElement | undefined {
  return [...(pane?.querySelectorAll<HTMLElement>("[data-document-block]") ?? [])].find(
    (element) => element.dataset.documentBlock === blockId,
  );
}

/** Starts a newly shown pane at the text box the document was opened from. */
function useScrollToBlock(
  paneRef: RefObject<HTMLDivElement | null>,
  shown: boolean,
  blockId: string,
): void {
  useLayoutEffect(() => {
    const pane = paneRef.current;
    if (!shown || pane === null) return;
    const block = documentBlockElement(pane, blockId);
    if (block === undefined || block.previousElementSibling === null) return;
    pane.scrollTop = block.offsetTop - pane.offsetTop;
  }, [blockId, paneRef, shown]);
}

function DocumentRenderedBlock({
  block,
  fontSize,
  theme,
  passage,
  revealPassage,
}: {
  readonly block: MarkdownDocumentBlock;
  readonly fontSize: number;
  readonly theme: "light" | "dark";
  readonly passage: LinkedPassage | undefined;
  readonly revealPassage: boolean;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  // Typing stays responsive in long documents: rendering catches up between key presses.
  const source = useDeferredValue(block.source);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (root === null || passage === undefined) return;
    const elements = markdownPassageElements(root, passage);
    for (const element of elements) element.dataset.markdownPassage = "linked";
    if (revealPassage) elements[0]?.scrollIntoView({ block: "center" });
    return () => {
      for (const element of elements) delete element.dataset.markdownPassage;
    };
  }, [passage, revealPassage]);

  return (
    <div
      ref={rootRef}
      className="markdown-document__block"
      data-document-block={block.id}
      style={markdownAppearanceVariables(fontSize, block.colorStyle, theme)}
    >
      {source.trim().length === 0 ? (
        <p className="markdown-empty">Empty text box</p>
      ) : (
        <MarkdownPreview source={source} />
      )}
    </div>
  );
}

function LockedSource({ source }: { readonly source: string }) {
  return (
    <div className="markdown-document__locked">
      <p>This text box is locked.</p>
      <pre>{source}</pre>
    </div>
  );
}

const ignoreCommit = () => {};

function DocumentSourceEditor({
  source,
  autoFocus,
  portalTarget,
  passage,
  revealPassage,
  onChange,
  onFinish,
  onLinkedPress,
}: {
  readonly source: string;
  readonly autoFocus: boolean;
  readonly portalTarget: HTMLElement | null;
  readonly passage: LinkedPassage | undefined;
  readonly revealPassage: boolean;
  readonly onChange: (source: string) => void;
  readonly onFinish: () => void;
  readonly onLinkedPress: ((offset: number) => void) | undefined;
}) {
  const { hostRef, tableEditor, finishTableEditor, closeTableEditor } = useMarkdownEditor({
    initialCaretOffset: undefined,
    editorPhase: "open",
    source,
    onChange,
    // The canvas commits every edited box when the document closes or stops editing.
    onCommit: ignoreCommit,
    onFinishEditing: onFinish,
    autoFocus,
    finishWhenEmptied: false,
    onLinkedPress,
    passage,
    revealPassage,
  });
  const tableEditorOpen = tableEditor !== undefined && !tableEditor.closing;
  useEffect(() => {
    if (!tableEditorOpen) return;
    const surface = hostRef.current?.closest<HTMLElement>("[data-markdown-editor-surface]");
    if (surface === null || surface === undefined) return;
    surface.inert = true;
    return () => {
      surface.inert = false;
    };
  }, [hostRef, tableEditorOpen]);

  return (
    <>
      <div ref={hostRef} className="markdown-source-editor" />
      {tableEditor !== undefined && (
        <TableGridEditor
          key={tableEditor.key}
          initialGrid={tableEditor.request.grid}
          {...(tableEditor.request.columnWidths === undefined
            ? {}
            : { initialColumnWidths: tableEditor.request.columnWidths })}
          mode={tableEditor.request.mode}
          origin={tableEditor.request.origin}
          portalTarget={portalTarget}
          onFinish={finishTableEditor}
          onClosed={closeTableEditor}
          returnFocus={() => hostRef.current?.querySelector<HTMLElement>(".cm-content")}
        />
      )}
    </>
  );
}
