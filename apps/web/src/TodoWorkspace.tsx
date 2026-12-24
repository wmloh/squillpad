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
  prefersReducedMotion,
  randomId,
  TagTokenText,
  TagTokenTextarea,
  useEscapeLayer,
} from "@squillpad/ui";
import { errorMessage, requestJson } from "./host-api";
import type { TodoFocusRequest, TodoWorkspaceStatus } from "./app-types";
import { onDeadline } from "./deadline";
import {
  TodoGroupMenu,
  TodoLabelChip,
  todoGroupIcon,
  type TodoGroupMenuTarget,
} from "./TodoGroupMenu";
import { NotebookIconGlyph } from "./notebook-icons";
import { formatDue, fromLocalInput } from "./todo-due";
import { DueInput } from "./TodoDueForm";
import {
  ARCHIVE,
  BACK,
  CHECK,
  CLOCK,
  FLAG,
  GEAR,
  GRIP,
  NOTES,
  PLUS,
  SPARKLE,
  UNARCHIVE,
  todoIcon,
} from "./todo-icons";
import { TodoLabelToggles, TodoTaskMenu, type TodoTaskMenuTarget } from "./TodoTaskMenu";

type Command = (command: TodoCommand) => Promise<boolean>;
type OpenTaskMenu = (target: Omit<TodoTaskMenuTarget, "request">) => void;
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

interface QueuedCommand {
  readonly command: TodoCommand;
  readonly settle: (saved: boolean) => void;
}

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

/** Drifting light inside the card, and two comets chasing each other around its edge. */
function WorkingMotion() {
  return (
    <>
      <span className="todo-working-aura" aria-hidden="true" />
      <svg className="todo-working-border" aria-hidden="true">
        {["lead", "chase"].map((comet) => (
          <g key={comet} className={`todo-comet todo-comet--${comet}`}>
            {["glow", "tail", "body", "head"].map((part) => (
              <rect key={part} className={`todo-comet-${part}`} pathLength="100" />
            ))}
          </g>
        ))}
      </svg>
    </>
  );
}

export function TodoWorkspace({
  username,
  disabled,
  refreshRevision,
  initialGroupId,
  focusRequest,
  onFocusRequestHandled,
  onStatusChange,
}: {
  readonly username: string | undefined;
  readonly disabled: boolean;
  readonly refreshRevision?: number | undefined;
  /** The group to show first, such as one chosen on Home; the first group otherwise. */
  readonly initialGroupId?: string | undefined;
  readonly focusRequest?: TodoFocusRequest | undefined;
  readonly onFocusRequestHandled: () => void;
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
  useEffect(() => {
    if (focusRequest === undefined) return;
    setSelectedId(focusRequest.groupId);
    setPane("pending");
  }, [focusRequest]);
  const [groupMenu, setGroupMenu] = useState<TodoGroupMenuTarget>();
  const [taskMenu, setTaskMenu] = useState<TodoTaskMenuTarget>();
  const menuRequest = useRef(0);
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

  /** Commands from surfaces that stay usable during a save, sent in order once it finishes. */
  const [queue, setQueue] = useState<readonly QueuedCommand[]>([]);
  const draining = useRef(false);
  const enqueue: Command = (command) =>
    new Promise((settle) => setQueue((current) => [...current, { command, settle }]));
  useEffect(() => {
    const next = queue[0];
    if (!next || draining.current || !username || disabled || saving || !data) return;
    draining.current = true;
    void run(next.command).then((saved) => {
      draining.current = false;
      setQueue((current) => current.slice(1));
      next.settle(saved);
    });
  });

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
      request: ++menuRequest.current,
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
                    {todoIcon(GRIP)}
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
                {todoIcon(PLUS)}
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
              enqueue={enqueue}
              openLabels={(trigger) => openGroupMenu(group, trigger, "labels")}
              openTaskMenu={(target) => setTaskMenu({ ...target, request: ++menuRequest.current })}
              focusTaskId={focusRequest?.groupId === group.id ? focusRequest.taskId : undefined}
              onTaskFocused={onFocusRequestHandled}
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
          {taskMenu && (
            <TodoTaskMenu
              key={taskMenu.request}
              target={taskMenu}
              group={groups.find((item) => item.id === taskMenu.groupId)}
              queued={queue.map((item) => item.command)}
              run={enqueue}
              onClose={() => setTaskMenu(undefined)}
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
  enqueue,
  openLabels,
  openTaskMenu,
  focusTaskId,
  onTaskFocused,
}: {
  readonly group: TodoGroup;
  readonly pane: Pane;
  readonly setPane: (pane: Pane) => void;
  readonly disabled: boolean;
  readonly run: Command;
  readonly enqueue: Command;
  readonly openLabels: (trigger: HTMLElement) => void;
  readonly openTaskMenu: OpenTaskMenu;
  readonly focusTaskId: string | undefined;
  readonly onTaskFocused: () => void;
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
          {todoIcon("M2.5 7.5v-5h5l6 6-5 5zM5.5 5.5h.1")}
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
            {todoIcon(GEAR)}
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
            <TaskComposer
              disabled={disabled}
              labels={group.labels ?? []}
              submitLabel="Add task"
              onSubmit={async (title, description, labelIds, dueAt) => {
                const id = (newTaskId.current ??= randomId());
                const saved = await run({
                  action: "create-task",
                  groupId: group.id,
                  id,
                  title,
                  description,
                  labelIds,
                  ...(dueAt !== undefined && { dueAt }),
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
                  enqueue={enqueue}
                  openMenu={openTaskMenu}
                  reorder={pendingReorder}
                  onFocused={task.id === focusTaskId ? onTaskFocused : undefined}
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
                  {todoIcon(BACK)}
                </button>
              ) : (
                <button
                  className="todo-icon-button"
                  aria-label={`View archive (${archived.length})`}
                  title={`View archive (${archived.length} ${archived.length === 1 ? "task" : "tasks"})`}
                  onClick={() => setPane("archive")}
                >
                  {todoIcon(ARCHIVE)}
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
                        {todoIcon(UNARCHIVE)}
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
                        enqueue={enqueue}
                        openMenu={openTaskMenu}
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
                    {todoIcon(ARCHIVE)}
                    <span>Archive all done</span>
                  </button>
                  <button
                    className="todo-button"
                    disabled={disabled || !selectedDone.length}
                    onClick={() => void clear(selectedDone.map((task) => task.id))}
                  >
                    {todoIcon(ARCHIVE)}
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
                      enqueue={enqueue}
                      openMenu={openTaskMenu}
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

function TaskComposer({
  labels = [],
  disabled,
  submitLabel,
  onSubmit,
}: {
  readonly labels?: readonly TodoLabel[];
  readonly disabled: boolean;
  readonly submitLabel: string;
  readonly onSubmit: (
    title: string,
    description: string,
    labelIds: readonly string[],
    dueAt: string | undefined,
  ) => Promise<boolean>;
}) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [showDescription, setShowDescription] = useState(false);
  const [showLabels, setShowLabels] = useState(false);
  const [labelIds, setLabelIds] = useState<readonly string[]>([]);
  const [showDue, setShowDue] = useState(false);
  const [due, setDue] = useState("");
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
        showDue ? fromLocalInput(due) : undefined,
      ))
    )
      return;
    focusAfterSubmit.current = true;
    setTitle("");
    setDescription("");
    setShowDescription(false);
    setLabelIds([]);
    setShowLabels(false);
    setDue("");
    setShowDue(false);
  };
  return (
    <form className="todo-task-form todo-composer" onSubmit={(event) => void submit(event)}>
      <div className="todo-form-line">
        <span className="todo-composer-mark">{todoIcon(PLUS)}</span>
        <input
          ref={titleInput}
          className="todo-title-input"
          aria-label="New task title"
          placeholder="Add a task…"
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
          {todoIcon(NOTES)}
          <span>Description</span>
        </button>
        <button
          type="button"
          className="todo-button todo-button--quiet"
          aria-expanded={showDue}
          onClick={() => setShowDue(!showDue)}
        >
          {todoIcon(CLOCK)}
          <span>Due date</span>
        </button>
        {labels.length > 0 && (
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
          {todoIcon(PLUS)}
          <span>{submitLabel}</span>
        </button>
      </div>
      {showDue && (
        <div className="todo-composer-due">
          <DueInput disabled={disabled} value={due} onValueChange={setDue} />
        </div>
      )}
      {showLabels && labels.length > 0 && (
        <div className="todo-composer-labels" role="group" aria-label="Task labels">
          <TodoLabelToggles labels={labels} selected={labelIds} onChange={setLabelIds} />
        </div>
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

/** A pending task's due time, marked once it passes; opens the form that changes it. */
function DueChip({
  task,
  disabled,
  onClick,
}: {
  readonly task: TodoTask & { readonly dueAt: string };
  readonly disabled: boolean;
  readonly onClick: (chip: HTMLElement) => void;
}) {
  const { dueAt, remindAt } = task;
  const [now, setNow] = useState(() => Date.now());
  const overdue = Date.parse(dueAt) <= now;
  useEffect(() => {
    if (overdue) return;
    return onDeadline(Date.parse(dueAt), () => setNow(Date.now()));
  }, [dueAt, overdue]);
  const snoozed = remindAt !== undefined && remindAt !== dueAt;
  return (
    <button
      type="button"
      className={`todo-due-chip${overdue ? " is-overdue" : ""}`}
      disabled={disabled}
      aria-label={`${overdue ? "Overdue" : "Due"} ${formatDue(dueAt)}: ${task.title}`}
      title={snoozed ? `Reminder snoozed until ${formatDue(remindAt)}` : "Change due date"}
      onClick={(event) => onClick(event.currentTarget)}
    >
      {todoIcon(CLOCK)}
      <span>{formatDue(dueAt)}</span>
    </button>
  );
}

function TaskRow({
  task,
  groupId,
  labels,
  disabled,
  run,
  enqueue,
  openMenu,
  selected,
  toggleSelection,
  reorder,
  onFocused,
}: {
  readonly task: TodoTask;
  readonly groupId: string;
  readonly labels: readonly TodoLabel[];
  readonly disabled: boolean;
  readonly run: Command;
  readonly enqueue: Command;
  readonly openMenu: OpenTaskMenu;
  readonly selected?: boolean;
  readonly toggleSelection?: () => void;
  readonly reorder?: TodoReorder;
  /** Set to bring this task into view and focus it; called once that is done. */
  readonly onFocused?: (() => void) | undefined;
}) {
  const row = useRef<HTMLElement>(null);
  useEffect(() => {
    if (onFocused === undefined) return;
    // The next frame runs after a pane switch has moved focus to its heading.
    const frame = requestAnimationFrame(() => {
      row.current?.scrollIntoView({ block: "center" });
      row.current?.focus({ preventScroll: true });
      if (!prefersReducedMotion())
        row.current?.animate(
          [{ boxShadow: "0 0 0 4px var(--app-accent)" }, { boxShadow: "0 0 0 4px transparent" }],
          { duration: 1600, easing: "ease-out" },
        );
      onFocused();
    });
    return () => cancelAnimationFrame(frame);
  }, [onFocused]);
  const [editing, setEditing] = useState<EditField>();
  const taskLabels = labels.filter((label) => task.labelIds?.includes(label.id));
  const status = todoStatus(task);
  const showMenu = (point?: { x: number; y: number }, view?: TodoTaskMenuTarget["view"]) => {
    const trigger = row.current;
    if (!trigger) return;
    const active = document.activeElement;
    openMenu({
      groupId,
      task,
      trigger,
      x: point?.x ?? 48,
      y: point?.y ?? 40,
      focus: active instanceof HTMLElement && trigger.contains(active) ? active : trigger,
      onEdit: () => setEditing("title"),
      ...(view && { view }),
    });
  };
  return (
    <article
      ref={row}
      tabIndex={-1}
      onDoubleClick={(event) => {
        const target = event.target as Element;
        if (disabled || editing || target.closest("button, a, input, textarea")) return;
        setEditing(target.closest(".todo-task-copy p") ? "description" : "title");
      }}
      onContextMenu={(event) => {
        // Text fields keep the browser's own menu.
        if ((event.target as Element).closest("input:not([type=checkbox]), textarea")) return;
        event.preventDefault();
        const rect = event.currentTarget.getBoundingClientRect();
        showMenu(
          event.clientX || event.clientY
            ? { x: event.clientX - rect.left, y: event.clientY - rect.top }
            : undefined,
        );
      }}
      onKeyDown={(event) => {
        if (editing || !(event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")))
          return;
        event.preventDefault();
        showMenu();
      }}
      {...reorder?.row(task.id)}
      className={`todo-task todo-task--${status}${task.attention ? " needs-attention" : ""}${
        task.working && status === "pending" ? " is-working" : ""
      }${selected ? " is-selected" : ""}`}
    >
      {task.working && status === "pending" && <WorkingMotion />}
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
            {todoIcon(GRIP)}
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
          <span className="todo-check">{status !== "pending" && todoIcon(CHECK)}</span>
        </button>
        {editing ? (
          <TaskEditor
            task={task}
            field={editing}
            save={(title, description) =>
              enqueue({ action: "edit-task", groupId, id: task.id, title, description })
            }
            close={(refocus) => {
              setEditing(undefined);
              if (refocus) row.current?.focus({ preventScroll: true });
            }}
          />
        ) : (
          <div
            className="todo-task-copy"
            title="Double-click to edit. Right-click for labels and history."
          >
            <h4>{task.title}</h4>
            {task.description && (
              <p>
                <TagTokenText text={task.description} />
              </p>
            )}
          </div>
        )}
        {taskLabels.length > 0 && (
          <div className="todo-task-labels">
            {taskLabels.map((label) => (
              <TodoLabelChip key={label.id} label={label} />
            ))}
          </div>
        )}
        {status === "pending" && task.dueAt !== undefined && (
          <DueChip
            task={{ ...task, dueAt: task.dueAt }}
            disabled={disabled}
            onClick={(chip) => {
              const from = row.current!.getBoundingClientRect();
              const at = chip.getBoundingClientRect();
              showMenu({ x: at.left - from.left, y: at.bottom - from.top + 4 }, "due");
            }}
          />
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
            {todoIcon(SPARKLE)}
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
          {todoIcon(FLAG)}
        </button>
      </div>
    </article>
  );
}

type EditField = "title" | "description";

/**
 * Edits a task in place. Enter in the title, Ctrl+Enter in the description, or leaving the
 * fields saves; Escape cancels. A failed save keeps the text open for another try.
 */
function TaskEditor({
  task,
  field,
  save,
  close,
}: {
  readonly task: TodoTask;
  readonly field: EditField;
  readonly save: (title: string, description: string) => Promise<boolean>;
  readonly close: (refocus: boolean) => void;
}) {
  const [title, setTitle] = useState(task.title);
  const [description, setDescription] = useState(task.description);
  const [committing, setCommitting] = useState(false);
  const editor = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const input = editor.current?.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      field === "title" ? "input" : "textarea",
    );
    input?.focus({ preventScroll: true });
    input?.setSelectionRange(input.value.length, input.value.length);
  }, [field]);
  useEscapeLayer(!committing, { element: () => editor.current, onEscape: () => close(true) });
  const commit = async (refocus: boolean) => {
    if (committing) return;
    // A cleared title falls back to the saved one, so description edits are not lost.
    const nextTitle = title.trim() || task.title;
    if (nextTitle === task.title && description === task.description) {
      close(refocus);
      return;
    }
    setCommitting(true);
    if (await save(nextTitle, description)) close(refocus);
    else setCommitting(false);
  };
  const leave = useRef<() => void>(undefined);
  useEffect(() => {
    leave.current = () => void commit(false);
  });
  useEffect(() => {
    let pressedInside = true;
    let tabbing = false;
    const inside = (event: Event) =>
      event.target instanceof Node && !!editor.current?.contains(event.target);
    const onPointerDown = (event: Event) => {
      tabbing = false;
      pressedInside = inside(event);
    };
    // Bubbling to the document runs after the clicked control's own action, so saving here
    // cannot disable that control first. A text selection dragged out of a field is not a leave.
    const onClick = (event: Event) => {
      if (!pressedInside && !inside(event)) leave.current?.();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      tabbing = event.key === "Tab";
    };
    const onFocusIn = (event: Event) => {
      if (tabbing && !inside(event)) leave.current?.();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("click", onClick);
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("focusin", onFocusIn);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("click", onClick);
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("focusin", onFocusIn);
    };
  }, []);
  return (
    <div className="todo-task-copy todo-task-editor" ref={editor} aria-busy={committing}>
      <input
        className="todo-task-editor-title"
        aria-label="Edit task title"
        placeholder={task.title}
        maxLength={500}
        value={title}
        readOnly={committing}
        onChange={(event) => setTitle(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
          event.preventDefault();
          void commit(true);
        }}
      />
      <TagTokenTextarea
        className="todo-task-editor-description"
        aria-label="Task description"
        placeholder="Add a description (optional)"
        rows={2}
        maxLength={20000}
        value={description}
        readOnly={committing}
        onValueChange={setDescription}
        requirePageKey
        onKeyDown={(event) => {
          if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) return;
          event.preventDefault();
          void commit(true);
        }}
      />
      <span className="todo-task-editor-hint">Click outside to save · Esc to cancel</span>
    </div>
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
