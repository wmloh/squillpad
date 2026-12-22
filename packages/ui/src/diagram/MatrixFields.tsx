import { useState, useMemo } from "react";
import {
  createDiagramMatrix,
  createDiagramMatrixSpec,
  diagramChildren,
  diagramMaskActive,
  DIAGRAM_LIGHT_PALETTE,
  type DiagramDocument,
  type DiagramNode,
  type DiagramGroup,
  type DiagramCommand,
  type DiagramMatrixSpec,
  type DiagramMaskPattern,
} from "@squillpad/core-model";
import { randomId } from "../random-id";
import { Choice, NumberField, TextField, ColorField } from "./DiagramFields";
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
    fontSize: fontSize?.kind === "node" ? fontSize.labels.inside!.fontSize : 11,
  };
}

export function matrixEdit(
  group: DiagramGroup,
  grid: NonNullable<ReturnType<typeof matrixGrid>>,
  patch: Partial<DiagramMatrixSpec>,
): DiagramCommand[] {
  const { nodes, ...settings } = grid;
  const spec = createDiagramMatrixSpec({ ...settings, ...patch });
  const fragment = createDiagramMatrix(spec, {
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
  const [pattern, choose] = useState<DiagramMaskPattern>("causal");
  const [size, setSize] = useState(2);
  const [row, setRow] = useState(1),
    [col, setCol] = useState(1);
  const [fill, setFill] = useState(DIAGRAM_LIGHT_PALETTE.highlight);
  const grid = useMemo(() => matrixGrid(document, group), [document, group]);
  if (!grid) return null;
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
  function paint(mode: "mask" | "row" | "column" | "cell") {
    const items: DiagramNode[] = [];
    const mask = { pattern, size, activeFill: fill, inactiveFill: DIAGRAM_LIGHT_PALETTE.muted };
    for (const [key, node] of grid!.nodes) {
      const match = /^matrix-c(\d+)-(\d+)$/.exec(key);
      if (!match) continue;
      const y = Number(match[1]),
        x = Number(match[2]);
      if (
        mode !== "mask" &&
        ((mode !== "column" && y !== r - 1) || (mode !== "row" && x !== c - 1))
      )
        continue;
      const fillColor =
        mode === "mask" && !diagramMaskActive(mask, y, x) ? mask.inactiveFill : fill;
      items.push({ ...node, style: { ...node.style, fillColor } });
    }
    commit({ kind: "replace", items });
  }
  return (
    <>
      <h4>Matrix</h4>
      <div className="diagram-fields">
        <NumberField
          name="Rows"
          integer
          min={1}
          max={64}
          value={grid.rows}
          set={(rows) => change({ rows })}
        />
        <NumberField
          name="Columns"
          integer
          min={1}
          max={64}
          value={grid.columns}
          set={(columns) => change({ columns })}
        />
        <NumberField
          name="Cell width"
          min={0.5}
          value={grid.cellWidth}
          set={(cellWidth) => change({ cellWidth })}
        />
        <NumberField
          name="Cell height"
          min={0.5}
          value={grid.cellHeight}
          set={(cellHeight) => change({ cellHeight })}
        />
        <NumberField name="Gap" min={0} value={grid.gap} set={(gap) => change({ gap })} />
        <NumberField
          name="Radius"
          min={0}
          value={grid.cornerRadius}
          set={(cornerRadius) => change({ cornerRadius })}
        />
        <TextField
          name="Row axis"
          value={grid.rowAxisLabel}
          set={(rowAxisLabel) => change({ rowAxisLabel })}
          preview={(rowAxisLabel) =>
            previewAxis(rowAxisLabel === undefined ? undefined : { rowAxisLabel })
          }
        />
        <TextField
          name="Column axis"
          value={grid.columnAxisLabel}
          set={(columnAxisLabel) => change({ columnAxisLabel })}
          preview={(columnAxisLabel) =>
            previewAxis(columnAxisLabel === undefined ? undefined : { columnAxisLabel })
          }
        />
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="diagram-fields">
        <NumberField name="Row" integer min={1} max={grid.rows} value={r} set={setRow} />
        <NumberField name="Column" integer min={1} max={grid.columns} value={c} set={setCol} />
        <ColorField name="Cell fill" disabled={disabled} value={fill} set={setFill} />
        <NumberField name="Mask size" integer min={0} max={64} value={size} set={setSize} />
      </div>
      <Choice
        name="Mask pattern"
        choices={["causal", "upper", "diagonal", "band", "block", "prefix"]}
        value={pattern}
        set={choose}
      />
      <div className="diagram-actions">
        {(["cell", "row", "column", "mask"] as const).map((mode) => (
          <button key={mode} onClick={() => paint(mode)}>
            Fill {mode}
          </button>
        ))}
      </div>
      <p>Enter group to edit individual cell labels and styles.</p>
    </>
  );
}
