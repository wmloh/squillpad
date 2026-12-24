import type { CanonicalPoint } from "./canonical-format.js";
import type {
  DiagramEndpoint,
  DiagramGeometry,
  DiagramItem,
  DiagramLabel,
  DiagramPathSegment,
  DiagramRoute,
  DiagramStyle,
} from "./diagram-model.js";

/**
 * Size of newly authored diagram content relative to the catalog's nominal dimensions, so it
 * matches other canvas elements at 100% zoom. Stored diagrams and custom modules keep their size.
 */
export const DIAGRAM_AUTHORING_SCALE = 1.5;

/** Nearest half unit; ties round down so the default 1.5 stroke scales to 2 rather than 2.5. */
const half = (value: number): number => Math.ceil(value * 2 - 0.5 - 1e-9) / 2;

/** Keeps rounded lengths positive where the original was. */
const cleanLength = (value: number): number => (value > 0 ? Math.max(0.5, half(value)) : value);

export function scaleDiagramLabel(label: DiagramLabel, scale: number): DiagramLabel {
  return {
    ...label,
    fontSize: label.fontSize * scale,
    minimumFontSize: label.minimumFontSize * scale,
    padding: label.padding * scale,
    frameScale: (label.frameScale ?? 1) * scale,
  };
}

/** Scaled typography on half units, for newly authored content. */
function authoredLabel(label: DiagramLabel, scale: number): DiagramLabel {
  const scaled = scaleDiagramLabel(label, scale);
  const fontSize = cleanLength(scaled.fontSize);
  return {
    ...scaled,
    fontSize,
    minimumFontSize: Math.min(fontSize, cleanLength(scaled.minimumFontSize)),
    padding: cleanLength(scaled.padding),
  };
}

/** Scaled stroke and dashes on half units, for newly authored content. */
export function authoredDiagramStyle(style: DiagramStyle, scale: number): DiagramStyle {
  const scaled = scaleDiagramStyle(style, scale);
  return {
    ...scaled,
    strokeWidth: cleanLength(scaled.strokeWidth),
    dash: scaled.dash.map(cleanLength),
  };
}

export function scaleDiagramStyle(style: DiagramStyle, scale: number): DiagramStyle {
  return {
    ...style,
    strokeWidth: style.strokeWidth * scale,
    dash: style.dash.map((length) => length * scale),
  };
}

/**
 * Scales a new item's local coordinates directly, leaving its transform free of a scale factor.
 * Typography and strokes land on half units; positions stay exact so parts keep their alignment.
 */
export function authoredDiagramItem(item: DiagramItem, scale: number): DiagramItem {
  const point = ([x, y]: CanonicalPoint): CanonicalPoint => [clean(x * scale), clean(y * scale)];
  const [a, b, c, d, e, f] = item.transform;
  const transform = [a, b, c, d, clean(e * scale), clean(f * scale)] as const;
  if (item.kind === "connector") {
    const endpoint = (value: DiagramEndpoint): DiagramEndpoint =>
      value.kind === "free" ? { ...value, point: point(value.point) } : value;
    return {
      ...item,
      transform,
      start: endpoint(item.start),
      end: endpoint(item.end),
      route: scaleRoute(item.route, point),
      style: authoredDiagramStyle(item.style, scale),
      ...(item.label
        ? {
            label: {
              ...item.label,
              text: authoredLabel(item.label.text, scale),
              offset: point(item.label.offset),
            },
          }
        : {}),
    };
  }
  const contents = {
    transform,
    labels: Object.fromEntries(
      Object.entries(item.labels).map(([slot, label]) => [slot, authoredLabel(label, scale)]),
    ),
    ports: item.ports.map((port) =>
      port.location.kind === "point"
        ? { ...port, location: { ...port.location, point: point(port.location.point) } }
        : port,
    ),
  };
  return item.kind === "group"
    ? { ...item, ...contents }
    : {
        ...item,
        ...contents,
        geometry: scaleGeometry(item.geometry, scale, point),
        style: authoredDiagramStyle(item.style, scale),
      };
}

/** Drops floating-point residue such as 27.999999999999996. */
const clean = (value: number): number => Number(value.toFixed(6));

type ScalePoint = (point: CanonicalPoint) => CanonicalPoint;

function scaleRoute(route: DiagramRoute, point: ScalePoint): DiagramRoute {
  switch (route.kind) {
    case "straight":
      return route;
    case "curved":
      return {
        ...route,
        knots: route.knots.map(point),
        controls: route.controls.map(([first, second]) => [point(first), point(second)] as const),
      };
    default:
      return { ...route, bends: route.bends.map(point) };
  }
}

function scaleSegment(segment: DiagramPathSegment, point: ScalePoint): DiagramPathSegment {
  switch (segment.kind) {
    case "line":
      return { ...segment, to: point(segment.to) };
    case "quadratic":
      return { ...segment, control: point(segment.control), to: point(segment.to) };
    case "cubic":
      return {
        ...segment,
        control1: point(segment.control1),
        control2: point(segment.control2),
        to: point(segment.to),
      };
  }
}

function scaleGeometry(
  geometry: DiagramGeometry,
  scale: number,
  point: ScalePoint,
): DiagramGeometry {
  switch (geometry.kind) {
    case "rectangle":
      return {
        ...geometry,
        width: clean(geometry.width * scale),
        height: clean(geometry.height * scale),
        radius: clean(geometry.radius * scale),
      };
    case "ellipse":
    case "text":
      return {
        ...geometry,
        width: clean(geometry.width * scale),
        height: clean(geometry.height * scale),
      };
    case "polygon":
      return {
        ...geometry,
        points: geometry.points.map(([x, y]) => [half(x * scale), half(y * scale)] as const),
      };
    case "path":
      return {
        ...geometry,
        start: point(geometry.start),
        segments: geometry.segments.map((segment) => scaleSegment(segment, point)),
      };
    case "junction":
      return { ...geometry, radius: geometry.radius * scale };
  }
}
