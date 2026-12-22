import { useState, useMemo } from "react";
import {
  DIAGRAM_AUTHORING_SCALE,
  createDiagramMatrix,
  createDiagramMatrixSpec,
  diagramChildren,
  availableDiagramColors,
  diagramMaskActive,
  DIAGRAM_MASK_VARIABLES,
  setDiagramFill,
  DIAGRAM_LIGHT_PALETTE,
  type DiagramDocument,
  type DiagramNode,
  type DiagramGroup,
  type DiagramCommand,
  type DiagramColorChoice,
  type DiagramColorVariable,
  type DiagramMatrixMask,
  type DiagramMatrixSpec,
  type DiagramMaskPattern,
} from "@squillpad/core-model";
import { randomId } from "../random-id";
import { Choice, NumberField, TextField, ColorField, InspectorSection } from "./DiagramFields";
import type { Commit, PreviewEdit } from "./diagram-layout";

// Recover the regular grid from its editable nodes, including after duplication or draft reload.
// Once a cell has been freely repositioned, leave the custom composition alone.
export function matrixGrid(document: DiagramDocument, group: DiagramGroup) {
  if (!["top", "right", "bottom", "left"].some((id) => group.ports.some((p) => p.id === id)))
    return;
  const children = diagramChildren(document, group.id);
  const cells = children.filter(
    (i): i is DiagramNode => i.kind === "node" && i.geometry.kind === "rectangle",
  );
  const first = cells[0];
  if (!first || first.geometry.kind !== "rectangle") return;
  const { width: cellWidth, height: cellHeight, radius: cornerRadius } = first.geometry;
  const axis = (i: 4 | 5) => [...new Set(cells.map((c) => c.transform[i]))].sort((a, b) => a - b);
  const xs = axis(4),
    ys = axis(5),
    rows = ys.length,
    columns = xs.length;
  if (rows * columns !== cells.length || rows > 64 || columns > 64 || cells.length > 3600) return;
  const gap = Math.max(
    0,
    columns > 1 ? xs[1]! - xs[0]! - cellWidth : rows > 1 ? ys[1]! - ys[0]! - cellHeight : 0,
  );
  const nodes = new Map<string, DiagramNode>();
  let rowAxisLabel = "",
    columnAxisLabel = "";
  const close = (a: number, b: number) => Math.abs(a - b) < 1e-6;
  for (const node of children) {
    if (node.kind !== "node") return;
    const [a, b, c, d, x, y] = node.transform;
    let key: string;
    if (node.geometry.kind === "rectangle") {
      const row = ys.indexOf(y),
        col = xs.indexOf(x);
      if (
        a !== 1 ||
        b !== 0 ||
        c !== 0 ||
        d !== 1 ||
        node.geometry.width !== cellWidth ||
        node.geometry.height !== cellHeight ||
        !close(x - xs[0]!, col * (cellWidth + gap)) ||
        !close(y - ys[0]!, row * (cellHeight + gap))
      )
        return;
      key = "matrix-c" + row + "-" + col;
    } else if (node.geometry.kind === "text" && node.labels.inside) {
      if (b === -1) {
        key = "matrix-row-axis";
        rowAxisLabel = node.labels.inside.source;
      } else if (y === 0 && x === xs[0]) {
        key = "matrix-column-axis";
        columnAxisLabel = node.labels.inside.source;
      } else return;
    } else return;
    if (nodes.has(key)) return;
    nodes.set(key, node);
  }
  const fontSize = children.find((i) => i.kind === "node" && i.geometry.kind === "text");
  return {
    nodes,
    rows,
    columns,
    cellWidth,
    cellHeight,
    gap,
    cornerRadius,
    rowAxisLabel,
    columnAxisLabel,
    style: first.style,
    fontSize:
      fontSize?.kind === "node" ? fontSize.labels.inside!.fontSize : 11 * DIAGRAM_AUTHORING_SCALE,
  };
}

const cellKey = /^matrix-c(\d+)-(\d+)$/;
const maskPatterns = Object.keys(DIAGRAM_MASK_VARIABLES) as DiagramMaskPattern[];
const sizedPattern = (pattern: DiagramMaskPattern) =>
  pattern === "band" || pattern === "block" || pattern === "prefix";
const maskNames = new Set(
  Object.values(DIAGRAM_MASK_VARIABLES).flatMap(({ active, inactive }) => [active, inactive]),
);

/** The mask whose variables every cell still follows, so added rows and columns continue it. */
export function matrixMask(
  grid: NonNullable<ReturnType<typeof matrixGrid>>,
): DiagramMatrixMask | undefined {
  const cells = [...grid.nodes].flatMap(([key, node]) => {
    const match = cellKey.exec(key);
    return match ? [{ row: Number(match[1]), column: Number(match[2]), style: node.style }] : [];
  });
  const used = new Set(cells.map(({ style }) => style.fillVariable));
  for (const pattern of maskPatterns) {
    const names = DIAGRAM_MASK_VARIABLES[pattern];
    if ([...used].some((name) => name !== names.active && name !== names.inactive)) continue;
    const fill = (name: string, fallback: string) =>
      cells.find(({ style }) => style.fillVariable === name)?.style.fillColor ?? fallback;
    const colors = {
      activeFill: fill(names.active, DIAGRAM_LIGHT_PALETTE.highlight),
      inactiveFill: fill(names.inactive, DIAGRAM_LIGHT_PALETTE.muted),
    };
    const sized = sizedPattern(pattern);
    const last = sized ? Math.max(grid.rows, grid.columns) : 0;
    for (let size = pattern === "block" ? 1 : 0; size <= last; size++) {
      const mask = { pattern, size, ...colors };
      if (
        cells.every(
          ({ row, column, style }) =>
            style.fillVariable ===
            (diagramMaskActive(mask, row, column) ? names.active : names.inactive),
        )
      )
        return mask;
    }
  }
  return undefined;
}

export function matrixEdit(
  group: DiagramGroup,
  grid: NonNullable<ReturnType<typeof matrixGrid>>,
  patch: Partial<DiagramMatrixSpec>,
): DiagramCommand[] {
  const { nodes, ...settings } = grid;
  const mask = matrixMask(grid);
  const spec = createDiagramMatrixSpec({ ...settings, ...(mask ? { mask } : {}), ...patch });
  const fragment = createDiagramMatrix(spec, {
    colorVariables: false,
    newId: (key) => (key === "matrix" ? group.id : (nodes.get(key)?.id ?? randomId())),
  });
  const prev = new Map([...nodes.values()].map((node) => [node.id, node]));
  const replace: DiagramCommand = {
    kind: "replace",
    items: fragment.items.flatMap((item): DiagramDocument["items"] => {
      if (item.kind === "group")
        return [
          {
            ...group,
            ports: group.ports.map((port) => {
              const next = item.ports.find((p) => p.id === port.id);
              return next && port.location.kind === "point"
                ? { ...port, location: next.location }
                : port;
            }),
          },
        ];
      const old = prev.get(item.id);
      if (!old || item.kind !== "node") return [];
      prev.delete(item.id);
      const labels =
        item.geometry.kind === "text" && old.labels.inside
          ? { ...old.labels, inside: { ...old.labels.inside, source: item.labels.inside!.source } }
          : old.labels;
      return [{ ...old, geometry: item.geometry, transform: item.transform, labels }];
    }),
  };
  const existing = new Set(replace.items.map((i) => i.id));
  const add = fragment.items.filter((i) => !existing.has(i.id));
  return [
    replace,
    ...(add.length ? [{ kind: "insert" as const, items: add }] : []),
    ...(prev.size ? [{ kind: "delete" as const, ids: [...prev.keys()] }] : []),
  ];
}

const fillHints = {
  cell: "Color the cell at the chosen row and column",
  row: "Color every cell in the chosen row",
  column: "Color every cell in the chosen column",
};
const maskHint =
  "Which cells the mask highlights. Causal: on and below the diagonal. Upper: on and above it. Diagonal: only the diagonal. Band: near the diagonal. Block: square blocks along it. Prefix: the first columns plus causal";
const maskSizeHints: Partial<Record<DiagramMaskPattern, string>> = {
  band: "How many cells the band reaches on each side of the diagonal",
  block: "Rows and columns in each block",
  prefix: "How many leading columns are always highlighted",
};

export function MatrixFields({
  document,
  group,
  commit,
  previewEdit,
  disabled,
}: {
  document: DiagramDocument;
  group: DiagramGroup;
  commit: Commit;
  previewEdit: PreviewEdit;
  disabled: boolean;
}) {
  const [error, warn] = useState("");
  const [chosenPattern, choosePattern] = useState<DiagramMaskPattern>();
  const [chosenSize, chooseSize] = useState<number>();
  const [row, setRow] = useState(1),
    [col, setCol] = useState(1);
  const [fill, setFill] = useState<DiagramColorChoice>({ color: DIAGRAM_LIGHT_PALETTE.highlight });
  const grid = useMemo(() => matrixGrid(document, group), [document, group]);
  const mask = useMemo(() => grid && matrixMask(grid), [grid]);
  if (!grid) return null;
  const pattern = chosenPattern ?? mask?.pattern ?? "causal";
  const size = chosenSize ?? (mask && sizedPattern(mask.pattern) ? mask.size : 2);
  function change(patch: Partial<DiagramMatrixSpec>) {
    try {
      warn("");
      commit(matrixEdit(group, grid!, patch));
    } catch (e) {
      warn(e instanceof Error ? e.message : "Invalid matrix");
    }
  }
  function previewAxis(patch?: Partial<DiagramMatrixSpec>) {
    try {
      previewEdit(patch ? matrixEdit(group, grid!, patch) : undefined);
    } catch {
      previewEdit();
    }
  }
  const r = Math.min(grid.rows, row),
    c = Math.min(grid.columns, col);
  function paint(mode: "row" | "column" | "cell") {
    const items: DiagramNode[] = [];
    for (const [key, node] of grid!.nodes) {
      const match = cellKey.exec(key);
      if (!match) continue;
      if (
        (mode !== "column" && Number(match[1]) !== r - 1) ||
        (mode !== "row" && Number(match[2]) !== c - 1)
      )
        continue;
      items.push({ ...node, style: setDiagramFill(node.style, fill) });
    }
    commit({ kind: "replace", items });
  }
  /** Points every cell at the pattern's two variables, carrying over colors already chosen. */
  function applyMask() {
    const names = DIAGRAM_MASK_VARIABLES[pattern];
    const colors = group.colors ?? [];
    const variable = (role: "active" | "inactive", color: string): DiagramColorVariable => {
      const name = names[role];
      const previous = mask && DIAGRAM_MASK_VARIABLES[mask.pattern][role];
      const source =
        colors.find((entry) => entry.name === name) ??
        colors.find((entry) => entry.name === previous);
      return { ...(source ?? { color }), name };
    };
    const active = variable("active", DIAGRAM_LIGHT_PALETTE.highlight);
    const inactive = variable("inactive", DIAGRAM_LIGHT_PALETTE.muted);
    const shape = { pattern, size, activeFill: null, inactiveFill: null };
    const cells = [...grid!.nodes].flatMap(([key, node]): DiagramNode[] => {
      const match = cellKey.exec(key);
      if (!match) return [];
      const { name, color } = diagramMaskActive(shape, Number(match[1]), Number(match[2]))
        ? active
        : inactive;
      return [{ ...node, style: setDiagramFill(node.style, { color, variable: name }) }];
    });
    const next = {
      ...group,
      colors: [active, inactive, ...colors.filter((entry) => !maskNames.has(entry.name))],
    };
    if (commit({ kind: "replace", items: [next, ...cells] })) {
      choosePattern(undefined);
      chooseSize(undefined);
    }
  }
  return (
    <InspectorSection title="Matrix" hint="Grid size, axis labels and cell colors of this matrix">
      <div className="diagram-fields">
        <NumberField
          name="Rows"
          hint="Number of rows, from 1 to 64"
          integer
          min={1}
          max={64}
          value={grid.rows}
          set={(rows) => change({ rows })}
        />
        <NumberField
          name="Columns"
          hint="Number of columns, from 1 to 64"
          integer
          min={1}
          max={64}
          value={grid.columns}
          set={(columns) => change({ columns })}
        />
        <NumberField
          name="Cell width"
          hint="Width of each cell, in diagram units"
          min={0.5}
          value={grid.cellWidth}
          set={(cellWidth) => change({ cellWidth })}
        />
        <NumberField
          name="Cell height"
          hint="Height of each cell, in diagram units"
          min={0.5}
          value={grid.cellHeight}
          set={(cellHeight) => change({ cellHeight })}
        />
        <NumberField
          name="Gap"
          hint="Space between neighboring cells, in diagram units"
          min={0}
          value={grid.gap}
          set={(gap) => change({ gap })}
        />
        <NumberField
          name="Radius"
          hint="How rounded the cell corners are. 0 is square"
          min={0}
          value={grid.cornerRadius}
          set={(cornerRadius) => change({ cornerRadius })}
        />
        <TextField
          name="Row axis"
          hint="Label written along the left side, such as Query"
          value={grid.rowAxisLabel}
          set={(rowAxisLabel) => change({ rowAxisLabel })}
          preview={(rowAxisLabel) =>
            previewAxis(rowAxisLabel === undefined ? undefined : { rowAxisLabel })
          }
        />
        <TextField
          name="Column axis"
          hint="Label written along the top, such as Key"
          value={grid.columnAxisLabel}
          set={(columnAxisLabel) => change({ columnAxisLabel })}
          preview={(columnAxisLabel) =>
            previewAxis(columnAxisLabel === undefined ? undefined : { columnAxisLabel })
          }
        />
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="diagram-subsection">
        <div className="diagram-fields diagram-fields--single">
          <Choice
            name="Mask pattern"
            hint={maskHint}
            choices={maskPatterns}
            value={pattern}
            set={choosePattern}
          />
          {sizedPattern(pattern) && (
            <NumberField
              name="Mask size"
              hint={maskSizeHints[pattern]!}
              integer
              min={0}
              max={64}
              value={size}
              set={chooseSize}
            />
          )}
        </div>
        <div className="diagram-actions">
          <button
            title="Color the cells with two module color variables, one for each side of the mask"
            onClick={applyMask}
          >
            Apply mask
          </button>
        </div>
      </div>
      <div className="diagram-subsection">
        <div className="diagram-fields">
          <NumberField
            name="Row"
            hint="Row to color with the buttons below, counted from the top"
            integer
            min={1}
            max={grid.rows}
            value={r}
            set={setRow}
          />
          <NumberField
            name="Column"
            hint="Column to color with the buttons below, counted from the left"
            integer
            min={1}
            max={grid.columns}
            value={c}
            set={setCol}
          />

          <ColorField
            name="Cell fill"
            hint="Color the fill buttons below apply"
            disabled={disabled}
            value={fill.color}
            variable={fill.variable}
            options={availableDiagramColors(document, group.id)}
            set={(choice) => choice && setFill(choice)}
          />
        </div>
        <div className="diagram-actions">
          {(["cell", "row", "column"] as const).map((mode) => (
            <button key={mode} title={fillHints[mode]} onClick={() => paint(mode)}>
              Fill {mode}
            </button>
          ))}
        </div>
      </div>
      <p>Enter the group to edit individual cells.</p>
    </InspectorSection>
  );
}
