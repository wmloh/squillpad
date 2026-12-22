import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
} from "react";
import {
  isBuiltInNotebookIcon,
  type NotebookIcon,
  type TodoCommand,
  type TodoGroup,
  type TodoLabel,
} from "@squillpad/core-model";
import { randomId, useEscapeLayer, useMotionSettle } from "@squillpad/ui";
import { NotebookIconPicker } from "./notebook-icons";

type MenuView = "actions" | "rename" | "icon" | "labels" | "import" | "delete";
export interface TodoGroupMenuTarget {
  readonly request: number;
  readonly group: TodoGroup;
  readonly trigger: HTMLElement;
  readonly x: number;
  readonly y: number;
  readonly view: MenuView;
}

export function todoGroupIcon(value: string | undefined): NotebookIcon | undefined {
  if (!value) return undefined;
  return isBuiltInNotebookIcon(value)
    ? { kind: "built-in", name: value }
    : { kind: "emoji", emoji: value };
}

export function TodoLabelChip({ label }: { readonly label: TodoLabel }) {
  return (
    <span
      className="todo-label-chip"
      style={{ "--todo-label-color": label.color } as CSSProperties}
    >
      <span className="todo-label-dot" aria-hidden="true" />
      {label.name}
    </span>
  );
}

export function TodoGroupMenu({
  target,
  groups,
  disabled,
  run,
  onClose,
}: {
  readonly target: TodoGroupMenuTarget;
  readonly groups: readonly TodoGroup[];
  readonly disabled: boolean;
  readonly run: (command: TodoCommand) => Promise<boolean>;
  readonly onClose: () => void;
}) {
  const group = groups.find((item) => item.id === target.group.id) ?? target.group;
  const [view, setView] = useState(target.view);
  const [phase, setPhase] = useState<"opening" | "open" | "closing">("opening");
  const [name, setName] = useState(group.name);
  const [style, setStyle] = useState<CSSProperties>({ left: 0, top: 0, visibility: "hidden" });
  const menu = useRef<HTMLDivElement>(null);
  const capture = useMotionSettle(menu, phase, (settled) => {
    if (settled === "opening") setPhase("open");
    else onClose();
  });
  const close = useCallback(() => {
    if (phase === "closing") return;
    capture();
    setPhase("closing");
  }, [capture, phase]);
  const restoreFocus = () => {
    if (!menu.current) return;
    if (target.trigger.isConnected) target.trigger.focus({ preventScroll: true });
    close();
  };
  useEscapeLayer(phase !== "closing", { element: () => menu.current, onEscape: restoreFocus });
  useLayoutEffect(() => {
    const element = menu.current;
    if (!element) return;
    const position = () => {
      if (!target.trigger.isConnected) return;
      const rect = target.trigger.getBoundingClientRect();
      const x = rect.left + target.x;
      const y = rect.top + target.y;
      const left = Math.max(8, Math.min(x, window.innerWidth - element.offsetWidth - 8));
      const top = Math.max(8, Math.min(y, window.innerHeight - element.offsetHeight - 8));
      setStyle({
        left,
        top,
        "--context-menu-origin-x": `${x - left}px`,
        "--context-menu-origin-y": `${y - top}px`,
      } as CSSProperties);
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(element);
    observer.observe(target.trigger);
    document.addEventListener("scroll", position, true);
    window.addEventListener("resize", position);
    return () => {
      observer.disconnect();
      document.removeEventListener("scroll", position, true);
      window.removeEventListener("resize", position);
    };
  }, [target, view]);
  useLayoutEffect(() => {
    if (phase === "open") {
      const focus =
        menu.current?.querySelector<HTMLElement>("[data-todo-menu-focus]") ??
        menu.current?.querySelector<HTMLElement>("input:not(:disabled)") ??
        menu.current?.querySelector<HTMLElement>("button:not(:disabled)");
      focus?.focus({ preventScroll: true });
    }
  }, [phase, view]);
  useEffect(() => {
    const outside = (event: Event) => {
      if (event.target instanceof Node && !menu.current?.contains(event.target)) close();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [close]);
  useEffect(() => {
    if (!groups.some((item) => item.id === target.group.id)) close();
  }, [groups, target, close]);
  const submit = async (command: TodoCommand) => {
    if (await run(command)) restoreFocus();
  };
  const back = () => (target.view === "actions" ? setView("actions") : restoreFocus());
  const sources = groups.filter((item) => item.id !== group.id && item.labels?.length);
  const taskCount = Object.keys(group.tasks).length;
  return (
    <div
      ref={menu}
      className={`hierarchy-context-menu todo-group-menu${view === "labels" ? " todo-group-menu--labels" : ""}`}
      role={view === "actions" || view === "icon" ? "menu" : "group"}
      aria-label={`${group.name} group menu`}
      style={style}
      data-context-menu-phase={phase}
      inert={phase !== "open"}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (view !== "actions" || !["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key))
          return;
        const items = [
          ...(menu.current?.querySelectorAll<HTMLButtonElement>(
            '[role="menuitem"]:not(:disabled)',
          ) ?? []),
        ];
        const current = items.indexOf(document.activeElement as HTMLButtonElement);
        const next =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? items.length - 1
              : (current + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
        items[next]?.focus();
        event.preventDefault();
      }}
    >
      <header className="hierarchy-context-menu__heading">
        <span>Group</span>
        <strong>{group.name}</strong>
      </header>
      {view === "actions" ? (
        <>
          <button
            role="menuitem"
            disabled={disabled}
            onClick={() => {
              setName(group.name);
              setView("rename");
            }}
          >
            Edit group name
          </button>
          <button role="menuitem" disabled={disabled} onClick={() => setView("icon")}>
            Assign icon
          </button>
          <button role="menuitem" disabled={disabled} onClick={() => setView("labels")}>
            Manage labels
          </button>
          <button
            role="menuitem"
            disabled={disabled || !sources.length}
            onClick={() => setView("import")}
          >
            Import label set
          </button>
          <div className="hierarchy-context-menu__separator" />
          <button
            role="menuitem"
            className="hierarchy-context-menu__delete"
            disabled={disabled}
            onClick={() => setView("delete")}
          >
            Delete group
          </button>
        </>
      ) : view === "icon" ? (
        <NotebookIconPicker
          icon={todoGroupIcon(group.icon)}
          disabled={disabled}
          onBack={back}
          onChoose={(icon) =>
            void submit({ action: "group-icon", groupId: group.id, icon: icon ?? null })
          }
        />
      ) : (
        <>
          {view === "rename" && (
            <form
              className="todo-group-menu-form"
              onSubmit={(event) => {
                event.preventDefault();
                void submit({ action: "rename-group", groupId: group.id, name });
              }}
            >
              <label>
                Group name
                <input
                  data-todo-menu-focus
                  value={name}
                  maxLength={120}
                  required
                  disabled={disabled}
                  onChange={(event) => setName(event.target.value)}
                />
              </label>
              <button type="submit" disabled={disabled || !name.trim()}>
                Save name
              </button>
            </form>
          )}
          {view === "labels" && <GroupLabels group={group} disabled={disabled} run={run} />}
          {view === "import" && (
            <div className="todo-group-menu-form">
              <p>Import labels from</p>
              {sources.map((source) => (
                <button
                  key={source.id}
                  disabled={disabled}
                  onClick={() =>
                    void submit({
                      action: "import-labels",
                      groupId: group.id,
                      sourceGroupId: source.id,
                      ids: source.labels!.map(() => randomId()),
                    })
                  }
                >
                  {source.name} ({source.labels!.length})
                </button>
              ))}
            </div>
          )}
          {view === "delete" && (
            <div className="todo-group-menu-form">
              <p>
                Delete {group.name} and {taskCount} {taskCount === 1 ? "task" : "tasks"}, including
                their history? You can undo this in To-Do.
              </p>
              <button
                className="hierarchy-context-menu__delete"
                disabled={disabled}
                onClick={() =>
                  void submit({ action: "remove-group", groupId: group.id, expected: group })
                }
              >
                Confirm deletion
              </button>
            </div>
          )}
          <button
            type="button"
            data-todo-menu-focus={view === "delete" ? "" : undefined}
            onClick={back}
          >
            {target.view === "actions" ? "Back to actions" : "Close"}
          </button>
        </>
      )}
    </div>
  );
}

function GroupLabels({
  group,
  disabled,
  run,
}: {
  readonly group: TodoGroup;
  readonly disabled: boolean;
  readonly run: (command: TodoCommand) => Promise<boolean>;
}) {
  const labels = group.labels ?? [];
  const [editing, setEditing] = useState<string>();
  const [name, setName] = useState("");
  const [color, setColor] = useState("#4285b4");
  const duplicate = labels.some(
    (label) =>
      label.id !== editing &&
      label.name.trim().toLowerCase() === name.trim().toLowerCase() &&
      label.color.toLowerCase() === color.toLowerCase(),
  );
  const save = (next: readonly TodoLabel[]) =>
    run({ action: "set-labels", groupId: group.id, labels: next, expected: labels });
  const reset = () => {
    setEditing(undefined);
    setName("");
    setColor("#4285b4");
  };
  const remove = async (id: string) => {
    if ((await save(labels.filter((item) => item.id !== id))) && editing === id) reset();
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (duplicate || !name.trim()) return;
    const label = { id: editing ?? randomId(), name, color };
    const next = editing
      ? labels.map((item) => (item.id === editing ? label : item))
      : [...labels, label];
    if (await save(next)) reset();
  };
  return (
    <div className="todo-group-menu-form">
      <div className="todo-label-set" aria-label="Group labels">
        {labels.map((label) => (
          <div className="todo-label-set-row" key={label.id}>
            <TodoLabelChip label={label} />
            <button
              disabled={disabled}
              aria-label={`Edit label ${label.name} ${label.color}`}
              onClick={() => {
                setEditing(label.id);
                setName(label.name);
                setColor(label.color);
              }}
            >
              Edit
            </button>
            <button
              disabled={disabled}
              aria-label={`Remove label ${label.name} ${label.color}`}
              onClick={() => void remove(label.id)}
            >
              Remove
            </button>
          </div>
        ))}
        {!labels.length && <p>No labels yet.</p>}
      </div>
      <form className="todo-group-menu-form" onSubmit={(event) => void submit(event)}>
        <label>
          Label name
          <input
            data-todo-menu-focus
            required
            maxLength={120}
            value={name}
            onChange={(event) => setName(event.target.value)}
            disabled={disabled}
          />
        </label>
        <label className="todo-label-color">
          Label color
          <input
            type="color"
            value={color}
            onChange={(event) => setColor(event.target.value)}
            disabled={disabled}
          />
        </label>
        {duplicate && <p>This name and color already exist.</p>}
        <button type="submit" disabled={disabled || duplicate || !name.trim()}>
          {editing ? "Save label" : "Add label"}
        </button>
        {editing && (
          <button type="button" onClick={reset}>
            Cancel edit
          </button>
        )}
      </form>
    </div>
  );
}
