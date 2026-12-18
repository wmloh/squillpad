import { useId, useState } from "react";
import {
  boardColumnCards,
  boardDoneColumnId,
  boardDueState,
  boardFilterMatches,
  EMPTY_BOARD_FILTER,
  formatBoardDate,
  homeBoardPinKey,
  localIsoDate,
  isBoardFilterActive,
  orderedBoardColumns,
  type NotebookHierarchy,
} from "@squillpad/core-model";
import { KanbanFilterFields } from "@squillpad/ui";

import type { NotebookPinnedBoard } from "./app-types";
import { isPageHidden } from "./hierarchy-visibility";
import type { useHomeBoardPins } from "./useHomeBoardPins";

export function HomePinnedBoards({
  hierarchy,
  boards,
  homeBoards,
  navigationDisabled,
  onOpenCard,
}: {
  readonly hierarchy: NotebookHierarchy;
  readonly boards: readonly NotebookPinnedBoard[] | undefined;
  readonly homeBoards: ReturnType<typeof useHomeBoardPins>;
  readonly navigationDisabled: boolean;
  readonly onOpenCard: (
    sectionId: string,
    pageId: string,
    boardId: string,
    cardId?: string,
  ) => void;
}) {
  const id = useId();
  const [activeKey, setActiveKey] = useState<string>();
  const available = homeBoards.pins.flatMap((pin) => {
    const listing = boards?.find(
      (entry) => entry.pageId === pin.pageId && entry.board.id === pin.boardId,
    );
    if (listing === undefined) return [];
    const section = hierarchy.sections.find((entry) =>
      entry.pages.some((page) => page.id === pin.pageId),
    );
    const page = section?.pages.find((entry) => entry.id === pin.pageId);
    if (section === undefined || page === undefined || isPageHidden(section, page)) return [];
    return [{ pin, listing, page, section, key: homeBoardPinKey(pin) }];
  });
  const selected = available.find((entry) => entry.key === activeKey) ?? available[0];
  const today = localIsoDate();
  const board = selected?.listing.board;
  const filter = selected?.pin.filter ?? EMPTY_BOARD_FILTER;
  const columns = board === undefined ? [] : orderedBoardColumns(board);
  const matches =
    board === undefined
      ? new Set<string>()
      : boardFilterMatches(board, filter, today, selected?.listing.notes);
  return (
    <section className="notebook-home__panel notebook-home__boards" aria-label="Pinned boards">
      <h2 className="notebook-home__panel-heading">Pinned boards</h2>
      {selected === undefined || board === undefined ? (
        <p className="notebook-home__empty">
          {boards === undefined && homeBoards.pins.length > 0
            ? "Loading boards…"
            : "Use Pin to Home in a board’s … menu to track its cards here."}
        </p>
      ) : (
        <>
          <div className="notebook-home__tabs" role="tablist" aria-label="Pinned boards">
            {available.map((entry, index) => (
              <button
                key={entry.key}
                type="button"
                role="tab"
                id={`${id}-tab-${index}`}
                aria-selected={selected.key === entry.key}
                aria-controls={`${id}-panel`}
                tabIndex={selected.key === entry.key ? 0 : -1}
                title={`${entry.listing.board.title || "Untitled board"} · ${entry.section.manifest.title} / ${entry.page.title}`}
                onClick={() => setActiveKey(entry.key)}
                onKeyDown={(event) => {
                  const next =
                    event.key === "ArrowRight"
                      ? (index + 1) % available.length
                      : event.key === "ArrowLeft"
                        ? (index + available.length - 1) % available.length
                        : event.key === "Home"
                          ? 0
                          : event.key === "End"
                            ? available.length - 1
                            : undefined;
                  if (next === undefined) return;
                  event.preventDefault();
                  setActiveKey(available[next]!.key);
                  document.getElementById(`${id}-tab-${next}`)?.focus();
                }}
              >
                {entry.listing.board.title.trim() || "Untitled board"}
              </button>
            ))}
          </div>
          <div
            role="tabpanel"
            id={`${id}-panel`}
            aria-labelledby={`${id}-tab-${available.indexOf(selected)}`}
          >
            <div className="notebook-home__board-actions">
              <button
                className="notebook-home__page"
                type="button"
                disabled={navigationDisabled}
                onClick={() => onOpenCard(selected.section.manifest.id, selected.page.id, board.id)}
              >
                <span className="notebook-home__page-title">
                  {selected.page.title || "Untitled"}
                </span>
                <span className="notebook-home__page-detail">
                  {selected.section.manifest.title} · Open board
                </span>
              </button>
              <button
                className="notebook-home__board-button"
                type="button"
                disabled={homeBoards.readOnly}
                onClick={() => homeBoards.toggle(selected.page.id, board.id)}
              >
                Unpin
              </button>
            </div>
            <fieldset className="notebook-home__board-filters" disabled={homeBoards.readOnly}>
              <legend>Filter cards</legend>
              <KanbanFilterFields
                board={board}
                filter={filter}
                onChange={(next) => homeBoards.setFilter(selected.key, next)}
              />
              <div className="notebook-home__column-filters" role="group" aria-label="Columns">
                <span>Columns</span>
                {columns.map(([columnId, column]) => (
                  <label key={columnId}>
                    <input
                      type="checkbox"
                      checked={
                        filter.columnIds === undefined || filter.columnIds.includes(columnId)
                      }
                      onChange={(event) => {
                        const current = columns
                          .map(([id]) => id)
                          .filter(
                            (id) => filter.columnIds === undefined || filter.columnIds.includes(id),
                          );
                        const next = event.currentTarget.checked
                          ? [...current, columnId]
                          : current.filter((id) => id !== columnId);
                        homeBoards.setFilter(selected.key, { ...filter, columnIds: next });
                      }}
                    />
                    {column.name || "Untitled"}
                  </label>
                ))}
              </div>
              <button
                className="notebook-home__board-button"
                type="button"
                disabled={!isBoardFilterActive(filter)}
                onClick={() => homeBoards.setFilter(selected.key, EMPTY_BOARD_FILTER)}
              >
                Clear filter
              </button>
            </fieldset>
            <p className="notebook-home__empty" role="status">
              {matches.size} of {Object.keys(board.cards).length} cards
            </p>
            {matches.size === 0 && <p className="notebook-home__empty">No matching cards.</p>}
            {columns.map(([columnId, column]) => {
              const cards = boardColumnCards(board, columnId).filter(([cardId]) =>
                matches.has(cardId),
              );
              if (cards.length === 0) return null;
              return (
                <section
                  key={columnId}
                  className="notebook-home__board-column"
                  aria-label={column.name || "Untitled column"}
                >
                  <h3>
                    {column.name || "Untitled"}{" "}
                    <span className="notebook-home__count">{cards.length}</span>
                  </h3>
                  <ul className="notebook-home__list">
                    {cards.map(([cardId, card]) => {
                      const dueState =
                        card.due === undefined || boardDoneColumnId(board) === columnId
                          ? undefined
                          : boardDueState(card.due, today);
                      return (
                        <li key={cardId}>
                          <button
                            className="notebook-home__card"
                            type="button"
                            disabled={navigationDisabled}
                            onClick={() =>
                              onOpenCard(
                                selected.section.manifest.id,
                                selected.page.id,
                                board.id,
                                cardId,
                              )
                            }
                          >
                            <span className="notebook-home__card-title">
                              {card.title.trim() || "Untitled"}
                            </span>
                            {card.priority !== undefined && (
                              <span className="notebook-home__page-detail">
                                Priority {card.priority}
                              </span>
                            )}
                            {card.due !== undefined && (
                              <span
                                className={`notebook-home__due-state${dueState === undefined ? "" : ` is-${dueState}`}`}
                              >
                                {dueState === "overdue" ? "Overdue " : "Due "}
                                {formatBoardDate(card.due)}
                              </span>
                            )}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}
