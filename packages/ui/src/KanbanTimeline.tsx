import {
  BOARD_COMMENT_TEXT_MAX,
  updateBoardCardComment,
  type BoardCanvasRecord,
  type BoardCard,
  type BoardCardComment,
} from "@squillpad/core-model";
import { useContext, useRef, useState } from "react";

import { KanbanBoardContext } from "./KanbanCardDetails";
import { MarkdownPreview } from "./MarkdownPreview";
import { randomId } from "./random-id";

type BoardUpdate = (board: BoardCanvasRecord) => BoardCanvasRecord;

let localAuthorId: string | undefined;

function commentAuthor(username: string | undefined) {
  if (username !== undefined) return { author: username, authorId: `profile:${username}` };
  if (localAuthorId === undefined) {
    const key = "squillpad.kanban.comment-author";
    try {
      localAuthorId = window.localStorage.getItem(key) ?? randomId();
      window.localStorage.setItem(key, localAuthorId);
    } catch {
      localAuthorId ??= randomId();
    }
  }
  return { author: "Local user", authorId: `local:${localAuthorId}` };
}

/** A Markdown input with caret-aware profile suggestions and an inline live preview. */
export function KanbanMarkdownInput({
  label,
  source,
  onChange,
  autoFocus = false,
  maxLength,
}: {
  readonly label: string;
  readonly source: string;
  readonly onChange: (value: string) => void;
  readonly autoFocus?: boolean;
  readonly maxLength?: number;
}) {
  const { assignees } = useContext(KanbanBoardContext);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState(0);
  const [suggesting, setSuggesting] = useState(false);
  const match = suggesting ? /(?:^|[^\w@])@([a-z0-9._-]*)$/iu.exec(source.slice(0, caret)) : null;
  const names =
    match === null
      ? []
      : assignees
          .filter((name) => name.toLowerCase().startsWith(match[1]!.toLowerCase()))
          .slice(0, 8);
  const insert = (name: string) => {
    if (match === null) return;
    const start = caret - match[1]!.length - 1;
    const token = `@{${name}} `;
    const rest = source.slice(caret).replace(/^[a-z0-9._-]*/iu, "");
    const next = source.slice(0, start) + token + rest;
    if (maxLength !== undefined && next.length > maxLength) return;
    onChange(next);
    setSuggesting(false);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(start + token.length, start + token.length);
    });
  };
  return (
    <div className="kanban-markdown-editor">
      <textarea
        ref={inputRef}
        className="kanban-input kanban-detail__notes-input"
        aria-label={label}
        placeholder="Write Markdown. Type @ to mention a profile."
        rows={4}
        value={source}
        autoFocus={autoFocus}
        maxLength={maxLength}
        onChange={(event) => {
          onChange(event.currentTarget.value);
          setCaret(event.currentTarget.selectionStart);
          setSuggesting(true);
        }}
        onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
        onBlur={(event) => {
          if (!event.currentTarget.parentElement?.contains(event.relatedTarget))
            setSuggesting(false);
        }}
        onKeyDown={(event) => {
          if (names.length === 0) return;
          if (event.key === "Escape") {
            event.preventDefault();
            setSuggesting(false);
          }
          if (event.key === "ArrowDown") {
            event.preventDefault();
            event.currentTarget.nextElementSibling?.querySelector("button")?.focus();
          }
        }}
      />
      {names.length > 0 && (
        <div className="kanban-mention-options" role="group" aria-label="Mention a profile">
          {names.map((name) => (
            <button type="button" key={name} className="kanban-button" onClick={() => insert(name)}>
              @{name}
            </button>
          ))}
        </div>
      )}
      {source.trim() !== "" && <MarkdownPreview source={source} profileMentions />}
    </div>
  );
}

export function KanbanTimeline({
  card,
  cardId,
  editable,
  update,
  createId,
}: {
  readonly card: BoardCard;
  readonly cardId: string;
  readonly editable: boolean;
  readonly update: (change: BoardUpdate) => void;
  readonly createId: () => string;
}) {
  const { username } = useContext(KanbanBoardContext);
  const [author] = useState(() => commentAuthor(username));
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState<{ id: string; source: string }>();
  const comments = Object.entries(card.comments ?? {}).sort(
    ([leftId, left], [rightId, right]) =>
      right.createdAt.localeCompare(left.createdAt) || rightId.localeCompare(leftId),
  );
  const changeComment = (
    id: string,
    change: (previous: BoardCardComment | undefined) => BoardCardComment | undefined,
  ) => update((latest) => updateBoardCardComment(latest, cardId, id, author.authorId, change));

  return (
    <section className="kanban-timeline" aria-label="Timeline">
      <h3>Timeline</h3>
      {editable && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const source = draft.trim();
            if (source === "" || source.length > BOARD_COMMENT_TEXT_MAX) return;
            const createdAt = new Date().toISOString();
            changeComment(createId(), (previous) => previous ?? { ...author, createdAt, source });
            setDraft("");
          }}
        >
          <KanbanMarkdownInput
            label="New comment"
            source={draft}
            onChange={setDraft}
            maxLength={BOARD_COMMENT_TEXT_MAX}
          />
          <button type="submit" className="kanban-button" disabled={draft.trim() === ""}>
            Post comment
          </button>
        </form>
      )}
      {comments.length === 0 && <p className="kanban-details__empty">No comments yet.</p>}
      <ol className="kanban-timeline__entries">
        {comments.map(([id, comment]) => {
          const own = editable && comment.authorId === author.authorId;
          return (
            <li key={id} className="kanban-timeline__entry">
              <header>
                <strong>{comment.author}</strong>
                <time dateTime={comment.createdAt}>
                  {new Date(comment.createdAt).toLocaleString()}
                </time>
                {comment.editedAt !== undefined && <span>Edited</span>}
              </header>
              {own && editing?.id === id ? (
                <>
                  <KanbanMarkdownInput
                    label="Edit comment"
                    source={editing.source}
                    autoFocus
                    maxLength={BOARD_COMMENT_TEXT_MAX}
                    onChange={(source) => setEditing({ id, source })}
                  />
                  <div className="kanban-timeline__actions">
                    <button
                      type="button"
                      className="kanban-button"
                      disabled={editing.source.trim() === ""}
                      onClick={() => {
                        const source = editing.source.trim();
                        const editedAt = new Date().toISOString();
                        changeComment(id, (previous) =>
                          previous === undefined || previous.source === source
                            ? previous
                            : { ...previous, source, editedAt },
                        );
                        setEditing(undefined);
                      }}
                    >
                      Save comment
                    </button>
                    <button
                      type="button"
                      className="kanban-button"
                      onClick={() => setEditing(undefined)}
                    >
                      Cancel
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <MarkdownPreview source={comment.source} profileMentions />
                  {own && (
                    <div className="kanban-timeline__actions">
                      <button
                        type="button"
                        className="kanban-button"
                        onClick={() => setEditing({ id, source: comment.source })}
                      >
                        Edit comment
                      </button>
                      <button
                        type="button"
                        className="kanban-button"
                        onClick={() => changeComment(id, () => undefined)}
                      >
                        Delete comment
                      </button>
                    </div>
                  )}
                </>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
