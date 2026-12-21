import { useState } from "react";
import {
  diagramLabel,
  DIAGRAM_LIGHT_PALETTE,
  diagramTranslation,
  DIAGRAM_IDENTITY,
  diagramChildren,
  expandDiagramSelection,
  type DiagramDocument,
  type DiagramRoute,
  type DiagramConnector,
  defaultDiagramRoute,
  resolveDiagramConnector,
  interpolateDiagramPoint,
  type DiagramItem,
  type DiagramLabelSlot,
  type DiagramLabel,
  type DiagramModule,
  type DiagramPort,
  type DiagramStyle,
  type DiagramTransform,
} from "@squillpad/core-model";
import { Dropdown } from "../Dropdown";
import { randomId } from "../random-id";
import {
  arrange,
  arrangements,
  around,
  center,
  height,
  width,
  union,
  type BoundsMap,
  type Commit,
} from "./diagram-layout";
import { Choice, ColorField, NumberField, TextField } from "./DiagramFields";
import { routeSuggestion } from "./diagram-connections";
import { MatrixFields } from "./MatrixFields";

function Labels({ item, save }: { item: DiagramModule; save: (item: DiagramModule) => void }) {
  const [slot, setSlot] = useState<DiagramLabelSlot>(
    item.labels.inside
      ? "inside"
      : item.labels.above
        ? "above"
        : item.labels.below
          ? "below"
          : "inside",
  );
  const label = item.labels[slot] ?? diagramLabel("", DIAGRAM_LIGHT_PALETTE, 16);
  function patch(change: Partial<DiagramLabel>) {
    const labels = { ...item.labels, [slot]: { ...label, ...change } };
    if (change.source === "") delete labels[slot];
    save({ ...item, labels });
  }
  return (
    <>
      <h4>Labels</h4>
      <Choice name="Position" choices={["inside", "above", "below"]} value={slot} set={setSlot} />
      <LabelFields
        label={label}
        present={!!item.labels[slot]}
        patch={patch}
        rotate={slot === "inside"}
      />
    </>
  );
}

function LabelFields({
  label,
  present,
  patch,
  rotate = false,
}: {
  label: DiagramLabel;
  present: boolean;
  patch: (change: Partial<DiagramLabel>) => void;
  rotate?: boolean;
}) {
  return (
    <>
      {" "}
      <TextField name="Label text" multi value={label.source} set={(source) => patch({ source })} />
      {present && (
        <>
          <div className="diagram-fields">
            <NumberField
              name="Font size"
              min={0.1}
              value={label.fontSize}
              set={(fontSize) =>
                patch({ fontSize, minimumFontSize: Math.min(label.minimumFontSize, fontSize) })
              }
            />
            <NumberField
              name="Minimum"
              min={0.1}
              max={label.fontSize}
              value={label.minimumFontSize}
              set={(minimumFontSize) => patch({ minimumFontSize })}
            />
            <ColorField name="Text color" value={label.color} set={(color) => patch({ color })} />
            <NumberField
              name="Padding"
              min={0}
              value={label.padding}
              set={(padding) => patch({ padding })}
            />
          </div>
          <Choice
            name="Alignment"
            choices={["left", "center", "right"]}
            value={label.alignment}
            set={(alignment) => patch({ alignment })}
          />
          <div className="diagram-actions">
            <button aria-pressed={label.wrap} onClick={() => patch({ wrap: !label.wrap })}>
              Wrap
            </button>
            <button aria-pressed={label.fit} onClick={() => patch({ fit: !label.fit })}>
              Auto fit
            </button>
            {rotate && (
              <button
                aria-pressed={label.rotateWithItem}
                onClick={() => patch({ rotateWithItem: !label.rotateWithItem })}
              >
                Rotate text
              </button>
            )}
          </div>
        </>
      )}
    </>
  );
}

function Ports({
  item,
  document,
  save,
}: {
  item: DiagramModule;
  document: DiagramDocument;
  save: (item: DiagramModule) => void;
}) {
  const [id, choose] = useState("");
  const port = item.ports.find((p) => p.id === id) ?? item.ports[0];
  const referenced =
    port &&
    document.items.some((other) =>
      other.kind === "connector"
        ? [other.start, other.end].some(
            (end) => end.kind === "port" && end.itemId === item.id && end.portId === port.id,
          )
        : other.ports.some(
            (p) =>
              p.location.kind === "binding" &&
              p.location.itemId === item.id &&
              p.location.portId === port.id,
          ),
    );
  const targets =
    item.kind === "group"
      ? expandDiagramSelection(document, [item.id]).flatMap((child, index) =>
          child.id === item.id || child.kind === "connector"
            ? []
            : child.ports.map((candidate) => ({
                value: JSON.stringify([child.id, candidate.id]),
                label: `${child.labels.inside?.source || child.labels.above?.source || `Module ${index}`} · ${candidate.name}`,
                itemId: child.id,
                portId: candidate.id,
              })),
        )
      : [];
  function patch(change: Partial<DiagramPort>) {
    save({ ...item, ports: item.ports.map((p) => (p === port ? { ...p, ...change } : p)) });
  }
  return (
    <>
      <h4>External ports</h4>
      <div className="diagram-actions">
        {item.ports.map((p) => (
          <button key={p.id} aria-pressed={p === port} onClick={() => choose(p.id)}>
            {p.name}
          </button>
        ))}
        <button
          onClick={() => {
            const id = randomId();
            save({
              ...item,
              ports: [
                ...item.ports,
                {
                  id,
                  name: "Port " + (item.ports.length + 1),
                  role: "either",
                  location: { kind: "relative", point: [1, 0.5] },
                },
              ],
            });
            choose(id);
          }}
        >
          Add port
        </button>
      </div>
      {port && (
        <>
          <TextField name="Port name" value={port.name} set={(name) => patch({ name })} />
          <Choice
            name="Role"
            choices={["input", "output", "either"]}
            value={port.role}
            set={(role) => patch({ role })}
          />
          {port.direction ? (
            <div className="diagram-fields">
              <NumberField
                name="Direction °"
                value={(Math.atan2(port.direction[1], port.direction[0]) * 180) / Math.PI}
                set={(v) =>
                  patch({
                    direction: [Math.cos((v * Math.PI) / 180), Math.sin((v * Math.PI) / 180)],
                  })
                }
              />
              <button
                onClick={() =>
                  save({
                    ...item,
                    ports: item.ports.map((p) => {
                      if (p !== port) return p;
                      const { direction: _direction, ...rest } = p;
                      return rest;
                    }),
                  })
                }
              >
                Clear direction
              </button>
            </div>
          ) : (
            <button onClick={() => patch({ direction: [1, 0] })}>Set direction</button>
          )}
          {item.kind === "group" && targets.length > 0 && (
            <div className="diagram-choice">
              <span>Bind to internal port</span>
              <Dropdown
                ariaLabel="Bind to internal port"
                options={targets}
                value={
                  port.location.kind === "binding"
                    ? JSON.stringify([port.location.itemId, port.location.portId])
                    : undefined
                }
                onChange={(value) => {
                  const target = targets.find((option) => option.value === value)!;
                  patch({
                    location: { kind: "binding", itemId: target.itemId, portId: target.portId },
                  });
                }}
              />
            </div>
          )}
          {port.location.kind === "relative" ? (
            <div className="diagram-fields">
              {([0, 1] as const).map((axis) => {
                const location = port.location;
                if (location.kind !== "relative") return null;
                return (
                  <NumberField
                    key={axis}
                    name={axis === 0 ? "Port X %" : "Port Y %"}
                    min={0}
                    max={100}
                    value={location.point[axis] * 100}
                    set={(v) =>
                      patch({
                        location: {
                          kind: "relative",
                          point:
                            axis === 0
                              ? [v / 100, location.point[1]]
                              : [location.point[0], v / 100],
                        },
                      })
                    }
                  />
                );
              })}
            </div>
          ) : (
            <button onClick={() => patch({ location: { kind: "relative", point: [0.5, 0.5] } })}>
              Set custom position
            </button>
          )}
          <button
            disabled={referenced}
            title={referenced ? "This port is in use" : undefined}
            onClick={() => save({ ...item, ports: item.ports.filter((p) => p !== port) })}
          >
            Remove port
          </button>
        </>
      )}
    </>
  );
}

interface Props {
  document: DiagramDocument;
  selected: readonly DiagramItem[];
  bounds: BoundsMap;
  world: ReadonlyMap<string, DiagramTransform>;
  suggest: (route?: DiagramRoute) => void;
  suggestion: DiagramRoute | undefined;
  commit: Commit;
  select: (ids: string[]) => void;
  enter: (id: string) => void;
  disabled: boolean;
}
export function DiagramInspector({
  document,
  selected,
  bounds,
  world,
  commit,
  suggest,
  suggestion,
  select,
  enter,
  disabled,
}: Props) {
  const ids = selected.map((i) => i.id);
  const first = selected[0]!;
  const single = selected.length === 1 ? first : undefined;
  const parentId = first.parentId;
  const siblings = diagramChildren(document, parentId);
  const box = union(ids.map((id) => bounds.get(id)!));
  const pivot = center(box);
  const matrix = world.get(first.id)!;
  const angle = (Math.atan2(matrix[1], matrix[0]) * 180) / Math.PI;
  const transform = (delta: DiagramTransform, labelScale = 1) =>
    commit({ kind: "transform", ids, delta, ...(labelScale === 1 ? {} : { labelScale }) });
  function stack(front: boolean) {
    const others = siblings.filter((i) => !ids.includes(i.id)).map((i) => i.id);
    commit({ kind: "reorder", parentId, ids: front ? [...others, ...ids] : [...ids, ...others] });
  }
  function save(item: DiagramItem) {
    commit({ kind: "replace", items: [item] });
  }
  const shapes = selected.filter(
    (i) => i.kind === "connector" || (i.kind === "node" && i.geometry.kind !== "text"),
  );
  const style = shapes[0]?.kind === "group" ? undefined : shapes[0]?.style;
  const canFill = shapes.some(
    (i) => i.kind === "node" && (i.geometry.kind !== "path" || i.geometry.closed),
  );
  function paint(patch: Partial<DiagramStyle>) {
    commit({
      kind: "replace",
      items: shapes.map((i) =>
        i.kind === "connector"
          ? patch.fillColor === undefined
            ? { ...i, style: { ...i.style, ...patch } }
            : i
          : i.kind === "node" &&
              !(patch.fillColor !== undefined && i.geometry.kind === "path" && !i.geometry.closed)
            ? { ...i, style: { ...i.style, ...patch } }
            : i,
      ),
    });
  }
  return (
    <fieldset disabled={disabled}>
      <div className="diagram-actions">
        {single?.kind === "group" && (
          <>
            <button onClick={() => enter(single.id)}>Enter group</button>
            <button
              title="Removes group labels and unbound ports"
              onClick={() => {
                if (commit({ kind: "ungroup", id: single.id }))
                  select(diagramChildren(document, single.id).map((i) => i.id));
              }}
            >
              Ungroup
            </button>
          </>
        )}
        {ids.length > 1 && (
          <button
            onClick={() => {
              const id = randomId();
              if (
                commit({
                  kind: "group",
                  ids,
                  group: {
                    kind: "group",
                    id,
                    parentId,
                    transform: DIAGRAM_IDENTITY,
                    ports: [],
                    labels: {},
                  },
                })
              )
                select([id]);
            }}
          >
            Group
          </button>
        )}
        <button
          onClick={() => {
            const copies = new Map<string, string>();
            if (
              commit({
                kind: "duplicate",
                ids,
                newId: (id) => {
                  const copy = randomId();
                  copies.set(id, copy);
                  return copy;
                },
                delta: diagramTranslation(20, 20),
              })
            )
              select(ids.flatMap((id) => copies.get(id) ?? []));
          }}
        >
          Duplicate
        </button>
        <button onClick={() => stack(false)}>To back</button>
        <button onClick={() => stack(true)}>To front</button>
      </div>
      {single?.kind === "connector" ? (
        <ConnectorFields
          edge={single}
          document={document}
          bounds={bounds}
          suggestion={suggestion}
          suggest={suggest}
          save={save}
        />
      ) : (
        <>
          {" "}
          <div className="diagram-fields">
            <NumberField
              name="X"
              value={box.left}
              set={(x) => transform(diagramTranslation(x - box.left, 0))}
            />
            <NumberField
              name="Y"
              value={box.top}
              set={(y) => transform(diagramTranslation(0, y - box.top))}
            />
            {width(box) > 0 && (
              <NumberField
                name="Width"
                min={0.01}
                value={width(box)}
                set={(w) => transform(around([box.left, box.top], 0, w / width(box), 1))}
              />
            )}
            {height(box) > 0 && (
              <NumberField
                name="Height"
                min={0.01}
                value={height(box)}
                set={(h) => transform(around([box.left, box.top], 0, 1, h / height(box)))}
              />
            )}
            <NumberField
              name="Angle °"
              value={angle}
              set={(v) => transform(around(pivot, ((v - angle) * Math.PI) / 180))}
            />
            <NumberField
              name="Scale by %"
              min={0.01}
              value={100}
              set={(v) => transform(around(pivot, 0, v / 100, v / 100), v / 100)}
            />
          </div>
          <div className="diagram-actions">
            <button onClick={() => transform(around(pivot, 0, -1, 1))}>Mirror X</button>
            <button onClick={() => transform(around(pivot, 0, 1, -1))}>Mirror Y</button>
          </div>
        </>
      )}
      {single?.kind === "node" && single.geometry.kind === "junction" && (
        <button
          aria-pressed={single.geometry.radius > 0}
          onClick={() => {
            if (single.geometry.kind !== "junction") return;
            const radius = single.geometry.radius ? 0 : 4;
            save({
              ...single,
              geometry: { kind: "junction", radius },
              style: { ...single.style, fillColor: radius ? single.style.strokeColor : null },
            });
          }}
        >
          Junction dot
        </button>
      )}
      {ids.length > 1 && (
        <>
          <h4>Align and size</h4>
          <div className="diagram-actions">
            {arrangements.map((mode) => (
              <button
                key={mode}
                disabled={mode.startsWith("Space") && ids.length < 3}
                onClick={() => commit(arrange(selected, bounds, world, mode))}
              >
                {mode}
              </button>
            ))}
          </div>
        </>
      )}
      {single?.kind === "group" && (
        <MatrixFields document={document} group={single} commit={commit} />
      )}
      {style && (
        <>
          <h4>Appearance</h4>
          <div className="diagram-fields">
            <ColorField
              name="Stroke"
              value={style.strokeColor}
              set={(strokeColor) => paint({ strokeColor })}
            />
            <NumberField
              name="Stroke width"
              min={0}
              value={style.strokeWidth}
              set={(strokeWidth) => paint({ strokeWidth })}
            />
            {canFill && (
              <ColorField
                name="Fill"
                value={style.fillColor ?? "#ffffff"}
                set={(fillColor) => paint({ fillColor })}
              />
            )}
            <NumberField
              name="Opacity %"
              min={0}
              max={100}
              value={style.opacity * 100}
              set={(v) => paint({ opacity: v / 100 })}
            />
          </div>
          <div className="diagram-actions">
            {canFill && (
              <button
                aria-pressed={!style.fillColor}
                onClick={() => paint({ fillColor: style.fillColor ? null : "#ffffff" })}
              >
                No fill
              </button>
            )}
            <button
              aria-pressed={!!style.dash.length}
              onClick={() => paint({ dash: style.dash.length ? [] : [6, 4] })}
            >
              Dashed
            </button>
          </div>
        </>
      )}
      {single && single.kind !== "connector" && (
        <>
          <Labels item={single} save={save} />
          <Ports item={single} document={document} save={save} />
        </>
      )}
    </fieldset>
  );
}

const markers = ["none", "arrow", "triangle", "circle", "diamond", "bar"] as const;
function ConnectorFields({
  edge,
  document,
  bounds,
  suggestion,
  suggest,
  save,
}: Pick<Props, "document" | "bounds" | "suggestion" | "suggest"> & {
  edge: DiagramConnector;
  save: (e: DiagramConnector) => void;
}) {
  const [blocked, setBlocked] = useState<DiagramConnector>();
  const path = resolveDiagramConnector(document, edge).localPath;
  const end = path.segments.at(-1)!.to;
  const { route, label, ...rest } = edge;
  const annotation = label ?? {
    t: 0.5,
    offset: [0, -14] as const,
    text: diagramLabel("", DIAGRAM_LIGHT_PALETTE, 16),
  };
  function change(route: DiagramRoute) {
    save({ ...edge, route });
  }
  return (
    <>
      <h4>Connection</h4>
      <p>
        Start · {edge.start.kind} / End · {edge.end.kind}
      </p>
      <Choice
        name="Route"
        value={route.kind}
        choices={["straight", "orthogonal", "curved"]}
        set={(kind) => {
          if (kind !== route.kind) change(defaultDiagramRoute(kind, path.start, end));
        }}
      />
      {route.kind !== "straight" && <p>Changing route type resets its handles.</p>}
      <div className="diagram-actions">
        {route.kind === "orthogonal" && (
          <>
            <button
              onClick={() =>
                change({
                  ...route,
                  bends: [
                    ...route.bends,
                    interpolateDiagramPoint(route.bends.at(-1) ?? path.start, end, 0.5),
                  ],
                })
              }
            >
              Add bend
            </button>
            <button
              disabled={!route.bends.length}
              onClick={() => change({ ...route, bends: route.bends.slice(0, -1) })}
            >
              Remove last bend
            </button>
          </>
        )}
        {suggestion ? (
          <>
            <button onClick={() => change(suggestion)}>Accept route</button>
            <button onClick={() => suggest()}>Dismiss</button>
          </>
        ) : (
          <button
            disabled={route.kind === "curved"}
            title="Preview an orthogonal route through existing bends"
            onClick={() => {
              const next = routeSuggestion(document, edge, bounds);
              setBlocked(next ? undefined : edge);
              suggest(next);
            }}
          >
            Suggest route
          </button>
        )}
      </div>
      {blocked === edge && <p>No clear route through these points.</p>}
      <div className="diagram-fields">
        <Choice
          name="Start marker"
          choices={markers}
          value={edge.startMarker}
          set={(startMarker) => save({ ...edge, startMarker })}
        />
        <Choice
          name="End marker"
          choices={markers}
          value={edge.endMarker}
          set={(endMarker) => save({ ...edge, endMarker })}
        />
      </div>
      <h4>Annotation</h4>
      <LabelFields
        label={annotation.text}
        present={!!label}
        patch={(patch) =>
          save(
            patch.source === ""
              ? { ...rest, route }
              : { ...edge, label: { ...annotation, text: { ...annotation.text, ...patch } } },
          )
        }
      />
      {label && (
        <div className="diagram-fields">
          <NumberField
            name="Position %"
            min={0}
            max={100}
            value={100 * label.t}
            set={(t) => save({ ...edge, label: { ...label, t: t / 100 } })}
          />
          <NumberField
            name="Offset X"
            value={label.offset[0]}
            set={(x) => save({ ...edge, label: { ...label, offset: [x, label.offset[1]] } })}
          />
          <NumberField
            name="Offset Y"
            value={label.offset[1]}
            set={(y) => save({ ...edge, label: { ...label, offset: [label.offset[0], y] } })}
          />
        </div>
      )}
    </>
  );
}
