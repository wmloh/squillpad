import type { CanonicalPoint } from "./canonical-format.js";

export const DIAGRAM_DOCUMENT_VERSION = 1 as const;

/** SVG-style affine matrix: [a,b,c,d,e,f] maps (x,y) to (ax+cy+e,bx+dy+f). */
export type DiagramTransform = readonly [number, number, number, number, number, number];
export const DIAGRAM_IDENTITY: DiagramTransform = [1, 0, 0, 1, 0, 0];

export interface DiagramDocument {
  readonly version: typeof DIAGRAM_DOCUMENT_VERSION;
  /** Sibling stacking order is back to front. Parents need not precede their children. */
  readonly items: readonly DiagramItem[];
  /** Diagram-wide color variables, available to every item and module variable. */
  readonly colors?: readonly DiagramColorVariable[];
}

export interface DiagramColorVariable {
  readonly name: string;
  readonly color: string;
  /** Name of the diagram variable that a module variable follows; `color` mirrors it. */
  readonly global?: string;
}

interface DiagramItemBase {
  readonly id: string;
  readonly parentId: string | null;
  /** Maps the item's local geometry into its parent coordinate system. */
  readonly transform: DiagramTransform;
}

export interface DiagramStyle {
  readonly strokeColor: string;
  readonly strokeWidth: number;
  readonly fillColor: string | null;
  readonly opacity: number;
  readonly dash: readonly number[];
  /** Color variable references; the colors above mirror them. */
  readonly strokeVariable?: string;
  readonly fillVariable?: string;
}

export type DiagramMarker = "none" | "arrow" | "triangle" | "circle" | "diamond" | "bar";

export interface DiagramLabel {
  /** Plain text with inline/display math delimiters, preserved even when math is invalid. */
  readonly source: string;
  readonly color: string;
  readonly colorVariable?: string;
  /** Typography uses diagram-world units; the item transform applies to its layout region. */
  readonly fontSize: number;
  readonly minimumFontSize: number;
  readonly alignment: "left" | "center" | "right";
  readonly wrap: boolean;
  readonly fit: boolean;
  readonly rotateWithItem: boolean;
  readonly padding: number;
  /** Scales the default annotation frame dimensions along with the typography. */
  readonly frameScale?: number;
}

export type DiagramLabelSlot = "inside" | "above" | "below";
export type DiagramLabels = Readonly<Partial<Record<DiagramLabelSlot, DiagramLabel>>>;

export type DiagramPathSegment =
  | { readonly kind: "line"; readonly to: CanonicalPoint }
  | { readonly kind: "quadratic"; readonly control: CanonicalPoint; readonly to: CanonicalPoint }
  | {
      readonly kind: "cubic";
      readonly control1: CanonicalPoint;
      readonly control2: CanonicalPoint;
      readonly to: CanonicalPoint;
    };

export type DiagramGeometry =
  | {
      readonly kind: "rectangle";
      readonly width: number;
      readonly height: number;
      readonly radius: number;
    }
  | { readonly kind: "ellipse" | "text"; readonly width: number; readonly height: number }
  | { readonly kind: "polygon"; readonly points: readonly CanonicalPoint[] }
  | {
      readonly kind: "path";
      readonly start: CanonicalPoint;
      readonly segments: readonly DiagramPathSegment[];
      readonly closed: boolean;
    }
  | { readonly kind: "junction"; readonly radius: number };

/** Parameter along a primitive outline (segment ordering is defined by its geometry). */
export interface DiagramPerimeter {
  readonly segment: number;
  readonly t: number;
}

export type DiagramPortLocation =
  /** Fixed point in the owning module's local coordinate system. */
  | { readonly kind: "point"; readonly point: CanonicalPoint }
  /** Normalized position within the owning module's local geometry bounds. */
  | { readonly kind: "relative"; readonly point: CanonicalPoint }
  | { readonly kind: "perimeter"; readonly perimeter: DiagramPerimeter }
  | { readonly kind: "binding"; readonly itemId: string; readonly portId: string };

export interface DiagramPort {
  /** Port IDs are scoped to their owning node or group. */
  readonly id: string;
  readonly name: string;
  readonly role: "input" | "output" | "either";
  readonly location: DiagramPortLocation;
  readonly direction?: CanonicalPoint;
}

interface DiagramModuleBase extends DiagramItemBase {
  readonly ports: readonly DiagramPort[];
  readonly labels: DiagramLabels;
}

export interface DiagramNode extends DiagramModuleBase {
  readonly kind: "node";
  readonly geometry: DiagramGeometry;
  readonly style: DiagramStyle;
}

export interface DiagramGroup extends DiagramModuleBase {
  readonly kind: "group";
  /** Color variables for this module's contents. */
  readonly colors?: readonly DiagramColorVariable[];
}

export type DiagramModule = DiagramNode | DiagramGroup;

export type DiagramEndpoint =
  | { readonly kind: "free"; readonly point: CanonicalPoint }
  | { readonly kind: "port"; readonly itemId: string; readonly portId: string }
  | { readonly kind: "perimeter"; readonly itemId: string; readonly perimeter: DiagramPerimeter };

/** Free endpoints and route control points are in the connector's local coordinates. */
export type DiagramRoute =
  | { readonly kind: "straight" }
  | { readonly kind: "orthogonal"; readonly bends: readonly CanonicalPoint[] }
  | { readonly kind: "polyline"; readonly bends: readonly CanonicalPoint[] }
  | {
      readonly kind: "curved";
      /** Explicit cubic handles; each segment ends at a knot except the final segment. */
      readonly knots: readonly CanonicalPoint[];
      readonly controls: readonly (readonly [CanonicalPoint, CanonicalPoint])[];
    };

export interface DiagramConnector extends DiagramItemBase {
  readonly kind: "connector";
  readonly start: DiagramEndpoint;
  readonly end: DiagramEndpoint;
  readonly route: DiagramRoute;
  readonly style: DiagramStyle;
  readonly startMarker: DiagramMarker;
  readonly endMarker: DiagramMarker;
  readonly label?: {
    readonly text: DiagramLabel;
    /** Arc-length fraction along the connector-local routed path, with a local offset. */
    readonly t: number;
    readonly offset: CanonicalPoint;
  };
}

export type DiagramItem = DiagramModule | DiagramConnector;

export function emptyDiagram(): DiagramDocument {
  return { version: DIAGRAM_DOCUMENT_VERSION, items: [] };
}

export function composeDiagramTransforms(
  [a, b, c, d, e, f]: DiagramTransform,
  [g, h, i, j, k, l]: DiagramTransform,
): DiagramTransform {
  return [
    a * g + c * h,
    b * g + d * h,
    a * i + c * j,
    b * i + d * j,
    a * k + c * l + e,
    b * k + d * l + f,
  ];
}

export function invertDiagramTransform([a, b, c, d, e, f]: DiagramTransform): DiagramTransform {
  const determinant = a * d - b * c;
  if (!Number.isFinite(determinant) || determinant === 0) {
    throw new Error("Diagram transform must be invertible");
  }
  return [
    d / determinant,
    -b / determinant,
    -c / determinant,
    a / determinant,
    (c * f - d * e) / determinant,
    (b * e - a * f) / determinant,
  ];
}

export function transformDiagramPoint(
  [a, b, c, d, e, f]: DiagramTransform,
  [x, y]: CanonicalPoint,
): CanonicalPoint {
  return [a * x + c * y + e, b * x + d * y + f];
}

/** Builds world transforms once for a validated document, including nested skew and reflection. */
export function diagramWorldTransforms(
  document: DiagramDocument,
): ReadonlyMap<string, DiagramTransform> {
  const items = new Map(document.items.map((item) => [item.id, item]));
  const transforms = new Map<string, DiagramTransform>();
  function resolve(item: DiagramItem): DiagramTransform {
    const existing = transforms.get(item.id);
    if (existing) return existing;
    const parent = item.parentId === null ? DIAGRAM_IDENTITY : resolve(items.get(item.parentId)!);
    const world = composeDiagramTransforms(parent, item.transform);
    transforms.set(item.id, world);
    return world;
  }
  for (const item of document.items) resolve(item);
  return transforms;
}
