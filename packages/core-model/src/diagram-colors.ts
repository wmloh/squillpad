import type {
  DiagramColorVariable,
  DiagramDocument,
  DiagramGroup,
  DiagramItem,
  DiagramLabel,
  DiagramStyle,
} from "./diagram-model.js";

/**
 * Color variables are declared by the diagram (global) or by a group (module). Styles and labels
 * reference one by name and also store its resolved color, so rendering never needs a lookup.
 * A plain name resolves to the nearest enclosing group that declares it; `global:name` always
 * names a diagram variable. References that no longer resolve are dropped and keep their color.
 */
export const DIAGRAM_COLOR_VARIABLES_MAX = 64;
const GLOBAL_PREFIX = "global:";
const namePattern = /^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/u;

export function isDiagramColorName(value: unknown): value is string {
  return typeof value === "string" && namePattern.test(value);
}

export function isDiagramColorReference(value: unknown): value is string {
  return (
    typeof value === "string" &&
    isDiagramColorName(value.startsWith(GLOBAL_PREFIX) ? value.slice(GLOBAL_PREFIX.length) : value)
  );
}

export function globalDiagramColor(name: string): string {
  return GLOBAL_PREFIX + name;
}

/** `#name`, as shown to people for both module and diagram variables. */
export function diagramColorLabel(reference: string): string {
  return `#${reference.startsWith(GLOBAL_PREFIX) ? reference.slice(GLOBAL_PREFIX.length) : reference}`;
}

export type DiagramColorCommand =
  /** Creates or updates a variable. An owner of null is the diagram itself. */
  | {
      readonly kind: "set-color";
      readonly owner: string | null;
      readonly variable: DiagramColorVariable;
    }
  | {
      readonly kind: "rename-color";
      readonly owner: string | null;
      readonly name: string;
      readonly to: string;
    }
  /** Shapes that used the variable keep its last color. */
  | { readonly kind: "remove-color"; readonly owner: string | null; readonly name: string };

export interface DiagramColorChoice {
  readonly color: string;
  /** Variable reference; omitted for a fixed color. */
  readonly variable?: string;
}

export function setDiagramFill(
  { fillVariable: _previous, ...style }: DiagramStyle,
  choice: DiagramColorChoice | null,
): DiagramStyle {
  return {
    ...style,
    fillColor: choice?.color ?? null,
    ...(choice?.variable === undefined ? {} : { fillVariable: choice.variable }),
  };
}

export function setDiagramStroke(
  { strokeVariable: _previous, ...style }: DiagramStyle,
  choice: DiagramColorChoice,
): DiagramStyle {
  return {
    ...style,
    strokeColor: choice.color,
    ...(choice.variable === undefined ? {} : { strokeVariable: choice.variable }),
  };
}

/** The stroke color with its variable, for a fill that should match it. */
export function diagramStrokeChoice(style: DiagramStyle): DiagramColorChoice {
  return {
    color: style.strokeColor,
    ...(style.strokeVariable === undefined ? {} : { variable: style.strokeVariable }),
  };
}

export function setDiagramLabelColor(
  { colorVariable: _previous, ...label }: DiagramLabel,
  choice: DiagramColorChoice,
): DiagramLabel {
  return {
    ...label,
    color: choice.color,
    ...(choice.variable === undefined ? {} : { colorVariable: choice.variable }),
  };
}

type Resolve = (reference: string) => { readonly color: string; readonly reference: string } | null;

/** Applies a resolver to every reference of an item, preserving identity when nothing changes. */
function mapItemColors(item: DiagramItem, resolve: Resolve): DiagramItem {
  const next = (color: string, variable: string): DiagramColorChoice => {
    const found = resolve(variable);
    return found ? { color: found.color, variable: found.reference } : { color };
  };
  const style = (value: DiagramStyle): DiagramStyle => {
    let result = value;
    if (value.strokeVariable !== undefined) {
      const choice = next(value.strokeColor, value.strokeVariable);
      if (choice.color !== value.strokeColor || choice.variable !== value.strokeVariable)
        result = setDiagramStroke(result, choice);
    }
    if (value.fillVariable !== undefined) {
      if (value.fillColor === null) return setDiagramFill(result, null);
      const choice = next(value.fillColor, value.fillVariable);
      if (choice.color !== value.fillColor || choice.variable !== value.fillVariable)
        result = setDiagramFill(result, choice);
    }
    return result;
  };
  const label = (value: DiagramLabel): DiagramLabel => {
    if (value.colorVariable === undefined) return value;
    const choice = next(value.color, value.colorVariable);
    return choice.color === value.color && choice.variable === value.colorVariable
      ? value
      : setDiagramLabelColor(value, choice);
  };
  let result = item;
  if (item.kind !== "group") {
    const changed = style(item.style);
    if (changed !== item.style) result = { ...item, style: changed };
  }
  if (result.kind === "connector") {
    if (result.label) {
      const text = label(result.label.text);
      if (text !== result.label.text) result = { ...result, label: { ...result.label, text } };
    }
    return result;
  }
  const entries = Object.entries(result.labels).map(
    ([slot, value]) => [slot, label(value)] as const,
  );
  return entries.some(([slot, value]) => value !== result.labels[slot as "inside"])
    ? { ...result, labels: Object.fromEntries(entries) }
    : result;
}

/** The nearest enclosing declaration of a module variable; group labels see their own group. */
function declarationFinder(document: DiagramDocument) {
  const groups = new Map(
    document.items
      .filter((item): item is DiagramGroup => item.kind === "group")
      .map((item) => [item.id, item]),
  );
  return (item: DiagramItem, name: string) => {
    let id = item.kind === "group" ? item.id : item.parentId;
    while (id !== null) {
      const group = groups.get(id);
      const variable = group?.colors?.find((color) => color.name === name);
      if (group && variable) return { owner: group.id, variable };
      id = group?.parentId ?? null;
    }
    return undefined;
  };
}

/** Refreshes stored colors from their variables and drops links that no longer resolve. */
export function resolveDiagramColors(document: DiagramDocument): DiagramDocument {
  const globals = new Map((document.colors ?? []).map((color) => [color.name, color.color]));
  let changed = false;
  const linked = document.items.map((item) => {
    if (item.kind !== "group" || !item.colors?.some((color) => color.global !== undefined))
      return item;
    const colors = item.colors.map((variable): DiagramColorVariable => {
      if (variable.global === undefined) return variable;
      const color = globals.get(variable.global);
      if (color === variable.color) return variable;
      return color === undefined
        ? { name: variable.name, color: variable.color }
        : { ...variable, color };
    });
    if (colors.every((color, index) => color === item.colors![index])) return item;
    changed = true;
    return { ...item, colors };
  });
  const base = changed ? { ...document, items: linked } : document;
  const find = declarationFinder(base);
  const items = linked.map((item) => {
    const result = mapItemColors(item, (reference) => {
      const color = reference.startsWith(GLOBAL_PREFIX)
        ? globals.get(reference.slice(GLOBAL_PREFIX.length))
        : find(item, reference)?.variable.color;
      return color === undefined ? null : { color, reference };
    });
    if (result !== item) changed = true;
    return result;
  });
  return changed ? { ...document, items } : document;
}

/** Before a group disappears, its linked variables become direct links to the diagram variable. */
export function releaseDiagramGroupColors(document: DiagramDocument, id: string): DiagramDocument {
  const find = declarationFinder(document);
  return {
    ...document,
    items: document.items.map((item) =>
      mapItemColors(item, (reference) => {
        const found = reference.startsWith(GLOBAL_PREFIX) ? undefined : find(item, reference);
        if (found?.owner !== id) return { reference, color: colorOf(item, reference) };
        return found.variable.global === undefined
          ? null
          : { reference: globalDiagramColor(found.variable.global), color: found.variable.color };
      }),
    ),
  };
}

/** Stored color of an untouched reference; every use of one reference in an item agrees. */
function colorOf(item: DiagramItem, reference: string): string {
  if (item.kind !== "group") {
    if (item.style.strokeVariable === reference) return item.style.strokeColor;
    if (item.style.fillVariable === reference && item.style.fillColor) return item.style.fillColor;
  }
  const labels =
    item.kind === "connector" ? (item.label ? [item.label.text] : []) : Object.values(item.labels);
  return labels.find((label) => label.colorVariable === reference)!.color;
}

export interface DiagramColorOption extends DiagramColorVariable {
  readonly reference: string;
  /** Declaring group, or null for the diagram. */
  readonly owner: string | null;
}

/** Variables usable inside a group, nearest first, followed by the diagram's own. */
export function availableDiagramColors(
  document: DiagramDocument,
  groupId: string | null,
): readonly DiagramColorOption[] {
  const result: DiagramColorOption[] = [];
  const seen = new Set<string>();
  const byId = new Map(document.items.map((item) => [item.id, item]));
  for (let id = groupId; id !== null; ) {
    const group = byId.get(id);
    if (group?.kind !== "group") break;
    for (const color of group.colors ?? []) {
      if (seen.has(color.name)) continue;
      seen.add(color.name);
      result.push({ ...color, reference: color.name, owner: group.id });
    }
    id = group.parentId;
  }
  for (const color of document.colors ?? [])
    result.push({ ...color, reference: globalDiagramColor(color.name), owner: null });
  return result;
}

export function applyDiagramColorCommand(
  document: DiagramDocument,
  command: DiagramColorCommand,
): DiagramDocument {
  const { owner } = command;
  const group = owner === null ? undefined : document.items.find((item) => item.id === owner);
  if (owner !== null && group?.kind !== "group") throw new Error("Unknown color variable owner");
  const colors = (group?.kind === "group" ? group.colors : document.colors) ?? [];
  const assign = (next: readonly DiagramColorVariable[], base = document): DiagramDocument => {
    if (owner === null) {
      const { colors: _previous, ...rest } = base;
      return next.length ? { ...rest, colors: next } : rest;
    }
    return {
      ...base,
      items: base.items.map((item) => {
        if (item.id !== owner || item.kind !== "group") return item;
        const { colors: _previous, ...rest } = item;
        return next.length ? { ...rest, colors: next } : rest;
      }),
    };
  };
  // A name shared along one nesting chain would silently redirect existing references.
  const checkName = (name: string) => {
    if (!isDiagramColorName(name))
      throw new Error("Color names start with a letter and use letters, digits, - or _");
    if (colors.some((color) => color.name === name))
      throw new Error(`Color variable #${name} already exists`);
    if (owner === null) return;
    const byId = new Map(document.items.map((item) => [item.id, item]));
    const within = (item: DiagramItem | undefined, ancestor: string): boolean => {
      for (let id = item?.id ?? null; id !== null; id = byId.get(id)?.parentId ?? null)
        if (id === ancestor) return true;
      return false;
    };
    if (
      document.items.some(
        (item) =>
          item.kind === "group" &&
          item.colors?.some((color) => color.name === name) &&
          (within(item, owner) || within(group, item.id)),
      )
    )
      throw new Error(`Color variable #${name} is already used by a nested or enclosing module`);
  };
  switch (command.kind) {
    case "set-color": {
      const { variable } = command;
      if (owner === null && variable.global !== undefined)
        throw new Error("A diagram color cannot link to another color");
      const index = colors.findIndex((color) => color.name === variable.name);
      if (index < 0) checkName(variable.name);
      return assign(
        index < 0 ? [...colors, variable] : colors.map((c, i) => (i === index ? variable : c)),
      );
    }
    case "remove-color":
      return assign(colors.filter((color) => color.name !== command.name));
    case "rename-color": {
      const { name, to } = command;
      if (name === to) return document;
      if (!colors.some((color) => color.name === name)) throw new Error("Unknown color variable");
      checkName(to);
      const find = declarationFinder(document);
      const renamed = colors.map((color) => (color.name === name ? { ...color, name: to } : color));
      const from = owner === null ? globalDiagramColor(name) : name;
      const target = owner === null ? globalDiagramColor(to) : to;
      const items = document.items.map((item) => {
        const result = mapItemColors(item, (reference) => ({
          color: colorOf(item, reference),
          reference:
            reference === from && (owner === null || find(item, name)?.owner === owner)
              ? target
              : reference,
        }));
        return owner === null && result.kind === "group" && result.colors
          ? {
              ...result,
              colors: result.colors.map((color) =>
                color.global === name ? { ...color, global: to } : color,
              ),
            }
          : result;
      });
      return assign(renamed, { ...document, items });
    }
  }
}
