import { isNotebookIconValue } from "./notebook-organization.js";
import { isHexColor } from "./value-normalization.js";

/** Personal notebook tasks and their completion/clearing history. */
export interface TodoSchedule {
  readonly frequency: "daily" | "weekly" | "monthly";
  readonly time: string;
  readonly timezone: string;
  /** Sunday = 0 for weekly, 1–31 for monthly (clamped to the last day). */
  readonly day: number;
}

export interface TodoEvent {
  /** "unarchived" returns an archived task to Done; "reopened" returns any task to pending. */
  readonly kind: "done" | "cleared" | "unarchived" | "reopened";
  readonly at: string;
  readonly reason?: "manual" | "scheduled";
}

export interface TodoTask {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly labelIds?: readonly string[];
  readonly attention: boolean;
  /** Marks a pending task as in progress. Absent in tasks saved before the flag existed. */
  readonly working?: boolean;
  readonly dueAt?: string;
  /** When the due reminder next appears: the due time, or a snoozed one. Absent once dismissed. */
  readonly remindAt?: string;
  readonly createdAt: string;
  readonly history: readonly TodoEvent[];
}

export interface TodoLabel {
  readonly id: string;
  readonly name: string;
  readonly color: string;
}

export interface TodoGroup {
  readonly id: string;
  readonly name: string;
  readonly icon?: string;
  readonly labels?: readonly TodoLabel[];
  readonly createdAt: string;
  readonly schedule?: TodoSchedule & { readonly configuredAt: string };
  /** How archive batches are titled; absent means "date". */
  readonly archiveNaming?: TodoArchiveNaming;
  readonly pendingOrder?: readonly string[];
  readonly doneOrder?: readonly string[];
  readonly tasks: Readonly<Record<string, TodoTask>>;
}

export const TODO_ARCHIVE_NAMINGS = ["date", "week", "month", "count"] as const;
export type TodoArchiveNaming = (typeof TODO_ARCHIVE_NAMINGS)[number];
const isArchiveNaming = (value: unknown): value is TodoArchiveNaming =>
  TODO_ARCHIVE_NAMINGS.includes(value as TodoArchiveNaming);

export interface TodoData {
  readonly groups: Readonly<Record<string, TodoGroup>>;
  readonly groupOrder?: readonly string[];
}

export const EMPTY_TODO: TodoData = { groups: {} };
export type TodoStatus = "pending" | "done" | "archived";

export function todoStatus(task: TodoTask): TodoStatus {
  const last = task.history.at(-1)?.kind;
  return last === "cleared"
    ? "archived"
    : last === "done" || last === "unarchived"
      ? "done"
      : "pending";
}

export function todoCompletedAt(task: TodoTask): string | undefined {
  for (let index = task.history.length - 1; index >= 0; index--) {
    const event = task.history[index];
    if (event?.kind === "done") return event.at;
  }
  return undefined;
}

function byCreation(a: { createdAt: string; id: string }, b: { createdAt: string; id: string }) {
  return a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
}

function inSavedOrder<T extends { readonly id: string }>(
  items: T[],
  order: readonly string[] | undefined,
  newFirst = false,
): T[] {
  if (!order) return items;
  const positions = new Map(order.map((key, index) => [key, index]));
  const fallback = newFirst ? -1 : order.length;
  return items.sort(
    (a, b) => (positions.get(a.id) ?? fallback) - (positions.get(b.id) ?? fallback),
  );
}

export function orderedTodoGroups(data: TodoData): TodoGroup[] {
  return inSavedOrder(Object.values(data.groups).sort(byCreation), data.groupOrder);
}

export function orderedTodoTasks(group: TodoGroup, status: "pending" | "done"): TodoTask[] {
  const tasks = Object.values(group.tasks).filter((task) => todoStatus(task) === status);
  tasks.sort(
    status === "done"
      ? (a, b) => todoCompletedAt(b)!.localeCompare(todoCompletedAt(a)!) || byCreation(a, b)
      : byCreation,
  );
  return inSavedOrder(
    tasks,
    status === "pending" ? group.pendingOrder : group.doneOrder,
    status === "done",
  );
}

export type TodoCommand =
  | {
      readonly action: "reorder-groups";
      readonly ids: readonly string[];
      readonly expected: readonly string[];
    }
  | {
      readonly action: "reorder-tasks";
      readonly groupId: string;
      readonly status: "pending" | "done";
      readonly ids: readonly string[];
      readonly expected: readonly string[];
    }
  | { readonly action: "create-group"; readonly id: string; readonly name: string }
  | { readonly action: "rename-group"; readonly groupId: string; readonly name: string }
  | { readonly action: "remove-group"; readonly groupId: string; readonly expected?: TodoGroup }
  | { readonly action: "group-icon"; readonly groupId: string; readonly icon: string | null }
  | {
      readonly action: "set-labels";
      readonly groupId: string;
      readonly labels: readonly TodoLabel[];
      readonly expected: readonly TodoLabel[];
    }
  | {
      readonly action: "import-labels";
      readonly groupId: string;
      readonly sourceGroupId: string;
      readonly ids: readonly string[];
    }
  | {
      readonly action: "task-labels";
      readonly groupId: string;
      readonly id: string;
      readonly labelIds: readonly string[];
    }
  | {
      readonly action: "archive-naming";
      readonly groupId: string;
      readonly naming: TodoArchiveNaming;
    }
  | {
      readonly action: "schedule";
      readonly groupId: string;
      readonly schedule: TodoSchedule | null;
    }
  | {
      readonly action: "create-task";
      readonly groupId: string;
      readonly id: string;
      readonly title: string;
      readonly description: string;
      readonly labelIds?: readonly string[];
      readonly dueAt?: string;
    }
  /** Sets or removes the due time; a new due time starts a new reminder. */
  | {
      readonly action: "due";
      readonly groupId: string;
      readonly id: string;
      readonly dueAt: string | null;
    }
  /** Snoozes (a new time) or dismisses (null) the reminder that was set for `expected`. */
  | {
      readonly action: "remind";
      readonly groupId: string;
      readonly id: string;
      readonly remindAt: string | null;
      readonly expected: string;
    }
  | {
      readonly action: "edit-task";
      readonly groupId: string;
      readonly id: string;
      readonly title: string;
      readonly description: string;
    }
  | {
      readonly action: "attention";
      readonly groupId: string;
      readonly id: string;
      readonly attention: boolean;
    }
  | {
      readonly action: "working";
      readonly groupId: string;
      readonly id: string;
      readonly working: boolean;
    }
  | {
      readonly action: "status";
      readonly groupId: string;
      readonly id: string;
      readonly status: "pending" | "done";
    }
  | { readonly action: "clear"; readonly groupId: string; readonly ids?: readonly string[] }
  /** Returns the listed archived tasks to Done. */
  | { readonly action: "unarchive"; readonly groupId: string; readonly ids: readonly string[] }
  /** Undo/redo: replaces a group only while it still matches `expected` (null = absent). */
  | {
      readonly action: "restore-group";
      readonly groupId: string;
      readonly group: TodoGroup | null;
      readonly expected: TodoGroup | null;
    };

const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const id = (value: unknown): value is string => typeof value === "string" && idPattern.test(value);
const idList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(id) && new Set(value).size === value.length;
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const timestamp = (value: unknown): value is string =>
  typeof value === "string" &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;
const text = (value: unknown, max: number, required = true): value is string =>
  typeof value === "string" && value.length <= max && (!required || value.trim().length > 0);

function labelKey(label: TodoLabel): string {
  return JSON.stringify([label.name.trim().toLowerCase(), label.color.toLowerCase()]);
}

function isTodoLabel(value: unknown): value is TodoLabel {
  return record(value) && id(value.id) && text(value.name, 120) && isHexColor(value.color);
}

function isLabelSet(value: unknown): value is TodoLabel[] {
  return (
    Array.isArray(value) &&
    value.every(isTodoLabel) &&
    new Set(value.map((label) => label.id)).size === value.length &&
    new Set(value.map(labelKey)).size === value.length
  );
}

function cleanLabel(label: TodoLabel): TodoLabel {
  return { id: label.id, name: label.name.trim(), color: label.color.toLowerCase() };
}

function withTaskLabels(task: TodoTask, labelIds: readonly string[]): TodoTask {
  const { labelIds: _labels, ...rest } = task;
  return labelIds.length ? { ...rest, labelIds: [...labelIds] } : rest;
}

function withoutReminder(task: TodoTask): TodoTask {
  const { remindAt: _remindAt, ...rest } = task;
  return rest;
}

function withDue(task: TodoTask, dueAt: string | null): TodoTask {
  const { dueAt: _dueAt, ...rest } = withoutReminder(task);
  return dueAt === null ? rest : { ...rest, dueAt, remindAt: dueAt };
}

function withGroupLabels(group: TodoGroup, labels: readonly TodoLabel[]): TodoGroup {
  const allowed = new Set(labels.map((label) => label.id));
  const tasks = Object.fromEntries(
    Object.values(group.tasks).map((task) => [
      task.id,
      task.labelIds?.some((key) => !allowed.has(key))
        ? withTaskLabels(
            task,
            task.labelIds.filter((key) => allowed.has(key)),
          )
        : task,
    ]),
  );
  const { labels: _labels, ...rest } = group;
  return { ...rest, ...(labels.length && { labels }), tasks };
}

function validTaskLabels(group: TodoGroup, value: unknown): value is string[] {
  return idList(value) && value.every((key) => group.labels?.some((label) => label.id === key));
}

export function isTodoSchedule(value: unknown): value is TodoSchedule {
  if (
    !record(value) ||
    (value.frequency !== "daily" &&
      value.frequency !== "weekly" &&
      value.frequency !== "monthly") ||
    typeof value.time !== "string" ||
    !/^([01]\d|2[0-3]):[0-5]\d$/.test(value.time) ||
    typeof value.timezone !== "string" ||
    value.timezone.length > 100 ||
    typeof value.day !== "number" ||
    !Number.isInteger(value.day)
  )
    return false;
  if (
    value.day < (value.frequency === "monthly" ? 1 : 0) ||
    value.day > (value.frequency === "monthly" ? 31 : 6)
  )
    return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: value.timezone });
    return true;
  } catch {
    return false;
  }
}

function isTodoTask(value: unknown): value is TodoTask {
  if (
    !record(value) ||
    !id(value.id) ||
    !text(value.title, 500) ||
    !text(value.description, 20_000, false) ||
    (value.labelIds !== undefined && !idList(value.labelIds)) ||
    typeof value.attention !== "boolean" ||
    (value.working !== undefined && typeof value.working !== "boolean") ||
    (value.dueAt !== undefined && !timestamp(value.dueAt)) ||
    (value.remindAt !== undefined && (value.dueAt === undefined || !timestamp(value.remindAt))) ||
    !timestamp(value.createdAt) ||
    !Array.isArray(value.history)
  )
    return false;
  let status: TodoStatus = "pending";
  for (const event of value.history) {
    if (!record(event) || !timestamp(event.at)) return false;
    if (event.kind === "done" && status === "pending") status = "done";
    else if (
      event.kind === "cleared" &&
      status === "done" &&
      (event.reason === "manual" || event.reason === "scheduled")
    )
      status = "archived";
    else if (event.kind === "unarchived" && status === "archived") status = "done";
    else if (event.kind === "reopened" && status !== "pending") status = "pending";
    else return false;
  }
  return true;
}

export function isTodoData(value: unknown): value is TodoData {
  if (!record(value) || !record(value.groups)) return false;
  if (value.groupOrder !== undefined && !idList(value.groupOrder)) return false;
  return Object.entries(value.groups).every(
    ([key, group]) =>
      record(group) &&
      id(key) &&
      group.id === key &&
      text(group.name, 120) &&
      (group.icon === undefined || isNotebookIconValue(group.icon)) &&
      (group.labels === undefined || isLabelSet(group.labels)) &&
      timestamp(group.createdAt) &&
      (group.schedule === undefined ||
        (record(group.schedule) &&
          isTodoSchedule(group.schedule) &&
          timestamp(group.schedule.configuredAt))) &&
      (group.archiveNaming === undefined || isArchiveNaming(group.archiveNaming)) &&
      (group.pendingOrder === undefined || idList(group.pendingOrder)) &&
      (group.doneOrder === undefined || idList(group.doneOrder)) &&
      record(group.tasks) &&
      Object.entries(group.tasks).every(
        ([taskId, task]) =>
          isTodoTask(task) &&
          task.id === taskId &&
          (task.labelIds === undefined ||
            task.labelIds.every((key) =>
              (group.labels as TodoLabel[] | undefined)?.some((label) => label.id === key),
            )),
      ),
  );
}

function withEvent(task: TodoTask, event: TodoEvent): TodoTask {
  return { ...task, history: [...task.history, event] };
}

/** Key-order-independent JSON, so snapshots compare equal however they were serialized. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (record(value))
    return `{${Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(",")}}`;
  return JSON.stringify(value ?? null);
}

/** Copies only known fields so restored snapshots cannot smuggle extra data into storage. */
function cleanGroup(group: TodoGroup): TodoGroup {
  const { schedule } = group;
  return {
    id: group.id,
    name: group.name,
    ...(group.icon && { icon: group.icon }),
    ...(group.labels && { labels: group.labels.map(cleanLabel) }),
    createdAt: group.createdAt,
    ...(group.archiveNaming && { archiveNaming: group.archiveNaming }),
    ...(group.pendingOrder && { pendingOrder: [...group.pendingOrder] }),
    ...(group.doneOrder && { doneOrder: [...group.doneOrder] }),
    ...(schedule && {
      schedule: {
        frequency: schedule.frequency,
        time: schedule.time,
        timezone: schedule.timezone,
        day: schedule.day,
        configuredAt: schedule.configuredAt,
      },
    }),
    tasks: Object.fromEntries(
      Object.values(group.tasks).map((task) => [
        task.id,
        {
          id: task.id,
          title: task.title,
          description: task.description,
          ...(task.labelIds && { labelIds: [...task.labelIds] }),
          attention: task.attention,
          ...(task.working && { working: true }),
          ...(task.dueAt && { dueAt: task.dueAt }),
          ...(task.remindAt && { remindAt: task.remindAt }),
          createdAt: task.createdAt,
          history: task.history.map((event) => ({
            kind: event.kind,
            at: event.at,
            ...(event.reason && { reason: event.reason }),
          })),
        },
      ]),
    ),
  };
}

function restoreGroup(data: TodoData, command: Record<string, unknown>): TodoData {
  const groupId = command.groupId;
  const group = command.group;
  if (
    !id(groupId) ||
    (group !== null && !isTodoData({ groups: { [groupId]: group } })) ||
    (command.expected !== null && !record(command.expected))
  )
    throw new Error("Invalid task group snapshot");
  if (canonical(data.groups[groupId] ?? null) !== canonical(command.expected))
    throw new Error("This group changed elsewhere, so that step can no longer be undone or redone");
  const groups = { ...data.groups };
  if (group === null) delete groups[groupId];
  else groups[groupId] = cleanGroup(group as TodoGroup);
  return { ...data, groups };
}

/**
 * The group state that undoes `command`, applied on top of `after` so unrelated tasks keep any
 * newer state. `before` and `after` are the group before and after the command (absent = undefined).
 */
export function todoUndoGroup(
  command: TodoCommand,
  before: TodoGroup | undefined,
  after: TodoGroup | undefined,
): TodoGroup | undefined {
  if (command.action === "create-group") return undefined;
  if (command.action === "reorder-groups") return before;
  if (!before || !after || command.action === "remove-group" || command.action === "restore-group")
    return before;
  if (command.action === "rename-group") return { ...after, name: before.name };
  if (command.action === "group-icon") {
    const { icon: _icon, ...rest } = after;
    return before.icon ? { ...rest, icon: before.icon } : rest;
  }
  if (command.action === "import-labels") {
    const imported = new Set(
      command.ids.filter((key) => !before.labels?.some((label) => label.id === key)),
    );
    return withGroupLabels(
      after,
      (after.labels ?? []).filter((label) => !imported.has(label.id)),
    );
  }
  if (command.action === "set-labels") {
    const restored = withGroupLabels(after, before.labels ?? []);
    const removed = new Set(
      (before.labels ?? [])
        .filter((label) => !after.labels?.some((l) => l.id === label.id))
        .map((label) => label.id),
    );
    const tasks = Object.fromEntries(
      Object.values(restored.tasks).map((task) => {
        const previous = before.tasks[task.id]?.labelIds ?? [];
        const assigned = new Set([
          ...(task.labelIds ?? []),
          ...previous.filter((key) => removed.has(key)),
        ]);
        const ids = [
          ...previous.filter((key) => assigned.has(key)),
          ...[...assigned].filter((key) => !previous.includes(key)),
        ];
        return [
          task.id,
          previous.some((key) => removed.has(key)) ? withTaskLabels(task, ids) : task,
        ];
      }),
    );
    return { ...restored, tasks };
  }
  if (command.action === "task-labels") {
    const task = after.tasks[command.id];
    const previous = before.tasks[command.id];
    if (!task || !previous) return after;
    const labels = (previous.labelIds ?? []).filter((key) =>
      after.labels?.some((label) => label.id === key),
    );
    return { ...after, tasks: { ...after.tasks, [task.id]: withTaskLabels(task, labels) } };
  }
  if (command.action === "archive-naming") {
    const { archiveNaming: _naming, ...rest } = after;
    return before.archiveNaming ? { ...rest, archiveNaming: before.archiveNaming } : rest;
  }
  if (command.action === "schedule") {
    const { schedule: _schedule, ...rest } = after;
    return before.schedule ? { ...rest, schedule: before.schedule } : rest;
  }
  if (command.action === "reorder-tasks") {
    const key = command.status === "pending" ? "pendingOrder" : "doneOrder";
    const { [key]: _order, ...rest } = after;
    return before[key] ? { ...rest, [key]: before[key] } : rest;
  }
  const tasks = { ...after.tasks };
  const ids =
    command.action === "clear"
      ? (command.ids ?? Object.keys(after.tasks))
      : command.action === "unarchive"
        ? command.ids
        : command.action === "create-task"
          ? []
          : [command.id];
  if (command.action === "create-task") delete tasks[command.id];
  for (const taskId of ids) {
    const previous = before.tasks[taskId];
    if (previous) tasks[taskId] = previous;
  }
  return { ...after, tasks };
}

/** A reorder may be retried, but cannot replace an order changed by a different browser. */
function validatedOrder(current: string[], command: Record<string, unknown>): string[] | undefined {
  const { ids, expected } = command;
  const currentIds = new Set(current);
  if (
    !idList(ids) ||
    !idList(expected) ||
    ids.length !== current.length ||
    ids.some((key) => !currentIds.has(key))
  )
    throw new Error("The task list changed elsewhere. Try reordering again");
  if (ids.every((key, index) => key === current[index])) return undefined;
  if (expected.length !== current.length || expected.some((key, index) => key !== current[index]))
    throw new Error("The task order changed elsewhere. Try reordering again");
  return ids;
}

/** Retain the positions of temporarily absent items so restoring them can recover their order. */
function updateSavedOrder(order: string[], saved: readonly string[] | undefined): string[] {
  const visible = new Set(order);
  const result = [...order];
  for (const [index, key] of (saved ?? []).entries()) {
    if (!visible.has(key)) result.splice(index, 0, key);
  }
  return result;
}

/** Applies a validated command to the latest host state. Repeated status and clear commands are safe. */
export function applyTodoCommand(data: TodoData, command: unknown, at: string): TodoData {
  if (!record(command)) throw new Error("Invalid task command");
  if (command.action === "restore-group") return restoreGroup(data, command);
  if (command.action === "reorder-groups") {
    const order = validatedOrder(
      orderedTodoGroups(data).map((group) => group.id),
      command,
    );
    return order ? { ...data, groupOrder: updateSavedOrder(order, data.groupOrder) } : data;
  }
  if (command.action === "create-group") {
    if (!id(command.id) || !text(command.name, 120)) throw new Error("Invalid group name or ID");
    if (data.groups[command.id]) return data;
    return {
      ...data,
      groups: {
        ...data.groups,
        [command.id]: { id: command.id, name: command.name.trim(), createdAt: at, tasks: {} },
      },
    };
  }
  const group = id(command.groupId) ? data.groups[command.groupId] : undefined;
  if (!group) throw new Error("Task group no longer exists");
  let next: TodoGroup = group;
  if (command.action === "rename-group" && text(command.name, 120))
    next = { ...group, name: command.name.trim() };
  else if (command.action === "remove-group") {
    if (command.expected !== undefined && canonical(group) !== canonical(command.expected))
      throw new Error("This group changed elsewhere. Confirm deletion again");
    if (command.expected === undefined && Object.keys(group.tasks).length)
      throw new Error("Confirm deletion of this group and its tasks");
    const groups = { ...data.groups };
    delete groups[group.id];
    return { ...data, groups };
  } else if (command.action === "group-icon") {
    if (command.icon !== null && !isNotebookIconValue(command.icon))
      throw new Error("Invalid group icon");
    const { icon: _icon, ...rest } = group;
    next = command.icon === null ? rest : { ...rest, icon: command.icon };
  } else if (command.action === "set-labels") {
    if (!isLabelSet(command.labels) || !isLabelSet(command.expected))
      throw new Error("Invalid label set or duplicate name and color");
    const labels = command.labels.map(cleanLabel);
    if (canonical(group.labels ?? []) === canonical(labels)) return data;
    if (canonical(group.labels ?? []) !== canonical(command.expected))
      throw new Error("The label set changed elsewhere. Try again");
    next = withGroupLabels(group, labels);
  } else if (command.action === "import-labels") {
    const source = id(command.sourceGroupId) ? data.groups[command.sourceGroupId] : undefined;
    if (
      !source ||
      source.id === group.id ||
      !idList(command.ids) ||
      command.ids.length !== (source.labels?.length ?? 0)
    )
      throw new Error("The source label set changed. Try importing again");
    const labels = [...(group.labels ?? [])];
    for (const [index, label] of (source.labels ?? []).entries()) {
      if (labels.some((existing) => labelKey(existing) === labelKey(label))) continue;
      const importedId = command.ids[index]!;
      if (labels.some((existing) => existing.id === importedId))
        throw new Error("Invalid imported label ID");
      labels.push({ ...cleanLabel(label), id: importedId });
    }
    if (labels.length !== (group.labels?.length ?? 0)) next = withGroupLabels(group, labels);
  } else if (command.action === "reorder-tasks") {
    if (command.status !== "pending" && command.status !== "done")
      throw new Error("Invalid task list");
    const order = validatedOrder(
      orderedTodoTasks(group, command.status).map((task) => task.id),
      command,
    );
    if (order) {
      const key = command.status === "pending" ? "pendingOrder" : "doneOrder";
      next = { ...group, [key]: updateSavedOrder(order, group[key]) };
    }
  } else if (command.action === "archive-naming") {
    if (!isArchiveNaming(command.naming)) throw new Error("Invalid archive naming");
    const { archiveNaming: _naming, ...rest } = group;
    next =
      (group.archiveNaming ?? "date") === command.naming
        ? group
        : command.naming === "date"
          ? rest
          : { ...group, archiveNaming: command.naming };
  } else if (command.action === "schedule") {
    if (command.schedule === null) {
      const { schedule: _schedule, ...rest } = group;
      next = rest;
    } else if (isTodoSchedule(command.schedule))
      next = { ...group, schedule: { ...command.schedule, configuredAt: at } };
    else throw new Error("Invalid clearing schedule");
  } else if (command.action === "unarchive") {
    if (!Array.isArray(command.ids) || !command.ids.every(id))
      throw new Error("Invalid task selection");
    const tasks = { ...group.tasks };
    let changed = false;
    for (const taskId of command.ids) {
      const task = tasks[taskId];
      if (!task || todoStatus(task) !== "archived") continue;
      tasks[taskId] = withEvent(task, { kind: "unarchived", at });
      changed = true;
    }
    if (changed) next = { ...group, tasks };
  } else if (command.action === "clear") {
    if (command.ids !== undefined && (!Array.isArray(command.ids) || !command.ids.every(id)))
      throw new Error("Invalid task selection");
    next = clearGroup(
      group,
      at,
      "manual",
      (task) => command.ids === undefined || (command.ids as string[]).includes(task.id),
    );
  } else {
    if (!id(command.id)) throw new Error("Invalid task ID");
    const task = group.tasks[command.id];
    let updated: TodoTask;
    if (
      command.action === "create-task" &&
      text(command.title, 500) &&
      text(command.description, 20_000, false)
    ) {
      if (task) return data;
      if (command.labelIds !== undefined && !validTaskLabels(group, command.labelIds))
        throw new Error("Invalid task labels");
      if (command.dueAt !== undefined && !timestamp(command.dueAt))
        throw new Error("Invalid due date");
      updated = {
        id: command.id,
        title: command.title.trim(),
        description: command.description,
        attention: false,
        createdAt: at,
        history: [],
      };
      if (command.labelIds !== undefined) updated = withTaskLabels(updated, command.labelIds);
      if (command.dueAt !== undefined) updated = withDue(updated, command.dueAt);
    } else {
      if (!task) throw new Error("Task no longer exists");
      if (
        command.action === "edit-task" &&
        text(command.title, 500) &&
        text(command.description, 20_000, false)
      )
        updated = { ...task, title: command.title.trim(), description: command.description };
      else if (command.action === "task-labels" && validTaskLabels(group, command.labelIds))
        updated = withTaskLabels(task, command.labelIds);
      else if (command.action === "due" && (command.dueAt === null || timestamp(command.dueAt)))
        updated = withDue(task, command.dueAt);
      else if (
        command.action === "remind" &&
        (command.remindAt === null || timestamp(command.remindAt))
      ) {
        if ((task.remindAt ?? null) === command.remindAt) return data;
        if (task.remindAt === undefined || task.remindAt !== command.expected)
          throw new Error("This reminder changed elsewhere");
        updated =
          command.remindAt === null
            ? withoutReminder(task)
            : { ...task, remindAt: command.remindAt };
      } else if (command.action === "attention" && typeof command.attention === "boolean")
        updated = { ...task, attention: command.attention };
      else if (command.action === "working" && typeof command.working === "boolean") {
        if (command.working && todoStatus(task) !== "pending")
          throw new Error("Only pending tasks can be in progress");
        const { working: _working, ...rest } = task;
        updated = command.working ? { ...task, working: true } : rest;
      } else if (command.action === "status" && command.status === "pending") {
        updated = todoStatus(task) === "pending" ? task : withEvent(task, { kind: "reopened", at });
        // Reopening a task must not bring back a reminder that passed while it was done.
        if (updated !== task && updated.remindAt !== undefined && updated.remindAt <= at)
          updated = withoutReminder(updated);
      } else if (command.action === "status" && command.status === "done") {
        if (todoStatus(task) === "archived") throw new Error("Reopen this archived task first");
        if (todoStatus(task) === "done") updated = task;
        else {
          const { working: _working, ...rest } = withEvent(task, { kind: "done", at });
          updated = rest;
        }
      } else throw new Error("Invalid task command");
    }
    next = { ...group, tasks: { ...group.tasks, [updated.id]: updated } };
  }
  return next === group ? data : { ...data, groups: { ...data.groups, [group.id]: next } };
}

function clearGroup(
  group: TodoGroup,
  at: string,
  reason: "manual" | "scheduled",
  eligible: (task: TodoTask) => boolean,
): TodoGroup {
  const tasks = { ...group.tasks };
  let changed = false;
  for (const task of Object.values(tasks)) {
    if (todoStatus(task) !== "done" || !eligible(task)) continue;
    tasks[task.id] = withEvent(task, { kind: "cleared", at, reason });
    changed = true;
  }
  return changed ? { ...group, tasks } : group;
}

/** Maps an instant to its wall-clock date in the group's configured timezone. */
function wallTime(instant: number, formatter: Intl.DateTimeFormat): number {
  const parts = formatter.formatToParts(new Date(instant));
  const part = (name: string) => Number(parts.find((entry) => entry.type === name)?.value);
  return Date.UTC(
    part("year"),
    part("month") - 1,
    part("day"),
    part("hour"),
    part("minute"),
    part("second"),
  );
}

/** Resolve a local boundary to a real instant. Repeated times use the first occurrence;
 * skipped times advance by the timezone's offset change. */
function boundaryInstant(wall: number, formatter: Intl.DateTimeFormat): number {
  const day = 24 * 60 * 60 * 1000;
  const samples = [wall - day, wall, wall + day];
  const candidates = samples.map((instant) => wall - (wallTime(instant, formatter) - instant));
  const exact = candidates.filter((instant) => wallTime(instant, formatter) === wall);
  if (exact.length) return Math.min(...exact);
  return Math.min(...candidates.filter((instant) => wallTime(instant, formatter) > wall));
}

function scheduleBoundary(now: number, schedule: TodoSchedule, next = false): number {
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: schedule.timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const date = new Date(wallTime(now, formatter));
  const [hour, minute] = schedule.time.split(":").map(Number);
  date.setUTCHours(hour!, minute, 0, 0);
  if (schedule.frequency === "weekly") {
    date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() - schedule.day + 7) % 7));
  }
  const monthlyDay = () =>
    Math.min(
      schedule.day,
      new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate(),
    );
  if (schedule.frequency === "monthly") date.setUTCDate(monthlyDay());
  const current = boundaryInstant(date.valueOf(), formatter);
  if (next ? current > now : current <= now) return current;
  const direction = next ? 1 : -1;
  if (schedule.frequency === "monthly") {
    date.setUTCDate(1);
    date.setUTCMonth(date.getUTCMonth() + direction);
    date.setUTCDate(monthlyDay());
  } else {
    date.setUTCDate(date.getUTCDate() + direction * (schedule.frequency === "weekly" ? 7 : 1));
  }
  return boundaryInstant(date.valueOf(), formatter);
}

/** Earliest applicable clearing deadline, or now if a boundary was missed. */
export function nextScheduledTodoClear(data: TodoData, now: number): number | undefined {
  let next = Infinity;
  for (const group of Object.values(data.groups)) {
    const schedule = group.schedule;
    if (schedule === undefined) continue;
    let firstDone = Infinity;
    for (const task of Object.values(group.tasks)) {
      if (todoStatus(task) === "done")
        firstDone = Math.min(firstDone, Date.parse(task.history.at(-1)!.at));
    }
    if (!Number.isFinite(firstDone)) continue;
    const earliest = Math.max(Date.parse(schedule.configuredAt), firstDone);
    if (scheduleBoundary(now, schedule) > earliest) return now;
    next = Math.min(next, scheduleBoundary(Math.max(now, earliest), schedule, true));
  }
  return Number.isFinite(next) ? next : undefined;
}

/** Archives tasks completed before the latest elapsed boundary, including missed host uptime. */
export function clearScheduledTodo(data: TodoData, at: string): TodoData {
  const groups = { ...data.groups };
  let changed = false;
  for (const group of Object.values(groups)) {
    const schedule = group.schedule;
    if (!schedule || !Object.values(group.tasks).some((task) => todoStatus(task) === "done"))
      continue;
    const boundary = scheduleBoundary(Date.parse(at), schedule);
    if (boundary <= Date.parse(schedule.configuredAt)) continue;
    const next = clearGroup(
      group,
      at,
      "scheduled",
      // Unarchived tasks count from their return to Done, so they are not re-archived at once.
      (task) => Date.parse(task.history.at(-1)!.at) < boundary,
    );
    if (next !== group) {
      groups[group.id] = next;
      changed = true;
    }
  }
  return changed ? { ...data, groups } : data;
}

/** A pending task's waiting reminder, without the rest of the task. */
export interface TodoReminder {
  readonly groupId: string;
  readonly groupName: string;
  readonly id: string;
  readonly title: string;
  readonly dueAt: string;
  readonly remindAt: string;
}

/** Waiting reminders of pending tasks, soonest first. */
export function todoReminders(data: TodoData): TodoReminder[] {
  const reminders: TodoReminder[] = [];
  for (const group of Object.values(data.groups)) {
    for (const task of Object.values(group.tasks)) {
      const { id, title, dueAt, remindAt } = task;
      if (dueAt === undefined || remindAt === undefined || todoStatus(task) !== "pending") continue;
      reminders.push({ groupId: group.id, groupName: group.name, id, title, dueAt, remindAt });
    }
  }
  return reminders.sort((a, b) => a.remindAt.localeCompare(b.remindAt) || a.id.localeCompare(b.id));
}

export interface TodoArchiveBatch {
  /** The archiving instant and reason shared by every task one archive action moved. */
  readonly key: string;
  readonly at: string;
  readonly reason: "manual" | "scheduled";
  /** 1 for the oldest batch still holding archived tasks. */
  readonly number: number;
  readonly label: string;
  readonly tasks: readonly TodoTask[];
}

/** ISO 8601 week number and week-based year of a local date. */
function isoWeek(date: Date): { readonly week: number; readonly year: number } {
  const day = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  day.setUTCDate(day.getUTCDate() + 4 - (day.getUTCDay() || 7));
  const yearStart = Date.UTC(day.getUTCFullYear(), 0, 1);
  return {
    week: Math.ceil(((day.valueOf() - yearStart) / 86_400_000 + 1) / 7),
    year: day.getUTCFullYear(),
  };
}

/**
 * Archived tasks grouped by the archive action that moved them, newest first. Batches whose
 * names coincide (two archives in one week, say) are told apart by a trailing ordinal.
 */
export function todoArchiveBatches(
  group: TodoGroup,
  locale?: string | readonly string[],
): readonly TodoArchiveBatch[] {
  const byKey = new Map<
    string,
    { at: string; reason: "manual" | "scheduled"; tasks: TodoTask[] }
  >();
  for (const task of Object.values(group.tasks)) {
    const event = task.history.at(-1);
    if (event?.kind !== "cleared") continue;
    const reason = event.reason ?? "manual";
    const key = `${event.at}|${reason}`;
    const batch = byKey.get(key) ?? { at: event.at, reason, tasks: [] };
    batch.tasks.push(task);
    byKey.set(key, batch);
  }
  const naming = group.archiveNaming ?? "date";
  const ordered = [...byKey].sort(([a], [b]) => a.localeCompare(b));
  const base = ordered.map(([, { at }], index) => {
    const date = new Date(at);
    if (naming === "count") return `Batch ${index + 1}`;
    if (naming === "month")
      return date.toLocaleDateString(locale as string[], { month: "long", year: "numeric" });
    if (naming === "week") {
      const { week, year } = isoWeek(date);
      return `Week ${week}, ${year}`;
    }
    return date.toLocaleString(locale as string[], { dateStyle: "medium", timeStyle: "short" });
  });
  const seen = new Map<string, number>();
  return ordered
    .map(([key, batch], index) => {
      const name = base[index]!;
      const occurrence = (seen.get(name) ?? 0) + 1;
      seen.set(name, occurrence);
      const repeated = base.filter((other) => other === name).length > 1;
      return {
        key,
        ...batch,
        number: index + 1,
        label: repeated ? `${name} · ${occurrence}` : name,
        tasks: batch.tasks.sort(
          (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
        ),
      };
    })
    .reverse();
}
