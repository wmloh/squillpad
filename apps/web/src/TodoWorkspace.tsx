import {
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type MouseEvent as ReactMouseEvent,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import {
  EMPTY_TODO,
  orderedTodoGroups,
  orderedTodoTasks,
  todoStatus,
  todoArchiveBatches,
  todoUndoGroup,
  type TodoArchiveNaming,
  type TodoCommand,
  type TodoData,
  type TodoGroup,
  type TodoLabel,
  type TodoSchedule,
  type TodoTask,
} from "@squillpad/core-model";
import {
  ANIMATED_MENU_CLOSE,
  closeAnimatedMenu,
  closeAnimatedMenuOnEscape,
  dismissAnimatedMenuFromInteraction,
  Dropdown,
  finishAnimatedMenu,
  prepareAnimatedMenu,
  prepareAnimatedMenuFromSummary,
  randomId,
  TagTokenText,
  TagTokenTextarea,
} from "@squillpad/ui";
import { errorMessage, requestJson } from "./host-api";
import type { TodoWorkspaceStatus } from "./app-types";
import {
  TodoGroupMenu,
  TodoLabelChip,
  todoGroupIcon,
  type TodoGroupMenuTarget,
} from "./TodoGroupMenu";
import { NotebookIconGlyph } from "./notebook-icons";

type Command = (command: TodoCommand) => Promise<boolean>;
type Pane = "pending" | "done" | "archive";
/** Group states on either side of one recorded command; undefined means the group is absent. */
interface GroupHistoryEntry {
  readonly groupId: string;
  readonly undo: TodoGroup | undefined;
  readonly redo: TodoGroup | undefined;
}
type HistoryEntry =
  | GroupHistoryEntry
  | { readonly order: true; readonly undo: readonly string[]; readonly redo: readonly string[] };

const HISTORY_LIMIT = 100;
const sameGroup = (a: TodoGroup | undefined, b: TodoGroup | undefined) =>
  JSON.stringify(a) === JSON.stringify(b);
/** Text fields with content keep the browser's own undo for typing. An empty field (such as the
 * task title right after adding a task) has nothing of its own to undo, so task undo applies. */
const editsText = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    target instanceof HTMLSelectElement ||
    ((target instanceof HTMLTextAreaElement ||
      (target instanceof HTMLInputElement &&
        !["checkbox", "radio", "button", "submit", "reset"].includes(target.type))) &&
      target.value !== ""));

const icon = (path: string) => (
  <svg className="todo-icon" viewBox="0 0 16 16" aria-hidden="true">
    <path d={path} />
  </svg>
);
const PLUS = "M8 3.5v9M3.5 8h9";
const NOTES = "M3 4.5h10M3 8h10M3 11.5h6";
const FLAG = "M4 14V2.5M4 3h7l-1.5 2.75L11 8.5H4";
const CHECK = "M4 8.5l2.5 2.5L12 5.5";
const SPARKLE =
  "M8 1.75l1.5 4.25 4.25 1.5-4.25 1.5L8 13.25 6.5 9 2.25 7.5 6.5 6zM12.75 11v3M11.25 12.5h3";
const ARCHIVE = "M2.5 3h11v3h-11zM3.5 6v6.5h9V6M6.5 8.5h3";
const UNARCHIVE = "M2.5 3h11v3h-11zM3.5 6v6.5h9V6M8 11.5V8M6.5 9.25L8 7.75l1.5 1.5";
const BACK = "M9.5 4L5.5 8l4 4";
const GRIP = "M6 3h.1M10 3h.1M6 8h.1M10 8h.1M6 13h.1M10 13h.1";
const GEAR =
  "M8 5.75a2.25 2.25 0 100 4.5 2.25 2.25 0 000-4.5zM8 1.75v1.5M8 12.75v1.5M1.75 8h1.5M12.75 8h1.5M3.6 3.6l1.05 1.05M11.35 11.35l1.05 1.05M3.6 12.4l1.05-1.05M11.35 4.65l1.05-1.05";

const dateTime = (at: string) => new Date(at).toLocaleString();

/** Reorder by pointer capture and an insertion slot between rows, like the layers panel. */
function useTodoReorder(
  ids: readonly string[],
  disabled: boolean,
  save: (order: readonly string[], expected: readonly string[]) => void,
) {
  const list = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: string; pointerId: number; x: number; y: number }>(undefined);
  const dragged = useRef(false);
  const [preview, setPreview] = useState<{ id: string; slot: number }>();
  const available = !disabled && ids.length > 1;
  const end = () => {
    drag.current = undefined;
    setPreview(undefined);
  };
  const move = (id: string, slot: number) => {
    if (!available) return;
    const from = ids.indexOf(id);
    if (from === -1 || slot === from || slot === from + 1) return;
    const order = ids.filter((key) => key !== id);
    order.splice(slot > from ? slot - 1 : slot, 0, id);
    save(order, ids);
  };
  const slotAt = (y: number) =>
    [...(list.current?.querySelectorAll<HTMLElement>("[data-todo-reorder-row]") ?? [])].filter(
      (row) => {
        const rect = row.getBoundingClientRect();
        return y > rect.top + rect.height / 2;
      },
    ).length;
  const dropSlot =
    preview &&
    ids.indexOf(preview.id) !== preview.slot &&
    ids.indexOf(preview.id) + 1 !== preview.slot
      ? preview.slot
      : undefined;
  return {
    list,
    available,
    handle: (id: string) => ({
      "data-reorderable": available || undefined,
      "aria-keyshortcuts": available ? "Alt+ArrowUp Alt+ArrowDown" : undefined,
      onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
        if (event.button !== 0 || !event.isPrimary) return;
        dragged.current = false;
        if (!available) return;
        drag.current = { id, pointerId: event.pointerId, x: event.clientX, y: event.clientY };
        event.currentTarget.setPointerCapture(event.pointerId);
      },
      onPointerMove: (event: ReactPointerEvent<HTMLElement>) => {
        const current = drag.current;
        if (!current || current.pointerId !== event.pointerId || !available) return;
        if (
          !dragged.current &&
          Math.hypot(event.clientX - current.x, event.clientY - current.y) < 5
        )
          return;
        dragged.current = true;
        event.preventDefault();
        setPreview({ id, slot: slotAt(event.clientY) });
      },
      onPointerUp: (event: ReactPointerEvent<HTMLElement>) => {
        if (drag.current?.pointerId !== event.pointerId) return;
        if (dragged.current) {
          const bounds = list.current?.getBoundingClientRect();
          if (bounds && event.clientX >= bounds.left && event.clientX <= bounds.right)
            move(id, slotAt(event.clientY));
        }
        end();
      },
      onPointerCancel: end,
      onLostPointerCapture: end,
      onClickCapture: (event: ReactMouseEvent<HTMLElement>) => {
        if (dragged.current && event.detail !== 0) {
          event.preventDefault();
          event.stopPropagation();
          dragged.current = false;
        }
      },
      onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => {
        if (!available || !event.altKey || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
        event.preventDefault();
        const index = ids.indexOf(id);
        const slot = event.key === "ArrowDown" ? index + 2 : index - 1;
        if (slot >= 0 && slot <= ids.length) move(id, slot);
      },
    }),
    row: (id: string) => ({
      "data-todo-reorder-row": "",
      "data-reordering": preview?.id === id || undefined,
      "data-drop-position":
        dropSlot === ids.indexOf(id)
          ? "before"
          : dropSlot === ids.length && ids.at(-1) === id
            ? "after"
            : undefined,
    }),
  };
}

type TodoReorder = ReturnType<typeof useTodoReorder>;

function WorkingBorder() {
  return (
    <svg className="todo-working-border" aria-hidden="true">
      <rect className="todo-working-trail" pathLength="100" />
      <rect className="todo-working-highlight" pathLength="100" />
    </svg>
  );
}

export function TodoWorkspace({
  username,
  disabled,
  refreshRevision,
  initialGroupId,
  onStatusChange,
}: {
  readonly username: string | undefined;
  readonly disabled: boolean;
  readonly refreshRevision?: number | undefined;
  /** The group to show first, such as one chosen on Home; the first group otherwise. */
  readonly initialGroupId?: string | undefined;
  readonly onStatusChange: (status: TodoWorkspaceStatus | undefined) => void;
}) {
  const [data, setData] = useState<TodoData>();
  const [saveError, setSaveError] = useState<string>();
  const [refreshError, setRefreshError] = useState<string>();
  const [refreshing, setRefreshing] = useState(true);
  const [saving, setSaving] = useState(false);
  const [selectedId, setSelectedId] = useState<string | undefined>(initialGroupId);
  const [pane, setPane] = useState<Pane>("pending");
  const [newGroup, setNewGroup] = useState("");
  const [groupMenu, setGroupMenu] = useState<TodoGroupMenuTarget>();
  const groupMenuRequest = useRef(0);
  const newGroupId = useRef<string>(undefined);
  const active = useRef(false);
  const mutating = useRef(false);
  const generation = useRef(0);
  const [mutationSettled, setMutationSettled] = useState(0);
  const history = useRef<{ undo: HistoryEntry[]; redo: HistoryEntry[] }>({ undo: [], redo: [] });
  const loaded = data !== undefined;
  useEffect(() => {
    onStatusChange({ loaded, saving, saveError, refreshing, refreshError });
  }, [loaded, saving, saveError, refreshing, refreshError, onStatusChange]);
  useEffect(() => () => onStatusChange(undefined), [onStatusChange]);
  useEffect(() => {
    history.current = { undo: [], redo: [] };
  }, [username]);
  useEffect(() => {
    if (!username || disabled) return;
    active.current = true;
    setSaving(mutating.current);
    let disposed = false;
    const refresh = async () => {
      if (mutating.current) return;
      const ticket = ++generation.current;
      setRefreshing(true);
      try {
        const result = await requestJson<{ todo: TodoData }>(
          `/api/profile/todo?username=${encodeURIComponent(username)}`,
          { method: "GET" },
        );
        if (!disposed && ticket === generation.current && !mutating.current) {
          setData((current) =>
            JSON.stringify(current) === JSON.stringify(result.todo) ? current : result.todo,
          );
          setRefreshError(undefined);
        }
      } catch (reason) {
        if (!disposed && ticket === generation.current && !mutating.current)
          setRefreshError(errorMessage(reason));
      } finally {
        if (!disposed && ticket === generation.current && !mutating.current) setRefreshing(false);
      }
    };
    void refresh();

    return () => {
      disposed = true;
      active.current = false;
    };
  }, [username, disabled, refreshRevision, mutationSettled]);

  const send = async (command: TodoCommand): Promise<TodoData | undefined> => {
    if (!username || disabled || mutating.current) return undefined;
    mutating.current = true;
    ++generation.current;
    setSaving(true);
    setSaveError(undefined);
    try {
      const result = await requestJson<{ todo: TodoData }>("/api/profile/todo", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ expectedUsername: username, command }),
      });
      if (active.current) setData(result.todo);
      return result.todo;
    } catch (reason) {
      if (active.current) setSaveError(errorMessage(reason));
      return undefined;
    } finally {
      mutating.current = false;
      if (active.current) {
        setSaving(false);
        setMutationSettled((value) => value + 1);
      }
    }
  };

  const run: Command = async (command) => {
    if (command.action === "reorder-groups") {
      const result = await send(command);
      if (!result) return false;
      if (command.ids.some((id, index) => id !== command.expected[index])) {
        const { undo } = history.current;
        undo.push({ order: true, undo: command.expected, redo: command.ids });
        if (undo.length > HISTORY_LIMIT) undo.shift();
        history.current.redo = [];
      }
      return true;
    }
    const groupId = command.action === "create-group" ? command.id : command.groupId;
    const before = data?.groups[groupId];
    const result = await send(command);
    if (!result) return false;
    const after = result.groups[groupId];
    if (!sameGroup(before, after)) {
      const { undo } = history.current;
      undo.push({ groupId, undo: todoUndoGroup(command, before, after), redo: after });
      if (undo.length > HISTORY_LIMIT) undo.shift();
      history.current.redo = [];
    }
    return true;
  };

  const step = async (direction: "undo" | "redo") => {
    const stacks = history.current;
    const entry = stacks[direction].at(-1);
    if (!entry || mutating.current) return;
    if ("order" in entry) {
      const result = await send({
        action: "reorder-groups",
        ids: entry[direction],
        expected: entry[direction === "undo" ? "redo" : "undo"],
      });
      if (!result) {
        history.current = { undo: [], redo: [] };
        return;
      }
      stacks[direction].pop();
      stacks[direction === "undo" ? "redo" : "undo"].push(entry);
      return;
    }
    const [target, expected] =
      direction === "undo" ? [entry.undo, entry.redo] : [entry.redo, entry.undo];
    const result = await send({
      action: "restore-group",
      groupId: entry.groupId,
      group: target ?? null,
      expected: expected ?? null,
    });
    if (!result) {
      // The group changed elsewhere; older steps cannot be replayed safely either.
      history.current = { undo: [], redo: [] };
      return;
    }
    stacks[direction].pop();
    stacks[direction === "undo" ? "redo" : "undo"].push(entry);
    if (target) setSelectedId(entry.groupId);
  };
  const shortcut = useRef<(event: KeyboardEvent) => void>(undefined);
  useEffect(() => {
    shortcut.current = (event) => {
      if (event.defaultPrevented || event.isComposing || event.altKey) return;
      if (!(event.ctrlKey || event.metaKey) || editsText(event.target)) return;
      const key = event.key.toLowerCase();
      const direction =
        key === "z"
          ? event.shiftKey
            ? "redo"
            : "undo"
          : key === "y" && !event.shiftKey
            ? "redo"
            : undefined;
      if (!direction || document.querySelector("dialog[open]")) return;
      event.preventDefault();
      void step(direction);
    };
  });
  useEffect(() => {
    if (!username || disabled) return;
    const onKeyDown = (event: KeyboardEvent) => shortcut.current?.(event);
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [username, disabled]);

  const groups = orderedTodoGroups(data ?? EMPTY_TODO);
  const group = groups.find((item) => item.id === selectedId) ?? groups[0];
  const unavailable = disabled || saving || data === undefined;
  const openGroupMenu = (
    item: TodoGroup,
    trigger: HTMLElement,
    view: TodoGroupMenuTarget["view"],
    point?: { x: number; y: number },
  ) => {
    if (unavailable) return;
    const rect = trigger.getBoundingClientRect();
    setGroupMenu({
      request: ++groupMenuRequest.current,
      group: item,
      trigger,
      view,
      x: point ? point.x - rect.left : 0,
      y: point ? point.y - rect.top : rect.height,
    });
  };
  const groupReorder = useTodoReorder(
    groups.map((item) => item.id),
    unavailable,
    (ids, expected) => {
      setSelectedId(group?.id);
      void run({ action: "reorder-groups", ids, expected });
    },
  );
  const createGroup = async (event: FormEvent) => {
    event.preventDefault();
    const id = (newGroupId.current ??= randomId());
    if (await run({ action: "create-group", id, name: newGroup })) {
      newGroupId.current = undefined;
      setNewGroup("");
      setSelectedId(id);
      setPane("pending");
    }
  };

  const heading = (
    <header className="todo-heading">
      <h1>To-Do</h1>
      {disabled && <span role="status">Read only</span>}
    </header>
  );
  const error = saveError ?? refreshError;
  return (
    <section className="page-workspace todo-workspace" aria-label="Personal To-Do">
      {!username || disabled ? heading : null}
      {error && (
        <p className="todo-error" role="alert">
          {error}
        </p>
      )}
      {!username || disabled ? (
        <p>Sign in to an editable notebook to access your personal tasks.</p>
      ) : (
        <div className="todo-layout">
          {heading}
          <aside className="todo-groups" aria-label="Task groups">
            <h2>Groups</h2>
            <div className="todo-group-list" ref={groupReorder.list}>
              {groups.map((item) => (
                <button
                  key={item.id}
                  className={`todo-group${group?.id === item.id ? " is-active" : ""}`}
                  {...groupReorder.row(item.id)}
                  {...groupReorder.handle(item.id)}
                  title={
                    groupReorder.available
                      ? "Drag to reorder or press Alt+Up/Down. Right-click for group actions."
                      : "Right-click for group actions."
                  }
                  aria-current={group?.id === item.id ? "true" : undefined}
                  aria-haspopup="true"
                  onContextMenu={(event) => {
                    event.preventDefault();
                    openGroupMenu(
                      item,
                      event.currentTarget,
                      "actions",
                      event.clientX || event.clientY
                        ? { x: event.clientX, y: event.clientY }
                        : undefined,
                    );
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
                      event.preventDefault();
                      openGroupMenu(item, event.currentTarget, "actions");
                    } else groupReorder.handle(item.id).onKeyDown(event);
                  }}
                  onClick={() => {
                    setSelectedId(item.id);
                    setPane("pending");
                  }}
                >
                  <span className="todo-group-grip" aria-hidden="true">
                    {icon(GRIP)}
                  </span>
                  {todoGroupIcon(item.icon) && (
                    <NotebookIconGlyph
                      className="todo-group-icon"
                      icon={todoGroupIcon(item.icon)!}
                    />
                  )}
                  <span className="todo-group-name">{item.name}</span>
                  <span className="todo-count todo-badge">
                    {
                      Object.values(item.tasks).filter((task) => todoStatus(task) === "pending")
                        .length
                    }
                  </span>
                </button>
              ))}
            </div>
            <form className="todo-group-create" onSubmit={(event) => void createGroup(event)}>
              <input
                aria-label="New group name"
                placeholder="New group"
                maxLength={120}
                value={newGroup}
                onChange={(event) => setNewGroup(event.target.value)}
                disabled={unavailable}
                required
              />
              <button
                type="submit"
                disabled={unavailable || !newGroup.trim()}
                aria-label="Add group"
                title="Add group"
              >
                {icon(PLUS)}
              </button>
            </form>
          </aside>
          {group ? (
            <TodoGroupView
              key={group.id}
              group={group}
              pane={pane}
              setPane={setPane}
              disabled={unavailable}
              run={run}
              openLabels={(trigger) => openGroupMenu(group, trigger, "labels")}
            />
          ) : (
            <div className="todo-empty">
              {data === undefined ? "Loading tasks…" : "Create a group to get started."}
            </div>
          )}
          {groupMenu && (
            <TodoGroupMenu
              key={groupMenu.request}
              target={groupMenu}
              groups={groups}
              disabled={unavailable}
              run={run}
              onClose={() => setGroupMenu(undefined)}
            />
          )}
        </div>
      )}
    </section>
  );
}

function TodoGroupView({
  group,
  pane,
  setPane,
  disabled,
  run,
  openLabels,
}: {
  readonly group: TodoGroup;
  readonly pane: Pane;
  readonly setPane: (pane: Pane) => void;
  readonly disabled: boolean;
  readonly run: Command;
  readonly openLabels: (trigger: HTMLElement) => void;
}) {
  const pending = orderedTodoTasks(group, "pending");
  const done = orderedTodoTasks(group, "done");
  const archived = Object.values(group.tasks).filter((task) => todoStatus(task) === "archived");
  const pendingReorder = useTodoReorder(
    pending.map((task) => task.id),
    disabled || pane !== "pending",
    (ids, expected) =>
      void run({ action: "reorder-tasks", groupId: group.id, status: "pending", ids, expected }),
  );
  const doneReorder = useTodoReorder(
    done.map((task) => task.id),
    disabled || pane !== "done",
    (ids, expected) =>
      void run({ action: "reorder-tasks", groupId: group.id, status: "done", ids, expected }),
  );
  const [settings, setSettings] = useState(false);
  /** Remounts the settings form on each opening so it shows the group's current values. */
  const [settingsKey, setSettingsKey] = useState(0);
  const settingsMenu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!settings) return;
    const dismiss = (event: Event) =>
      dismissAnimatedMenuFromInteraction(settingsMenu.current, event.target);
    const escape = (event: KeyboardEvent) => {
      if (!event.defaultPrevented) closeAnimatedMenuOnEscape(settingsMenu.current, event);
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
      document.removeEventListener("keydown", escape);
    };
  }, [settings]);
  const newTaskId = useRef<string>(undefined);
  const pendingHeading = useRef<HTMLHeadingElement>(null);
  const doneHeading = useRef<HTMLHeadingElement>(null);
  const previousPane = useRef(pane);
  useEffect(() => {
    if (previousPane.current === pane) return;
    previousPane.current = pane;
    (pane === "pending" ? pendingHeading : doneHeading).current?.focus({ preventScroll: true });
  }, [pane]);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [search, setSearch] = useState("");
  const selectedDone = done.filter((task) => selected.has(task.id));
  const clear = async (ids: readonly string[]) => {
    if (await run({ action: "clear", groupId: group.id, ids })) setSelected(new Set());
  };
  const toggleSelection = (id: string) =>
    setSelected((before) => {
      const next = new Set(before);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const query = search.toLocaleLowerCase();
  const batches = todoArchiveBatches(group)
    .map((batch) => ({
      ...batch,
      allIds: batch.tasks.map((task) => task.id),
      tasks: batch.tasks.filter((task) =>
        `${task.title} ${task.description}`.toLocaleLowerCase().includes(query),
      ),
    }))
    .filter((batch) => batch.tasks.length > 0);

  return (
    <div className="todo-group-view">
      <div className="todo-group-heading">
        <button
          className="todo-button todo-button--quiet"
          disabled={disabled}
          onClick={(event) => openLabels(event.currentTarget)}
          aria-haspopup="true"
        >
          {icon("M2.5 7.5v-5h5l6 6-5 5zM5.5 5.5h.1")}
          <span>Manage labels</span>
        </button>
        <details
          ref={settingsMenu}
          className="todo-settings-menu"
          onToggle={(event) => {
            setSettings(event.currentTarget.open);
            prepareAnimatedMenu(event.currentTarget);
          }}
          onAnimationEnd={(event) => {
            finishAnimatedMenu(event.currentTarget, event.animationName, event.target);
            if (event.animationName === ANIMATED_MENU_CLOSE && !event.currentTarget.open)
              setSettings(false);
          }}
        >
          <summary
            className="todo-button todo-button--quiet"
            title="Rename this group or set when done tasks are archived"
            onClick={(event) => {
              if (!event.currentTarget.parentElement?.hasAttribute("open"))
                setSettingsKey((key) => key + 1);
              prepareAnimatedMenuFromSummary(event.currentTarget, event);
            }}
          >
            {icon(GEAR)}
            <span>Group settings</span>
          </summary>
          <div
            className="todo-settings-panel"
            data-animated-menu
            role="group"
            aria-label="Group settings"
          >
            {/* Always rendered, so the opening animation measures the full panel. */}
            <GroupSettings
              key={settingsKey}
              group={group}
              disabled={disabled}
              run={run}
              close={() => {
                if (settingsMenu.current) closeAnimatedMenu(settingsMenu.current);
              }}
            />
          </div>
        </details>
      </div>
      <div className={`todo-split${pane === "pending" ? "" : " is-done"}`}>
        <div className="todo-side todo-side--pending">
          <button
            className="todo-rail"
            aria-label={`Show pending (${pending.length})`}
            hidden={pane === "pending"}
            onClick={() => setPane("pending")}
          >
            <span>Pending</span>
            <span>{pending.length}</span>
          </button>
          <div className="todo-pane" inert={pane !== "pending"} aria-hidden={pane !== "pending"}>
            <div className="todo-pane-heading">
              <h3 ref={pendingHeading} tabIndex={-1}>
                Pending <span className="todo-count todo-badge">{pending.length}</span>
              </h3>
            </div>
            <TaskForm
              key="new"
              disabled={disabled}
              labels={group.labels ?? []}
              submitLabel="Add task"
              onSubmit={async (title, description, labelIds) => {
                const id = (newTaskId.current ??= randomId());
                const saved = await run({
                  action: "create-task",
                  groupId: group.id,
                  id,
                  title,
                  description,
                  labelIds,
                });
                if (saved) newTaskId.current = undefined;
                return saved;
              }}
            />
            <div className="todo-task-list" ref={pendingReorder.list}>
              {pending.map((task) => (
                <TaskRow
                  key={task.id}
                  task={task}
                  groupId={group.id}
                  labels={group.labels ?? []}
                  disabled={disabled}
                  run={run}
                  reorder={pendingReorder}
                />
              ))}
            </div>
            {pending.length === 0 && <p className="todo-muted">No pending tasks.</p>}
          </div>
        </div>
        <div className="todo-side todo-side--done">
          <button
            className="todo-rail"
            aria-label={`Show done (${done.length})`}
            hidden={pane !== "pending"}
            onClick={() => setPane("done")}
          >
            <span>Done</span>
            <span>{done.length}</span>
          </button>
          <div className="todo-pane" inert={pane === "pending"} aria-hidden={pane === "pending"}>
            <div className="todo-pane-heading">
              <h3 ref={doneHeading} tabIndex={-1}>
                {pane === "archive" ? "Archive" : "Done"}{" "}
                <span className="todo-count todo-badge">
                  {pane === "archive" ? archived.length : done.length}
                </span>
              </h3>
              {pane === "archive" ? (
                <button
                  className="todo-icon-button"
                  aria-label="Back to Done"
                  title="Back to Done"
                  onClick={() => setPane("done")}
                >
                  {icon(BACK)}
                </button>
              ) : (
                <button
                  className="todo-icon-button"
                  aria-label={`View archive (${archived.length})`}
                  title={`View archive (${archived.length} ${archived.length === 1 ? "task" : "tasks"})`}
                  onClick={() => setPane("archive")}
                >
                  {icon(ARCHIVE)}
                  {archived.length > 0 && (
                    <span className="todo-icon-count" aria-hidden="true">
                      {archived.length}
                    </span>
                  )}
                </button>
              )}
            </div>
            {pane === "archive" ? (
              <>
                <input
                  className="todo-search"
                  type="search"
                  placeholder="Search archive"
                  aria-label="Search archive"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
                {batches.map((batch) => (
                  <section
                    className="todo-archive-batch"
                    key={batch.key}
                    aria-label={`Archive batch ${batch.label}`}
                  >
                    <header className="todo-archive-batch-heading">
                      <h4>{batch.label}</h4>
                      <button
                        type="button"
                        className="todo-button todo-button--quiet todo-unarchive"
                        disabled={disabled}
                        aria-label={`Unarchive ${batch.label}`}
                        title={`Move ${
                          batch.allIds.length === 1
                            ? "this task"
                            : `all ${batch.allIds.length} tasks`
                        } in this batch back to Done`}
                        onClick={() =>
                          void run({ action: "unarchive", groupId: group.id, ids: batch.allIds })
                        }
                      >
                        {icon(UNARCHIVE)}
                        <span>Unarchive</span>
                      </button>
                      <span className="todo-muted">
                        {batch.tasks.length} {batch.tasks.length === 1 ? "task" : "tasks"} ·{" "}
                        {batch.reason === "scheduled" ? "auto-archived" : "archived"}{" "}
                        {(group.archiveNaming ?? "date") === "date"
                          ? ""
                          : new Date(batch.at).toLocaleString(undefined, {
                              dateStyle: "medium",
                              timeStyle: "short",
                            })}
                      </span>
                    </header>
                    {batch.tasks.map((task) => (
                      <TaskRow
                        key={task.id}
                        task={task}
                        groupId={group.id}
                        labels={group.labels ?? []}
                        disabled={disabled}
                        run={run}
                      />
                    ))}
                  </section>
                ))}
                {batches.length === 0 && (
                  <p className="todo-muted">
                    {search ? "No matching archived tasks." : "No archived tasks yet."}
                  </p>
                )}
              </>
            ) : (
              <>
                <div className="todo-archive-actions">
                  <button
                    className="todo-button"
                    disabled={disabled || !done.length}
                    onClick={() => void clear(done.map((task) => task.id))}
                  >
                    {icon(ARCHIVE)}
                    <span>Archive all done</span>
                  </button>
                  <button
                    className="todo-button"
                    disabled={disabled || !selectedDone.length}
                    onClick={() => void clear(selectedDone.map((task) => task.id))}
                  >
                    {icon(ARCHIVE)}
                    <span>Archive selected ({selectedDone.length})</span>
                  </button>
                  {group.schedule && (
                    <span className="todo-muted">
                      Auto-archives {group.schedule.frequency} at {group.schedule.time}
                    </span>
                  )}
                </div>
                <div className="todo-task-list" ref={doneReorder.list}>
                  {done.map((task) => (
                    <TaskRow
                      key={task.id}
                      task={task}
                      groupId={group.id}
                      labels={group.labels ?? []}
                      disabled={disabled}
                      run={run}
                      selected={selected.has(task.id)}
                      reorder={doneReorder}
                      toggleSelection={() => toggleSelection(task.id)}
                    />
                  ))}
                </div>
                {done.length === 0 && <p className="todo-muted">No done tasks.</p>}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function TaskForm({
  task,
  labels = [],
  disabled,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  readonly task?: TodoTask;
  readonly labels?: readonly TodoLabel[];
  readonly disabled: boolean;
  readonly submitLabel: string;
  readonly onSubmit: (
    title: string,
    description: string,
    labelIds: readonly string[],
  ) => Promise<boolean>;
  readonly onCancel?: () => void;
}) {
  const [title, setTitle] = useState(task?.title ?? "");
  const [description, setDescription] = useState(task?.description ?? "");
  const [showDescription, setShowDescription] = useState(!!task?.description);
  const [showLabels, setShowLabels] = useState(false);
  const [labelIds, setLabelIds] = useState<readonly string[]>([]);
  const titleInput = useRef<HTMLInputElement>(null);
  const focusAfterSubmit = useRef(false);
  useEffect(() => {
    if (disabled || !focusAfterSubmit.current) return;
    focusAfterSubmit.current = false;
    const input = titleInput.current;
    if (document.activeElement === document.body || input?.form?.contains(document.activeElement)) {
      input?.focus({ preventScroll: true });
    }
  }, [disabled, title]);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (
      !title.trim() ||
      !(await onSubmit(
        title,
        description,
        labelIds.filter((id) => labels.some((label) => label.id === id)),
      ))
    )
      return;
    if (!task) {
      focusAfterSubmit.current = true;
      setTitle("");
      setDescription("");
      setShowDescription(false);
      setLabelIds([]);
      setShowLabels(false);
    }
  };
  return (
    <form
      className={`todo-task-form${task ? "" : " todo-composer"}`}
      onSubmit={(event) => void submit(event)}
    >
      <div className="todo-form-line">
        {!task && <span className="todo-composer-mark">{icon(PLUS)}</span>}
        <input
          ref={titleInput}
          className="todo-title-input"
          aria-label={task ? "Edit task title" : "New task title"}
          placeholder={task ? "Task title" : "Add a task…"}
          maxLength={500}
          required
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          disabled={disabled}
        />
        <button
          type="button"
          className="todo-button todo-button--quiet"
          aria-expanded={showDescription}
          onClick={() => setShowDescription(!showDescription)}
        >
          {icon(NOTES)}
          <span>Description</span>
        </button>
        {!task && labels.length > 0 && (
          <button
            type="button"
            className="todo-button todo-button--quiet"
            disabled={disabled}
            aria-expanded={showLabels}
            onClick={() => setShowLabels(!showLabels)}
          >
            Labels{labelIds.length ? ` (${labelIds.length})` : ""}
          </button>
        )}
        <button
          className="todo-button todo-button--primary"
          type="submit"
          disabled={disabled || !title.trim()}
        >
          {!task && icon(PLUS)}
          <span>{submitLabel}</span>
        </button>
        {onCancel && (
          <button className="todo-button" type="button" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
      {showLabels && labels.length > 0 && (
        <LabelChoices
          labels={labels}
          selected={labelIds}
          disabled={disabled}
          onChange={setLabelIds}
        />
      )}
      {showDescription && (
        <TagTokenTextarea
          className="todo-description-input"
          aria-label="Task description"
          placeholder="Add details, links, or notes (optional). Type {{tag: to link a source tag."
          rows={3}
          maxLength={20000}
          value={description}
          onValueChange={setDescription}
          requirePageKey
          disabled={disabled}
        />
      )}
    </form>
  );
}

function LabelChoices({
  labels,
  selected,
  disabled,
  onChange,
}: {
  readonly labels: readonly TodoLabel[];
  readonly selected: readonly string[];
  readonly disabled: boolean;
  readonly onChange: (ids: readonly string[]) => void;
}) {
  return (
    <div className="todo-label-choices" role="group" aria-label="Task labels">
      {labels.map((label) => (
        <label key={label.id}>
          <input
            type="checkbox"
            aria-label={`${label.name} ${label.color}`}
            disabled={disabled}
            checked={selected.includes(label.id)}
            onChange={(event) =>
              onChange(
                event.target.checked
                  ? [...selected, label.id]
                  : selected.filter((id) => id !== label.id),
              )
            }
          />
          <TodoLabelChip label={label} />
        </label>
      ))}
    </div>
  );
}

function TaskRow({
  task,
  groupId,
  labels,
  disabled,
  run,
  selected,
  toggleSelection,
  reorder,
}: {
  readonly task: TodoTask;
  readonly groupId: string;
  readonly labels: readonly TodoLabel[];
  readonly disabled: boolean;
  readonly run: Command;
  readonly selected?: boolean;
  readonly toggleSelection?: () => void;
  readonly reorder?: TodoReorder;
}) {
  const [editing, setEditing] = useState(false);
  const [history, setHistory] = useState(false);
  const [showLabels, setShowLabels] = useState(false);
  const taskLabels = labels.filter((label) => task.labelIds?.includes(label.id));
  const status = todoStatus(task);
  return (
    <article
      {...reorder?.row(task.id)}
      className={`todo-task todo-task--${status}${task.attention ? " needs-attention" : ""}${
        task.working && status === "pending" ? " is-working" : ""
      }${selected ? " is-selected" : ""}`}
    >
      {task.working && status === "pending" && <WorkingBorder />}
      <div className="todo-task-line">
        {reorder && (
          <button
            type="button"
            className="todo-icon-button todo-task-grip"
            aria-label={`Reorder ${task.title}`}
            title="Drag to reorder or press Alt+Up/Down"
            disabled={!reorder.available}
            {...reorder.handle(task.id)}
          >
            {icon(GRIP)}
          </button>
        )}
        {toggleSelection && (
          <input
            type="checkbox"
            aria-label={`Select ${task.title} to archive`}
            checked={selected}
            onChange={toggleSelection}
          />
        )}
        <button
          type="button"
          className="todo-task-status"
          title={status === "pending" ? "Mark done" : "Reopen task"}
          aria-label={`${status === "pending" ? "Mark done" : "Reopen"}: ${task.title}`}
          disabled={disabled}
          onClick={() =>
            void run({
              action: "status",
              groupId,
              id: task.id,
              status: status === "pending" ? "done" : "pending",
            })
          }
        >
          <span className="todo-check">{status !== "pending" && icon(CHECK)}</span>
        </button>
        <div className="todo-task-copy">
          <div className="todo-task-title">
            <h4>{task.title}</h4>
            {taskLabels.map((label) => (
              <TodoLabelChip key={label.id} label={label} />
            ))}
          </div>
          {task.description && (
            <p>
              <TagTokenText text={task.description} />
            </p>
          )}
        </div>
        {labels.length > 0 && (
          <button
            className="todo-button todo-button--quiet"
            aria-label={`Labels: ${task.title}`}
            aria-expanded={showLabels}
            disabled={disabled}
            onClick={() => setShowLabels(!showLabels)}
          >
            Labels
          </button>
        )}
        {status === "pending" && (
          <button
            className="todo-working"
            aria-label={`Working on: ${task.title}`}
            aria-pressed={!!task.working}
            disabled={disabled}
            title={task.working ? "Stop working on this" : "Working on this"}
            onClick={() =>
              void run({ action: "working", groupId, id: task.id, working: !task.working })
            }
          >
            {icon(SPARKLE)}
          </button>
        )}
        <button
          className="todo-attention"
          aria-label={`Needs attention: ${task.title}`}
          aria-pressed={task.attention}
          disabled={disabled}
          title={task.attention ? "Clear needs attention" : "Needs attention"}
          onClick={() =>
            void run({ action: "attention", groupId, id: task.id, attention: !task.attention })
          }
        >
          {icon(FLAG)}
        </button>
        <button
          className="todo-button todo-button--quiet"
          disabled={disabled}
          onClick={() => setEditing(!editing)}
          aria-expanded={editing}
        >
          Edit
        </button>
        <button
          className="todo-button todo-button--quiet"
          onClick={() => setHistory(!history)}
          aria-expanded={history}
        >
          History
        </button>
      </div>
      {showLabels && labels.length > 0 && (
        <LabelChoices
          labels={labels}
          selected={task.labelIds ?? []}
          disabled={disabled}
          onChange={(labelIds) =>
            void run({ action: "task-labels", groupId, id: task.id, labelIds })
          }
        />
      )}
      {editing && (
        <TaskForm
          task={task}
          disabled={disabled}
          submitLabel="Save"
          onCancel={() => setEditing(false)}
          onSubmit={async (title, description) => {
            const saved = await run({
              action: "edit-task",
              groupId,
              id: task.id,
              title,
              description,
            });
            if (saved) setEditing(false);
            return saved;
          }}
        />
      )}
      {history && (
        <ol className="todo-history">
          <li>Created {dateTime(task.createdAt)}</li>
          {task.history.map((event, index) => (
            <li key={index}>
              {event.kind === "done"
                ? "Marked done"
                : event.kind === "cleared"
                  ? event.reason === "scheduled"
                    ? "Archived automatically"
                    : "Archived manually"
                  : event.kind === "unarchived"
                    ? "Unarchived"
                    : "Reopened"}{" "}
              {dateTime(event.at)}
            </li>
          ))}
        </ol>
      )}
    </article>
  );
}

function GroupSettings({
  group,
  disabled,
  run,
  close,
}: {
  readonly group: TodoGroup;
  readonly disabled: boolean;
  readonly run: Command;
  readonly close: () => void;
}) {
  const [name, setName] = useState(group.name);
  const [frequency, setFrequency] = useState<TodoSchedule["frequency"] | "off">(
    group.schedule?.frequency ?? "off",
  );
  const [time, setTime] = useState(group.schedule?.time ?? "00:00");
  const [day, setDay] = useState(group.schedule?.day ?? 1);
  const [timezone, setTimezone] = useState(
    group.schedule?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
  );
  const [naming, setNaming] = useState<TodoArchiveNaming>(group.archiveNaming ?? "date");
  const save = async (event: FormEvent) => {
    event.preventDefault();
    const schedule: TodoSchedule | null =
      frequency === "off"
        ? null
        : { frequency, time, day: frequency === "daily" ? 0 : day, timezone };
    if (
      name.trim() !== group.name &&
      !(await run({ action: "rename-group", groupId: group.id, name }))
    )
      return;
    const existing = group.schedule;
    if (
      (schedule === null && existing !== undefined) ||
      (schedule !== null &&
        (!existing ||
          existing.frequency !== schedule.frequency ||
          existing.time !== schedule.time ||
          existing.day !== schedule.day ||
          existing.timezone !== schedule.timezone))
    ) {
      if (!(await run({ action: "schedule", groupId: group.id, schedule }))) return;
    }
    if (
      naming !== (group.archiveNaming ?? "date") &&
      !(await run({ action: "archive-naming", groupId: group.id, naming }))
    )
      return;
    close();
  };
  return (
    <form className="todo-settings" onSubmit={(event) => void save(event)}>
      <label className="todo-settings-wide">
        Group name
        <input
          required
          maxLength={120}
          value={name}
          onChange={(event) => setName(event.target.value)}
          disabled={disabled}
        />
      </label>
      <label className="todo-settings-wide">
        Auto-archive done tasks
        <Dropdown
          ariaLabel="Auto-clear frequency"
          value={frequency}
          disabled={disabled}
          options={[
            { value: "off", label: "Never" },
            { value: "daily", label: "Daily" },
            { value: "weekly", label: "Weekly" },
            { value: "monthly", label: "Monthly" },
          ]}
          onChange={(value) => {
            setFrequency(value);
            setDay(1);
          }}
        />
      </label>
      {frequency !== "off" && (
        <>
          {frequency === "weekly" && (
            <label>
              Weekday
              <Dropdown
                ariaLabel="Weekday"
                value={String(day)}
                disabled={disabled}
                options={[
                  "Sunday",
                  "Monday",
                  "Tuesday",
                  "Wednesday",
                  "Thursday",
                  "Friday",
                  "Saturday",
                ].map((label, index) => ({ value: String(index), label }))}
                onChange={(value) => setDay(Number(value))}
              />
            </label>
          )}
          {frequency === "monthly" && (
            <label>
              Day of month
              <input
                type="number"
                min={1}
                max={31}
                required
                value={day}
                onChange={(event) => setDay(Number(event.target.value))}
                disabled={disabled}
              />
            </label>
          )}
          <label>
            Time
            <input
              type="time"
              value={time}
              required
              onChange={(event) => setTime(event.target.value)}
              disabled={disabled}
            />
          </label>
          <label className="todo-settings-wide">
            Timezone
            <input
              value={timezone}
              required
              onChange={(event) => setTimezone(event.target.value)}
              disabled={disabled}
            />
          </label>
        </>
      )}
      <label className="todo-settings-wide">
        Name archive batches by
        <Dropdown
          ariaLabel="Archive batch naming"
          value={naming}
          disabled={disabled}
          options={[
            { value: "date", label: "Date and time" },
            { value: "week", label: "Week number" },
            { value: "month", label: "Month" },
            { value: "count", label: "Batch number" },
          ]}
          onChange={setNaming}
        />
      </label>
      <div className="todo-form-line">
        <button
          type="submit"
          className="todo-button todo-button--primary"
          disabled={disabled || !name.trim()}
        >
          Save settings
        </button>
        <button type="button" className="todo-button" onClick={close}>
          Cancel
        </button>
      </div>
    </form>
  );
}
