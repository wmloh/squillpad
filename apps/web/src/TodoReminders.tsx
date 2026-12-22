import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import {
  todoReminders,
  type TodoCommand,
  type TodoData,
  type TodoReminder,
} from "@squillpad/core-model";
import { useMotionSettle } from "@squillpad/ui";

import { onDeadline } from "./deadline";
import { errorMessage, requestJson } from "./host-api";
import { plainTodoTitle } from "./HomeTodoSummary";
import { formatDue, SNOOZE_OPTIONS, snoozeTime } from "./todo-due";
import { TodoDueForm } from "./TodoDueForm";
import { BACK, CHECK, CLOCK, CLOSE, todoIcon } from "./todo-icons";
import { useTopLayerHost } from "./top-layer-host";

/**
 * The profile's reminders that are due now, oldest first. The waiting reminders are fetched once
 * and again after each To-Do event; between those a single timer sleeps until the next one.
 */
function useDueReminders(
  username: string | undefined,
  enabled: boolean,
  refreshRevision: number | undefined,
) {
  const [reminders, setReminders] = useState<readonly TodoReminder[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const generation = useRef(0);
  const receive = useCallback((next: readonly TodoReminder[]) => {
    setReminders((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
    setNow(Date.now());
  }, []);
  const refresh = useCallback(async () => {
    if (!enabled || username === undefined) return;
    const ticket = ++generation.current;
    try {
      const result = await requestJson<{ reminders: readonly TodoReminder[] }>(
        `/api/profile/todo/reminders?username=${encodeURIComponent(username)}`,
        { method: "GET" },
      );
      if (ticket === generation.current) receive(result.reminders);
    } catch {
      // Known reminders stay scheduled; reconnecting to the host refreshes them.
    }
  }, [enabled, receive, username]);

  useEffect(() => () => setReminders([]), [enabled, username]);
  useEffect(() => {
    void refresh();
    return () => {
      generation.current += 1;
    };
  }, [refresh, refreshRevision]);

  const next = reminders.find((reminder) => Date.parse(reminder.remindAt) > now)?.remindAt;
  useEffect(() => {
    if (next === undefined) return;
    return onDeadline(Date.parse(next), () => setNow(Date.now()));
  }, [next]);

  /** Applies a task command; resolves to an error message when it could not be saved. */
  const send = async (command: TodoCommand): Promise<string | undefined> => {
    const ticket = ++generation.current;
    try {
      const { todo } = await requestJson<{ todo: TodoData }>("/api/profile/todo", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ expectedUsername: username, command }),
      });
      if (ticket === generation.current) receive(todoReminders(todo));
      return undefined;
    } catch (reason) {
      void refresh();
      return errorMessage(reason);
    }
  };
  return { due: reminders.filter((reminder) => Date.parse(reminder.remindAt) <= now), send };
}

export function TodoReminders({
  username,
  enabled,
  refreshRevision,
  navigationDisabled,
  onSeeTask,
}: {
  readonly username: string | undefined;
  readonly enabled: boolean;
  readonly refreshRevision: number | undefined;
  readonly navigationDisabled: boolean;
  readonly onSeeTask: (groupId: string, taskId: string) => void;
}) {
  const { due, send } = useDueReminders(username, enabled, refreshRevision);
  const current = due[0];
  /** Stays set while the popup animates out. */
  const [shown, setShown] = useState<TodoReminder>();
  const [phase, setPhase] = useState<"opening" | "open" | "closing">("opening");
  const popup = useRef<HTMLDivElement>(null);
  /** Escape steps back in the shown card, or dismisses its reminder. */
  const escape = useRef<() => void>(undefined);
  /** Where focus was before it entered the popup. */
  const focusOrigin = useRef<HTMLElement>(undefined);
  const { host, insideModal } = useTopLayerHost(shown !== undefined, "todo-reminder-host");
  const capture = useMotionSettle(popup, shown && phase, (settled) => {
    if (settled === "opening") {
      setPhase("open");
      return;
    }
    const focused = popup.current?.contains(document.activeElement);
    if (focused && focusOrigin.current?.isConnected)
      focusOrigin.current.focus({ preventScroll: true });
    focusOrigin.current = undefined;
    setShown(undefined);
    setPhase("opening");
  });
  useLayoutEffect(() => {
    if (current !== undefined) {
      setShown(current);
      if (phase === "closing") {
        capture();
        setPhase("opening");
      }
    } else if (shown !== undefined && phase !== "closing") {
      capture();
      setPhase("closing");
    }
  }, [capture, current, phase, shown]);

  if (shown === undefined) return null;
  return createPortal(
    <div
      ref={popup}
      className="todo-reminder"
      role="dialog"
      aria-label="Task reminder"
      tabIndex={-1}
      data-phase={phase}
      data-escape-local
      inert={phase === "closing"}
      onFocus={(event) => {
        const from = event.relatedTarget;
        if (from instanceof HTMLElement && !event.currentTarget.contains(from))
          focusOrigin.current = from;
      }}
      // Keys used here must not also reach canvas or notebook shortcuts.
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        escape.current?.();
      }}
    >
      <ReminderCard
        key={`${shown.id}:${shown.remindAt}`}
        reminder={shown}
        waiting={Math.max(0, due.length - 1)}
        blocked={
          insideModal
            ? "Close the open dialog to see this task."
            : navigationDisabled
              ? "Finish editing to see this task."
              : undefined
        }
        send={send}
        onSeeTask={onSeeTask}
        escape={escape}
        keepFocus={() => popup.current?.focus({ preventScroll: true })}
      />
    </div>,
    host,
  );
}

function ReminderCard({
  reminder,
  waiting,
  blocked,
  send,
  onSeeTask,
  escape,
  keepFocus,
}: {
  readonly reminder: TodoReminder;
  /** Other reminders due now, shown after this one. */
  readonly waiting: number;
  /** Why the notebook cannot open the task right now. */
  readonly blocked: string | undefined;
  readonly send: (command: TodoCommand) => Promise<string | undefined>;
  readonly onSeeTask: (groupId: string, taskId: string) => void;
  readonly escape: RefObject<(() => void) | undefined>;
  /** Holds focus in the popup when the pressed control goes away. */
  readonly keepFocus: () => void;
}) {
  const { groupId, id, remindAt } = reminder;
  const [view, setView] = useState<"actions" | "snooze" | "due">("actions");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const act = async (command: TodoCommand) => {
    if (busy) return;
    keepFocus();
    setBusy(true);
    setError(undefined);
    setError(await send(command));
    setBusy(false);
  };
  const remind = (next: string | null) =>
    act({ action: "remind", groupId, id, remindAt: next, expected: remindAt });
  const show = (next: typeof view) => {
    keepFocus();
    setView(next);
  };
  useEffect(() => {
    escape.current = () => (view === "actions" ? void remind(null) : show("actions"));
  });
  return (
    <div className="todo-reminder-card" aria-busy={busy}>
      <header>
        {view === "actions" ? (
          <span className="todo-reminder-mark">{todoIcon(CLOCK)}</span>
        ) : (
          <button
            type="button"
            className="todo-icon-button"
            aria-label="Back to reminder"
            title="Back"
            onClick={() => show("actions")}
          >
            {todoIcon(BACK)}
          </button>
        )}
        <div className="todo-reminder-copy" role="alert">
          <strong>{plainTodoTitle(reminder.title)}</strong>
          <span>
            Due {formatDue(reminder.dueAt)} · {reminder.groupName}
          </span>
        </div>
        <button
          type="button"
          className="todo-icon-button"
          aria-label="Dismiss reminder"
          title="Dismiss"
          disabled={busy}
          onClick={() => void remind(null)}
        >
          {todoIcon(CLOSE)}
        </button>
      </header>
      {view === "actions" && (
        <div className="todo-reminder-actions">
          <button
            type="button"
            className="todo-button todo-button--primary"
            disabled={busy}
            onClick={() => void act({ action: "status", groupId, id, status: "done" })}
          >
            {todoIcon(CHECK)}
            Mark as complete
          </button>
          <button
            type="button"
            className="todo-button"
            disabled={busy || blocked !== undefined}
            onClick={() => {
              onSeeTask(groupId, id);
              void remind(null);
            }}
          >
            See task
          </button>
          <button
            type="button"
            className="todo-button"
            disabled={busy}
            onClick={() => show("snooze")}
          >
            Snooze
          </button>
          <button type="button" className="todo-button" disabled={busy} onClick={() => show("due")}>
            Change date and time
          </button>
        </div>
      )}
      {view === "snooze" && (
        <div className="todo-reminder-snooze" role="group" aria-label="Snooze">
          {SNOOZE_OPTIONS.map((option) => (
            <button
              key={option.label}
              type="button"
              className="todo-button"
              disabled={busy}
              onClick={() =>
                void remind(snoozeTime(reminder.dueAt, option, Date.now()).toISOString())
              }
            >
              <span>{option.label}</span>
              {/* Only Tomorrow has a fixed time; the others start when they are pressed. */}
              {option.minutes === undefined && (
                <small>{formatDue(snoozeTime(reminder.dueAt, option, Date.now()))}</small>
              )}
            </button>
          ))}
        </div>
      )}
      {view === "due" && (
        <TodoDueForm
          dueAt={reminder.dueAt}
          disabled={busy}
          save={(dueAt) => act({ action: "due", groupId, id, dueAt })}
        />
      )}
      {error !== undefined && (
        <p className="todo-error" role="alert">
          {error}
        </p>
      )}
      {(waiting > 0 || (view === "actions" && blocked !== undefined)) && (
        <p className="todo-reminder-note">
          {[view === "actions" && blocked, waiting > 0 && `${waiting} more due`]
            .filter(Boolean)
            .join(" ")}
        </p>
      )}
    </div>
  );
}
