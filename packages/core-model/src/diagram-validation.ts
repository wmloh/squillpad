import {
  DIAGRAM_DOCUMENT_VERSION,
  diagramWorldTransforms,
  invertDiagramTransform,
  transformDiagramPoint,
  type DiagramDocument,
  type DiagramEndpoint,
  type DiagramItem,
  type DiagramModule,
  type DiagramPerimeter,
  type DiagramTransform,
} from "./diagram-model.js";
import type { CanonicalPoint } from "./canonical-format.js";
import {
  DIAGRAM_COLOR_VARIABLES_MAX,
  isDiagramColorName,
  isDiagramColorReference,
} from "./diagram-colors.js";
import { isHexColor, isIntegerInRange, isUnitInterval } from "./value-normalization.js";

export const DIAGRAM_LIMITS = {
  items: 4096,
  depth: 32,
  ports: 128,
  pathSegments: 2048,
  coordinate: 1_000_000_000,
  labelLength: 16_384,
  totalValues: 1_000_000,
} as const;

export class DiagramValidationError extends Error {
  constructor(
    readonly path: string,
    message: string,
  ) {
    super(`${path}: ${message}`);
    this.name = "DiagramValidationError";
  }
}

function requireValue(condition: unknown, path: string, message: string): asserts condition {
  if (!condition) throw new DiagramValidationError(path, message);
}

function record(
  value: unknown,
  path: string,
  required: readonly string[],
  optional: readonly string[] = [],
): Record<string, unknown> {
  requireValue(
    value !== null && typeof value === "object" && !Array.isArray(value),
    path,
    "expected an object",
  );
  const object = value as Record<string, unknown>;
  requireValue(
    required.every((key) => Object.hasOwn(object, key)) &&
      Object.keys(object).every((key) => required.includes(key) || optional.includes(key)),
    path,
    "missing or unexpected fields",
  );
  return object;
}

function list(value: unknown, path: string, maximum: number, minimum = 0): unknown[] {
  requireValue(
    Array.isArray(value) && value.length >= minimum && value.length <= maximum,
    path,
    "invalid array length",
  );
  for (let i = 0; i < value.length; i++)
    requireValue(Object.hasOwn(value, i), path, "sparse array");
  return value as unknown[];
}

function number(
  value: unknown,
  path: string,
  minimum = -DIAGRAM_LIMITS.coordinate,
  maximum: number = DIAGRAM_LIMITS.coordinate,
): asserts value is number {
  requireValue(
    typeof value === "number" && Number.isFinite(value) && value >= minimum && value <= maximum,
    path,
    "number outside supported range",
  );
}

function id(value: unknown, path: string): asserts value is string {
  requireValue(
    typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/u.test(value),
    path,
    "invalid local ID",
  );
}

function text(value: unknown, path: string, maximum: number): void {
  // Allow multiline source and tabs. Other C0/C1 controls have no label meaning.
  requireValue(
    typeof value === "string" &&
      value.length <= maximum &&
      !Array.from(value).some((character) => {
        const code = character.charCodeAt(0);
        return (
          (code < 32 && code !== 9 && code !== 10 && code !== 13) || (code >= 127 && code <= 159)
        );
      }),
    path,
    "invalid text",
  );
}

function enumeration(value: unknown, path: string, allowed: readonly string[]): void {
  requireValue(typeof value === "string" && allowed.includes(value), path, "unsupported value");
}

function boolean(value: unknown, path: string): void {
  requireValue(typeof value === "boolean", path, "expected boolean");
}

function point(value: unknown, path: string): void {
  list(value, path, 2, 2).forEach((coordinate, index) => number(coordinate, `${path}[${index}]`));
}

function transform(value: unknown, path: string): asserts value is DiagramTransform {
  list(value, path, 6, 6).forEach((entry, index) => number(entry, `${path}[${index}]`));
  const matrix = value as DiagramTransform;
  const [a, b, c, d] = matrix;
  const determinant = a * d - b * c;
  requireValue(Number.isFinite(determinant) && determinant !== 0, path, "singular transform");
  requireValue(
    invertDiagramTransform(matrix).every(
      (entry) => Number.isFinite(entry) && Math.abs(entry) <= DIAGRAM_LIMITS.coordinate,
    ),
    path,
    "unstable inverse transform",
  );
}

function colorReference(value: unknown, path: string): void {
  requireValue(
    value === undefined || isDiagramColorReference(value),
    path,
    "invalid color variable reference",
  );
}

function colorVariables(value: unknown, path: string, optional: readonly string[] = []): void {
  if (value === undefined) return;
  const names = list(value, path, DIAGRAM_COLOR_VARIABLES_MAX).map((entry, index) => {
    const object = record(entry, `${path}[${index}]`, ["name", "color"], optional);
    requireValue(isDiagramColorName(object.name), path, "invalid color variable name");
    requireValue(isHexColor(object.color), path, "invalid color variable");
    requireValue(
      object.global === undefined || isDiagramColorName(object.global),
      path,
      "invalid linked color variable",
    );
    return object.name;
  });
  requireValue(new Set(names).size === names.length, path, "duplicate color variable");
}

function style(value: unknown, path: string): void {
  const object = record(
    value,
    path,
    ["strokeColor", "strokeWidth", "fillColor", "opacity", "dash"],
    ["strokeVariable", "fillVariable"],
  );
  colorReference(object.strokeVariable, path);
  colorReference(object.fillVariable, path);
  requireValue(isHexColor(object.strokeColor), path, "invalid stroke color");
  requireValue(
    object.fillColor === null || isHexColor(object.fillColor),
    path,
    "invalid fill color",
  );
  requireValue(isUnitInterval(object.opacity), path, "invalid opacity");
  number(object.strokeWidth, path, 0, 10_000);
  list(object.dash, path, 32).forEach((entry) => number(entry, path, 0.001, 10_000));
}

function label(value: unknown, path: string): void {
  const object = record(
    value,
    path,
    [
      "source",
      "color",
      "fontSize",
      "minimumFontSize",
      "alignment",
      "wrap",
      "fit",
      "rotateWithItem",
      "padding",
    ],
    ["frameScale", "colorVariable"],
  );
  colorReference(object.colorVariable, path);
  text(object.source, path, DIAGRAM_LIMITS.labelLength);
  requireValue(isHexColor(object.color), path, "invalid label color");
  number(object.fontSize, path, 0.1, 10_000);
  number(object.minimumFontSize, path, 0.1, object.fontSize);
  number(object.padding, path, 0, 10_000);
  if (object.frameScale !== undefined) number(object.frameScale, path, 0.000001);
  enumeration(object.alignment, path, ["left", "center", "right"]);
  [object.wrap, object.fit, object.rotateWithItem].forEach((value) => boolean(value, path));
}

function geometry(value: unknown, path: string): void {
  const kind = (value as { kind?: unknown } | null)?.kind;
  switch (kind) {
    case "rectangle":
    case "ellipse":
    case "text": {
      const object = record(value, path, [
        "kind",
        "width",
        "height",
        ...(kind === "rectangle" ? ["radius"] : []),
      ]);
      number(object.width, path, 0.001);
      number(object.height, path, 0.001);
      if (kind === "rectangle")
        number(object.radius, path, 0, Math.min(object.width, object.height) / 2);
      break;
    }
    case "polygon": {
      const object = record(value, path, ["kind", "points"]);
      const vertices = list(object.points, path, DIAGRAM_LIMITS.pathSegments, 3);
      vertices.forEach((entry) => point(entry, path));
      const [first, ...rest] = vertices as CanonicalPoint[];
      const origin = first!;
      const second = rest.find(([x, y]) => x !== origin[0] || y !== origin[1]);
      requireValue(
        second &&
          rest.some(
            ([x, y]) =>
              (second[0] - origin[0]) * (y - origin[1]) !==
              (second[1] - origin[1]) * (x - origin[0]),
          ),
        path,
        "polygon must span an area",
      );
      break;
    }
    case "path": {
      const object = record(value, path, ["kind", "start", "segments", "closed"]);
      point(object.start, path);
      boolean(object.closed, path);
      list(object.segments, path, DIAGRAM_LIMITS.pathSegments, 1).forEach((entry, index) => {
        const segmentPath = `${path}.segments[${index}]`;
        const kind = (entry as { kind?: unknown } | null)?.kind;
        enumeration(kind, segmentPath, ["line", "quadratic", "cubic"]);
        const controls =
          kind === "quadratic" ? ["control"] : kind === "cubic" ? ["control1", "control2"] : [];
        const segment = record(entry, segmentPath, ["kind", "to", ...controls]);
        point(segment.to, segmentPath);
        controls.forEach((key) => point(segment[key], segmentPath));
      });
      break;
    }
    case "junction":
      number(record(value, path, ["kind", "radius"]).radius, path, 0, 10_000);
      break;
    default:
      throw new DiagramValidationError(path, "unsupported geometry");
  }
}

function perimeter(value: unknown, path: string): void {
  const object = record(value, path, ["segment", "t"]);
  requireValue(
    isIntegerInRange(object.segment, 0, DIAGRAM_LIMITS.pathSegments),
    path,
    "invalid perimeter segment",
  );
  requireValue(isUnitInterval(object.t), path, "invalid perimeter parameter");
}

function port(value: unknown, path: string): void {
  const object = record(value, path, ["id", "name", "role", "location"], ["direction"]);
  id(object.id, path);
  text(object.name, path, 128);
  requireValue(
    typeof object.name === "string" && object.name.trim().length > 0,
    path,
    "port name is empty",
  );
  enumeration(object.role, path, ["input", "output", "either"]);
  if (Object.hasOwn(object, "direction")) {
    point(object.direction, path);
    requireValue(
      (object.direction as number[]).some((entry) => entry !== 0),
      path,
      "zero port direction",
    );
  }
  const kind = (object.location as { kind?: unknown } | null)?.kind;
  if (kind === "point") point(record(object.location, path, ["kind", "point"]).point, path);
  else if (kind === "relative") {
    const location = record(object.location, path, ["kind", "point"]);
    requireValue(
      list(location.point, path, 2, 2).every(isUnitInterval),
      path,
      "invalid normalized port",
    );
  } else if (kind === "perimeter")
    perimeter(record(object.location, path, ["kind", "perimeter"]).perimeter, path);
  else if (kind === "binding") {
    const location = record(object.location, path, ["kind", "itemId", "portId"]);
    id(location.itemId, path);
    id(location.portId, path);
  } else throw new DiagramValidationError(path, "invalid port location");
}

function endpoint(value: unknown, path: string): void {
  const kind = (value as { kind?: unknown } | null)?.kind;
  if (kind === "free") point(record(value, path, ["kind", "point"]).point, path);
  else if (kind === "port") {
    const object = record(value, path, ["kind", "itemId", "portId"]);
    id(object.itemId, path);
    id(object.portId, path);
  } else if (kind === "perimeter") {
    const object = record(value, path, ["kind", "itemId", "perimeter"]);
    id(object.itemId, path);
    perimeter(object.perimeter, path);
  } else throw new DiagramValidationError(path, "invalid connector endpoint");
}

function route(value: unknown, path: string): void {
  const kind = (value as { kind?: unknown } | null)?.kind;
  if (kind === "straight") record(value, path, ["kind"]);
  else if (kind === "orthogonal" || kind === "polyline") {
    list(
      record(value, path, ["kind", "bends"]).bends,
      path,
      DIAGRAM_LIMITS.pathSegments - Number(kind === "polyline"),
    ).forEach((entry) => point(entry, path));
  } else if (kind === "curved") {
    const object = record(value, path, ["kind", "knots", "controls"]);
    const knots = list(object.knots, path, DIAGRAM_LIMITS.pathSegments - 1);
    knots.forEach((entry) => point(entry, path));
    const controls = list(object.controls, path, DIAGRAM_LIMITS.pathSegments);
    requireValue(
      controls.length === knots.length + 1,
      path,
      "expected one control pair per curved segment",
    );
    controls.forEach((entry) => list(entry, path, 2, 2).forEach((entry) => point(entry, path)));
  } else throw new DiagramValidationError(path, "invalid connector route");
}

function item(value: unknown, path: string): void {
  const kind = (value as { kind?: unknown } | null)?.kind;
  const base = ["kind", "id", "parentId", "transform"];
  enumeration(kind, path, ["node", "group", "connector"]);
  const object =
    kind === "connector"
      ? record(
          value,
          path,
          [...base, "start", "end", "route", "style", "startMarker", "endMarker"],
          ["label"],
        )
      : record(
          value,
          path,
          [...base, "ports", "labels", ...(kind === "node" ? ["geometry", "style"] : [])],
          kind === "group" ? ["colors"] : [],
        );
  if (kind === "group") colorVariables(object.colors, `${path}.colors`, ["global"]);
  id(object.id, path);
  if (object.parentId !== null) id(object.parentId, path);
  transform(object.transform, `${path}.transform`);
  if (kind === "connector") {
    endpoint(object.start, `${path}.start`);
    endpoint(object.end, `${path}.end`);
    route(object.route, `${path}.route`);
    style(object.style, `${path}.style`);
    const markers = ["none", "arrow", "triangle", "circle", "diamond", "bar"];
    enumeration(object.startMarker, path, markers);
    enumeration(object.endMarker, path, markers);
    if (Object.hasOwn(object, "label")) {
      const annotation = record(object.label, path, ["text", "t", "offset"]);
      label(annotation.text, path);
      requireValue(isUnitInterval(annotation.t), path, "invalid connector label position");
      point(annotation.offset, path);
    }
  } else {
    list(object.ports, `${path}.ports`, DIAGRAM_LIMITS.ports).forEach((entry, index) =>
      port(entry, `${path}.ports[${index}]`),
    );
    const labels = record(object.labels, `${path}.labels`, [], ["inside", "above", "below"]);
    Object.entries(labels).forEach(([slot, value]) => label(value, `${path}.labels.${slot}`));
    if (kind === "node") {
      geometry(object.geometry, `${path}.geometry`);
      style(object.style, `${path}.style`);
    }
  }
}

/** Outlines use clockwise segments starting at the top edge; polygon/path order is source order. */
export function diagramPerimeterSegmentCount(module: DiagramModule): number {
  if (module.kind === "group") return 4;
  const geometry = module.geometry;
  switch (geometry.kind) {
    case "rectangle":
      return geometry.radius > 0 ? 8 : 4;
    case "text":
      return 4;
    case "ellipse":
    case "junction":
      return 1;
    case "polygon":
      return geometry.points.length;
    case "path":
      return geometry.segments.length + Number(geometry.closed);
  }
}

function checkPerimeter(module: DiagramModule, position: DiagramPerimeter, path: string): void {
  requireValue(
    position.segment < diagramPerimeterSegmentCount(module),
    path,
    "perimeter segment does not exist",
  );
}

function localGeometryPoints(item: DiagramItem): CanonicalPoint[] {
  if (item.kind === "connector") {
    const points: CanonicalPoint[] = [];
    if (item.start.kind === "free") points.push(item.start.point);
    if (item.end.kind === "free") points.push(item.end.point);
    if (item.route.kind === "orthogonal" || item.route.kind === "polyline")
      points.push(...item.route.bends);
    if (item.route.kind === "curved") {
      points.push(...item.route.knots, ...item.route.controls.flat());
    }
    return points;
  }
  const points = item.ports.flatMap((port) =>
    port.location.kind === "point" ? [port.location.point] : [],
  );
  if (item.kind === "group") return points;
  const geometry = item.geometry;
  switch (geometry.kind) {
    case "rectangle":
    case "ellipse":
    case "text":
      points.push(
        [0, 0],
        [geometry.width, 0],
        [0, geometry.height],
        [geometry.width, geometry.height],
      );
      break;
    case "polygon":
      points.push(...geometry.points);
      break;
    case "path":
      points.push(geometry.start);
      for (const segment of geometry.segments) {
        points.push(segment.to);
        if (segment.kind === "quadratic") points.push(segment.control);
        if (segment.kind === "cubic") points.push(segment.control1, segment.control2);
      }
      break;
    case "junction": {
      const r = geometry.radius;
      points.push([-r, -r], [-r, r], [r, -r], [r, r]);
      break;
    }
  }
  return points;
}

/** Throws with a field path for malformed or unsupported document data. */
export function assertDiagramDocument(value: unknown): asserts value is DiagramDocument {
  const object = record(value, "$", ["version", "items"], ["colors"]);
  colorVariables(object.colors, "$.colors");
  requireValue(
    object.version === DIAGRAM_DOCUMENT_VERSION,
    "$.version",
    "unsupported diagram version",
  );
  const items = list(object.items, "$.items", DIAGRAM_LIMITS.items);
  // Bound the aggregate size and reject cycles, exotic values and excessive nesting before parsing.
  let budget = DIAGRAM_LIMITS.totalValues as number;
  const visit = (entry: unknown, depth: number): void => {
    budget -= typeof entry === "string" ? 1 + entry.length : 1;
    requireValue(budget >= 0 && depth <= 24, "$", "diagram data too large or deeply nested");
    if (entry !== null && typeof entry === "object") {
      requireValue(
        Array.isArray(entry) ||
          Object.getPrototypeOf(entry) === Object.prototype ||
          Object.getPrototypeOf(entry) === null,
        "$",
        "expected JSON data",
      );
      Object.values(entry).forEach((child) => visit(child, depth + 1));
    } else {
      requireValue(
        entry === null || ["string", "number", "boolean"].includes(typeof entry),
        "$",
        "expected JSON data",
      );
    }
  };
  visit(value, 0);
  items.forEach((entry, index) => item(entry, `$.items[${index}]`));
  const document = value as DiagramDocument;
  const byId = new Map(document.items.map((item) => [item.id, item]));
  requireValue(byId.size === items.length, "$.items", "duplicate item ID");
  const ancestors = new Map<string, Set<string>>();
  for (const entry of document.items) {
    const parents = new Set<string>();
    let parentId = entry.parentId;
    while (parentId !== null) {
      const parent = byId.get(parentId);
      requireValue(parent?.kind === "group", entry.id, "parent must be a group");
      requireValue(parentId !== entry.id && !parents.has(parentId), entry.id, "cyclic group tree");
      parents.add(parentId);
      requireValue(parents.size <= DIAGRAM_LIMITS.depth, entry.id, "group nesting too deep");
      parentId = parent.parentId;
    }
    ancestors.set(entry.id, parents);
    if (entry.kind !== "connector") {
      requireValue(
        new Set(entry.ports.map((port) => port.id)).size === entry.ports.length,
        entry.id,
        "duplicate port ID",
      );
    }
  }
  function checkEndpoint(endpoint: DiagramEndpoint, path: string): void {
    if (endpoint.kind === "free") return;
    const target = byId.get(endpoint.itemId);
    requireValue(target && target.kind !== "connector", path, "unknown module attachment");
    if (endpoint.kind === "port")
      requireValue(
        target.ports.some((port) => port.id === endpoint.portId),
        path,
        "unknown port",
      );
    else checkPerimeter(target, endpoint.perimeter, path);
  }
  for (const entry of document.items) {
    if (entry.kind === "connector") {
      checkEndpoint(entry.start, `${entry.id}.start`);
      checkEndpoint(entry.end, `${entry.id}.end`);
    } else {
      for (const port of entry.ports) {
        const path = `${entry.id}.ports.${port.id}`;
        const location = port.location;
        if (location.kind === "perimeter") checkPerimeter(entry, location.perimeter, path);
        if (location.kind === "binding") {
          requireValue(
            entry.kind === "group" && ancestors.get(location.itemId)?.has(entry.id),
            path,
            "bound port must belong to a descendant module",
          );
          checkEndpoint({ kind: "port", itemId: location.itemId, portId: location.portId }, path);
        }
      }
    }
  }
  for (const [id, world] of diagramWorldTransforms(document)) {
    transform(world, `${id}.worldTransform`);
    for (const local of localGeometryPoints(byId.get(id)!)) {
      point(transformDiagramPoint(world, local), `${id}.worldGeometry`);
    }
  }
}

export function isDiagramDocument(value: unknown): value is DiagramDocument {
  try {
    assertDiagramDocument(value);
    return true;
  } catch (error) {
    if (error instanceof DiagramValidationError) return false;
    throw error;
  }
}
