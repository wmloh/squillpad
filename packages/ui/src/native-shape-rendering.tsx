import { useLayoutEffect, useMemo, useRef, useState } from "react";
import katex from "katex";
import {
  labelLayoutBounds,
  pathMarkerOutlines,
  pointShapeSvgPath,
  rotatePoint,
  type CanvasBounds,
  type CanonicalPoint,
  type LabelGeometry,
  type PointShapeRecord,
  type ShapeCanvasRecord,
} from "@squillpad/core-model";

export function NativePointShape({
  element,
  bounds,
}: {
  readonly element: PointShapeRecord;
  readonly bounds: CanvasBounds;
}) {
  const { style, geometry } = element;
  return (
    <svg
      className="canvas-vector"
      viewBox={`0 0 ${bounds.width} ${bounds.height}`}
      preserveAspectRatio="none"
    >
      <g opacity={style.opacity}>
        <path
          d={pointShapeSvgPath(element, bounds)}
          fill={geometry.kind === "path" && !geometry.closed ? "none" : (style.fillColor ?? "none")}
          stroke={style.strokeColor}
          strokeWidth={style.strokeWidth}
          strokeDasharray={style.dash?.join(" ")}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        {pathMarkerOutlines(element).map((points, index) => (
          <polygon
            key={index}
            fill={style.strokeColor}
            points={points.map((p) => `${p.x - bounds.x},${p.y - bounds.y}`).join(" ")}
          />
        ))}
      </g>
    </svg>
  );
}

function escapeText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** Plain text, inline math and display math; do not interpret label text as HTML. */
export function nativeLabelHtml(source: string): string {
  const expression = /\$\$([\s\S]+?)\$\$|(?<!\\)\$([^$\n]+?)\$/gu;
  let html = "";
  let cursor = 0;
  for (const match of source.matchAll(expression)) {
    html += escapeText(source.slice(cursor, match.index));
    const math = match[1] ?? match[2]!;
    try {
      html += katex.renderToString(math, {
        displayMode: match[1] !== undefined,
        throwOnError: true,
        trust: false,
        output: "html",
      });
    } catch {
      html += escapeText(match[0]);
    }
    cursor = match.index + match[0].length;
  }
  return html + escapeText(source.slice(cursor));
}

export interface LabelFrame {
  readonly bounds: CanvasBounds;
  readonly rotation: number;
  readonly center: { readonly x: number; readonly y: number };
}

export function nativeLabelFrame(
  geometry: LabelGeometry,
  position: CanonicalPoint,
  origin: CanvasBounds,
): LabelFrame {
  const { width, height, rotation = 0, text } = geometry;
  const left = position[0] - origin.x;
  const top = position[1] - origin.y;
  const center = { x: left + width / 2, y: top + height / 2 };
  if (rotation !== 0 && !text.rotateWithItem) {
    const outline = geometry.region ?? [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ];
    const normalized = outline.map(([x, y]) => {
      const p = rotatePoint({ x: left + x * width, y: top + y * height }, center, rotation);
      return [
        (p.x - (center.x - origin.width / 2)) / origin.width,
        (p.y - (center.y - origin.height / 2)) / origin.height,
      ] as const;
    });
    const layout = labelLayoutBounds({
      ...geometry,
      width: origin.width,
      height: origin.height,
      region: normalized,
    });
    return {
      bounds: {
        ...layout,
        x: layout.x + center.x - origin.width / 2,
        y: layout.y + center.y - origin.height / 2,
      },
      rotation: 0,
      center,
    };
  }
  const layout = labelLayoutBounds(geometry);
  return { bounds: { ...layout, x: left + layout.x, y: top + layout.y }, rotation, center };
}

/** Measures rendered text and math at the current font size and searches down to the readable minimum. */
export function fitNativeLabel(
  content: HTMLElement,
  text: LabelGeometry["text"],
  width: number,
  height: number,
): boolean {
  const fits = (size: number) => {
    content.style.fontSize = `${size}px`;
    return (
      width > 0 &&
      height > 0 &&
      content.scrollWidth <= width + 1 &&
      content.scrollHeight <= height + 1
    );
  };
  if (fits(text.fontSize)) return false;
  if (!text.fit || !fits(text.minimumFontSize)) return true;
  let low = text.minimumFontSize;
  let high = text.fontSize;
  for (let i = 0; i < 12; i++) {
    const middle = (low + high) / 2;
    if (fits(middle)) low = middle;
    else high = middle;
  }
  fits(low);
  return false;
}

export function NativeLabel({
  element,
  bounds,
}: {
  readonly element: ShapeCanvasRecord & { readonly geometry: LabelGeometry };
  readonly bounds: CanvasBounds;
}) {
  const { geometry, position } = element;
  const { text } = geometry;
  const { x, y, width, height } = bounds;
  const frame = useMemo(
    () => nativeLabelFrame(geometry, position, { x, y, width, height }),
    [geometry, position, x, y, width, height],
  );
  const html = useMemo(() => nativeLabelHtml(text.source), [text.source]);
  const content = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);
  const region = frame.bounds;
  useLayoutEffect(() => {
    let active = true;
    const fit = () => {
      if (active && content.current)
        setOverflow(fitNativeLabel(content.current, text, region.width, region.height));
    };
    fit();
    void document.fonts?.ready.then(fit);
    return () => {
      active = false;
    };
  }, [html, text, region.width, region.height]);
  return (
    <svg
      className="canvas-vector"
      viewBox={`0 0 ${bounds.width} ${bounds.height}`}
      preserveAspectRatio="none"
      aria-label={text.source}
      data-label-overflow={overflow || undefined}
    >
      <g
        opacity={element.style.opacity}
        transform={
          frame.rotation
            ? `rotate(${frame.rotation} ${frame.center.x} ${frame.center.y})`
            : undefined
        }
      >
        <foreignObject x={region.x} y={region.y} width={region.width} height={region.height}>
          <div
            style={{
              width: "100%",
              height: "100%",
              display: "flex",
              flexDirection: "column",
              justifyContent: overflow ? "start" : "center",
              overflow: "hidden",
            }}
          >
            <div
              ref={content}
              style={{
                width: "100%",
                flexShrink: 0,
                fontFamily: "sans-serif",
                fontSize: text.fontSize,
                color: text.color,
                textAlign: text.alignment,
                lineHeight: 1.25,
                whiteSpace: text.wrap ? "pre-wrap" : "pre",
                overflowWrap: text.wrap ? "anywhere" : "normal",
              }}
              dangerouslySetInnerHTML={{ __html: html }}
            />
          </div>
        </foreignObject>
        {overflow && (
          <g>
            <title>Label overflow. Enlarge the shape or adjust its label fitting.</title>
            <text
              x={region.x + region.width}
              y={region.y + region.height}
              textAnchor="end"
              fontSize={Math.min(14, text.fontSize)}
              fill={text.color}
            >
              …
            </text>
          </g>
        )}
      </g>
    </svg>
  );
}
