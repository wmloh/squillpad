import type { CanonicalPoint, LabelGeometry } from "./canonical-format.js";
import type { ShapeBounds } from "./shape-geometry.js";

/** A conservative rectangular text region inside an arbitrary normalized polygon.
 * Each row is intersected with the polygon throughout the row, including vertex heights.
 */
export function labelLayoutBounds(geometry: LabelGeometry): ShapeBounds {
  const { width, height, region, text } = geometry;
  let bounds: ShapeBounds = { x: 0, y: 0, width, height };
  if (region !== undefined) {
    const steps = 24;
    const rows = Array.from({ length: steps }, (_, row) => {
      const top = row / steps;
      const bottom = (row + 1) / steps;
      const samples = [top + 1e-8, bottom - 1e-8];
      for (const [, y] of region) {
        if (y > top && y < bottom) samples.push(y - 1e-8, y + 1e-8);
      }
      const intervals = samples.map((y) => horizontalIntervals(region, y));
      return Array.from({ length: steps }, (_, column) =>
        intervals.every((list) =>
          list.some(
            ([left, right]) =>
              left <= column / steps + 1e-9 && right >= (column + 1) / steps - 1e-9,
          ),
        ),
      );
    });
    let best = { x: 0, y: 0, width: 0, height: 0 };
    for (let top = 0; top < steps; top++) {
      const columns = Array.from({ length: steps }, () => true);
      for (let bottom = top; bottom < steps; bottom++) {
        let start = 0;
        for (let column = 0; column < steps; column++) {
          columns[column] = columns[column]! && rows[bottom]![column]!;
          if (!columns[column]) {
            start = column + 1;
            continue;
          }
          const candidate = {
            x: start,
            y: top,
            width: column + 1 - start,
            height: bottom + 1 - top,
          };
          if (candidate.width * candidate.height > best.width * best.height) best = candidate;
        }
      }
    }
    bounds = {
      x: (best.x * width) / steps,
      y: (best.y * height) / steps,
      width: (best.width * width) / steps,
      height: (best.height * height) / steps,
    };
  }
  const padding = text.padding;
  return {
    x: bounds.x + Math.min(padding, bounds.width / 2),
    y: bounds.y + Math.min(padding, bounds.height / 2),
    width: Math.max(0, bounds.width - 2 * padding),
    height: Math.max(0, bounds.height - 2 * padding),
  };
}

function horizontalIntervals(
  region: readonly CanonicalPoint[],
  y: number,
): readonly (readonly [number, number])[] {
  const intersections: number[] = [];
  region.forEach(([x, startY], index) => {
    const [endX, endY] = region[(index + 1) % region.length]!;
    if (startY > y !== endY > y)
      intersections.push(x + ((endX - x) * (y - startY)) / (endY - startY));
  });
  intersections.sort((a, b) => a - b);
  const intervals: [number, number][] = [];
  for (let i = 1; i < intersections.length; i += 2)
    intervals.push([intersections[i - 1]!, intersections[i]!]);
  return intervals;
}
