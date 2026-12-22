import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from "react";
import {
  todoStatus,
  type TodoCommand,
  type TodoEvent,
  type TodoGroup,
  type TodoLabel,
  type TodoTask,
} from "@squillpad/core-model";
import { BOARD_COLOR_PALETTE, randomId } from "@squillpad/ui";
import { formatRelativeTime } from "./snapshot-labels";
import { TodoDueForm } from "./TodoDueForm";
import {
  ARCHIVE,
  BACK,
  CHECK,
  CLOCK,
  CLOSE,
  HISTORY,
  PENCIL,
  PLUS,
  REOPEN,
  UNARCHIVE,
  todoIcon,
} from "./todo-icons";
import { useTodoMenu, type TodoMenuAnchor } from "./useTodoMenu";

export interface TodoTaskMenuTarget extends TodoMenuAnchor {
  readonly request: number;
  readonly groupId: string;
  readonly task: TodoTask;
  readonly onEdit: () => void;
  /** The view shown first; the actions otherwise. */
  readonly view?: "due";
}

/** Label chips that switch on and off, as menu items or as standalone buttons. */
export function TodoLabelToggles({
  labels,
  selected,
  menu = false,
  onChange,
}: {
  readonly labels: readonly TodoLabel[];
  readonly selected: readonly string[];
  readonly menu?: boolean;
  readonly onChange: (ids: readonly string[]) => void;
}) {
  return labels.map((label) => {
    const on = selected.includes(label.id);
    return (
      <button
        key={label.id}
        type="button"
        className={`todo-label-toggle${on ? " is-on" : ""}`}
        style={{ "--todo-label-color": label.color } as CSSProperties}
        aria-label={`${label.name} ${label.color}`}
        {...(menu ? { role: "menuitemcheckbox", "aria-checked": on } : { "aria-pressed": on })}
        onClick={() =>
          onChange(on ? selected.filter((id) => id !== label.id) : [...selected, label.id])
        }
      >
        <span className="todo-label-dot" aria-hidden="true" />
        <span>{label.name}</span>
      </button>
    );
  });
}

export function TodoTaskMenu({
  target,
  group,
  queued,
  run,
  onClose,
}: {
  readonly target: TodoTaskMenuTarget;
  readonly group: TodoGroup | undefined;
  /** Commands not saved yet, so quick label choices show at once and build on each other. */
  readonly queued: readonly TodoCommand[];
  readonly run: (command: TodoCommand) => Promise<boolean>;
  readonly onClose: () => void;
}) {
  const current = group?.tasks[target.task.id];
  const task = current ?? target.task;
  const labels = group?.labels ?? [];
  const [view, setView] = useState<"actions" | "new-label" | "due" | "history">(
    target.view ?? "actions",
  );
  const { close, restoreFocus, surface } = useTodoMenu(target, view, view === "actions", onClose);
  const missing = current === undefined;
  useEffect(() => {
    if (missing) close();
  }, [missing, close]);
  let selected = task.labelIds ?? [];
  for (const command of queued)
    if (command.action === "task-labels" && command.id === task.id) selected = command.labelIds;
  const latest = useRef(selected);
  latest.current = selected;
  const assign = (labelIds: readonly string[]) =>
    void run({ action: "task-labels", groupId: target.groupId, id: task.id, labelIds });
  const dismiss = (
    <button
      type="button"
      className="todo-menu-icon"
      aria-label="Close menu"
      title="Close"
      onClick={restoreFocus}
    >
      {todoIcon(CLOSE)}
    </button>
  );
  const back = (
    <button
      type="button"
      className="todo-menu-icon"
      aria-label="Back to task actions"
      title="Back"
      onClick={() => setView("actions")}
    >
      {todoIcon(BACK)}
    </button>
  );
  return (
    <div
      {...surface}
      className="hierarchy-context-menu todo-task-menu"
      role={view === "actions" ? "menu" : "group"}
      aria-label={view === "history" ? `History of ${task.title}` : `${task.title} task menu`}
    >
      {view === "actions" && (
        <>
          <header className="todo-menu-heading">
            <strong>Labels</strong>
            {dismiss}
          </header>
          {labels.length > 0 && (
            <div className="todo-menu-labels" role="group" aria-label="Task labels">
              <TodoLabelToggles menu labels={labels} selected={selected} onChange={assign} />
            </div>
          )}
          <button role="menuitem" className="todo-menu-quiet" onClick={() => setView("new-label")}>
            {todoIcon(PLUS)}
            New label
          </button>
          <div className="hierarchy-context-menu__separator" />
          <button
            role="menuitem"
            onClick={() => {
              close();
              target.onEdit();
            }}
          >
            {todoIcon(PENCIL)}
            Edit task
          </button>
          {todoStatus(task) === "pending" && (
            <button role="menuitem" onClick={() => setView("due")}>
              {todoIcon(CLOCK)}
              {task.dueAt === undefined ? "Set due date" : "Change due date"}
            </button>
          )}
          <button role="menuitem" onClick={() => setView("history")}>
            {todoIcon(HISTORY)}
            History
          </button>
        </>
      )}
      {view === "new-label" && (
        <>
          <header className="todo-menu-heading">
            {back}
            <strong>New label</strong>
            {dismiss}
          </header>
          <NewLabel
            labels={labels}
            create={async (label) => {
              const saved = await run({
                action: "set-labels",
                groupId: target.groupId,
                labels: [...labels, label],
                expected: labels,
              });
              if (!saved) return false;
              assign([...latest.current, label.id]);
              setView("actions");
              return true;
            }}
          />
        </>
      )}
      {view === "due" && (
        <>
          <header className="todo-menu-heading">
            {back}
            <strong>Due date</strong>
            {dismiss}
          </header>
          <TodoDueForm
            dueAt={task.dueAt}
            save={async (dueAt) => {
              if (await run({ action: "due", groupId: target.groupId, id: task.id, dueAt }))
                restoreFocus();
            }}
          />
        </>
      )}
      {view === "history" && (
        <>
          <header className="todo-menu-heading">
            {back}
            <strong>History</strong>
            {dismiss}
          </header>
          <TaskHistory task={task} />
        </>
      )}
    </div>
  );
}

function NewLabel({
  labels,
  create,
}: {
  readonly labels: readonly TodoLabel[];
  readonly create: (label: TodoLabel) => Promise<boolean>;
}) {
  const [name, setName] = useState("");
  // Starts on blue and moves on with each label, so new labels differ by default.
  const [color, setColor] = useState<string>(
    BOARD_COLOR_PALETTE[(labels.length + 4) % BOARD_COLOR_PALETTE.length]!,
  );
  const [saving, setSaving] = useState(false);
  const duplicate = labels.some(
    (label) =>
      label.name.trim().toLowerCase() === name.trim().toLowerCase() &&
      label.color.toLowerCase() === color.toLowerCase(),
  );
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving || duplicate || !name.trim()) return;
    setSaving(true);
    if (!(await create({ id: randomId(), name: name.trim(), color }))) setSaving(false);
  };
  return (
    <form className="todo-new-label" onSubmit={(event) => void submit(event)}>
      <input
        type="color"
        aria-label="New label color"
        value={color}
        onChange={(event) => setColor(event.target.value)}
      />
      <input
        data-todo-menu-focus
        aria-label="New label name"
        placeholder="Label name"
        maxLength={120}
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <button type="submit" disabled={saving || duplicate || !name.trim()}>
        Add
      </button>
      {duplicate && <p>This name and color already exist.</p>}
    </form>
  );
}

function describeEvent(event: TodoEvent): { readonly text: string; readonly path: string } {
  switch (event.kind) {
    case "done":
      return { text: "Marked done", path: CHECK };
    case "cleared":
      return {
        text: event.reason === "scheduled" ? "Archived automatically" : "Archived manually",
        path: ARCHIVE,
      };
    case "unarchived":
      return { text: "Unarchived", path: UNARCHIVE };
    default:
      return { text: "Reopened", path: REOPEN };
  }
}

/** The task's lifecycle, latest first. */
function TaskHistory({ task }: { readonly task: TodoTask }) {
  const entries = [
    { text: "Created", path: PLUS, at: task.createdAt },
    ...task.history.map((event) => ({ ...describeEvent(event), at: event.at })),
  ].reverse();
  return (
    <ol className="todo-timeline" tabIndex={0} aria-label="Task history">
      {entries.map((entry, index) => (
        <li key={entries.length - index}>
          <span className="todo-timeline-mark">{todoIcon(entry.path)}</span>
          <span className="todo-timeline-text">{entry.text}</span>
          <span className="todo-timeline-ago">{formatRelativeTime(entry.at)}</span>
          <time dateTime={entry.at}>
            {new Date(entry.at).toLocaleString(undefined, {
              dateStyle: "medium",
              timeStyle: "short",
            })}
          </time>
        </li>
      ))}
    </ol>
  );
}
