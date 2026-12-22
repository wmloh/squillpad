import { useState } from "react";
import {
  availableDiagramColors,
  diagramLabel,
  diagramStrokeChoice,
  setDiagramFill,
  setDiagramLabelColor,
  setDiagramStroke,
  type DiagramColorOption,
  DIAGRAM_LIGHT_PALETTE,
  diagramTranslation,
  expandDiagramSelection,
  type DiagramDocument,
  type DiagramRoute,
  type DiagramConnector,
  defaultDiagramRoute,
  diagramPolylineRoute,
  DIAGRAM_LIMITS,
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
  type PreviewEdit,
} from "./diagram-layout";
import {
  Choice,
  ColorField,
  IconButton,
  InspectorSection,
  NumberField,
  TextField,
} from "./DiagramFields";
import { ColorVariables } from "./DiagramColors";
import { routeSuggestion, tidyConnector } from "./diagram-connections";
import { MatrixFields } from "./MatrixFields";

/** A new color replaces the previous variable instead of inheriting it. */
function mergeLabel(label: DiagramLabel, change: Partial<DiagramLabel>): DiagramLabel {
  if (change.color === undefined) return { ...label, ...change };
  const { colorVariable: _previous, ...rest } = label;
  return { ...rest, ...change };
}

function Labels({
  item,
  save,
  preview,
  colors,
  disabled,
}: {
  item: DiagramModule;
  colors: readonly DiagramColorOption[];
  save: (item: DiagramModule) => void;
  preview: (item?: DiagramModule) => void;
  disabled: boolean;
}) {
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
  function patched(change: Partial<DiagramLabel>) {
    const labels = { ...item.labels, [slot]: mergeLabel(label, change) };
    if (change.source === "") delete labels[slot];
    return { ...item, labels };
  }
  return (
    <InspectorSection title="Labels">
      <Choice name="Position" choices={["inside", "above", "below"]} value={slot} set={setSlot} />
      <LabelFields
        label={label}
        present={!!item.labels[slot]}
        key={slot}
        patch={(change) => save(patched(change))}
        preview={(source) => preview(source === undefined ? undefined : patched({ source }))}
        colors={colors}
        disabled={disabled}
        rotate={slot === "inside"}
      />
    </InspectorSection>
  );
}

function LabelFields({
  label,
  present,
  patch,
  preview,
  colors,
  disabled,
  rotate = false,
}: {
  colors: readonly DiagramColorOption[];
  label: DiagramLabel;
  present: boolean;
  patch: (change: Partial<DiagramLabel>) => void;
  preview: (source?: string) => void;
  disabled: boolean;
  rotate?: boolean;
}) {
  return (
    <>
      <TextField
        name="Label text"
        multi
        value={label.source}
        set={(source) => patch({ source })}
        preview={preview}
      />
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
            <ColorField
              name="Text color"
              disabled={disabled}
              value={label.color}
              variable={label.colorVariable}
              options={colors}
              set={(choice) => choice && patch(setDiagramLabelColor(label, choice))}
            />
            <NumberField
              name="Padding"
              min={0}
              value={label.padding}
              set={(padding) => patch({ padding })}
            />
            <Choice
              name="Alignment"
              choices={["left", "center", "right"]}
              value={label.alignment}
              set={(alignment) => patch({ alignment })}
            />
          </div>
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
    <InspectorSection title="Ports" defaultOpen={false}>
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
    </InspectorSection>
  );
}

interface Props {
  document: DiagramDocument;
  selected: readonly DiagramItem[];
  bounds: BoundsMap;
  zoom: number;
  world: ReadonlyMap<string, DiagramTransform>;
  suggest: (route?: DiagramRoute) => void;
  suggestion: DiagramRoute | undefined;
  commit: Commit;
  previewEdit: PreviewEdit;
  enter: (id: string) => void;
  duplicate: () => void;
  groupSelection: () => void;
  ungroupSelection: () => void;
  stackSelection: (front: boolean) => void;
  disabled: boolean;
}
export function DiagramInspector({
  document,
  selected,
  bounds,
  zoom,
  world,
  commit,
  previewEdit,
  suggest,
  suggestion,
  enter,
  duplicate,
  groupSelection,
  ungroupSelection,
  stackSelection,
  disabled,
}: Props) {
  const ids = selected.map((i) => i.id);
  const first = selected[0]!;
  const single = selected.length === 1 ? first : undefined;
  const box = union(ids.map((id) => bounds.get(id)!));
  const pivot = center(box);
  const matrix = world.get(first.id)!;
  const angle = (Math.atan2(matrix[1], matrix[0]) * 180) / Math.PI;
  const transform = (delta: DiagramTransform, labelScale = 1) =>
    commit({ kind: "transform", ids, delta, ...(labelScale === 1 ? {} : { labelScale }) });
  function save(item: DiagramItem) {
    commit({ kind: "replace", items: [item] });
  }
  function previewItem(item?: DiagramItem) {
    previewEdit(item ? { kind: "replace", items: [item] } : undefined);
  }
  const shapes = selected.filter(
    (i) => i.kind === "connector" || (i.kind === "node" && i.geometry.kind !== "text"),
  );
  const style = shapes[0]?.kind === "group" ? undefined : shapes[0]?.style;
  const canFill = shapes.some(
    (i) => i.kind === "node" && (i.geometry.kind !== "path" || i.geometry.closed),
  );
  function paint(change: (style: DiagramStyle) => DiagramStyle, fill = false) {
    commit({
      kind: "replace",
      items: shapes.map((i) =>
        i.kind === "group" ||
        (fill && (i.kind === "connector" || (i.geometry.kind === "path" && !i.geometry.closed)))
          ? i
          : { ...i, style: change(i.style) },
      ),
    });
  }
  const colors = availableDiagramColors(document, first.parentId);
  return (
    <fieldset disabled={disabled}>
      <div className="diagram-icon-row" role="group" aria-label="Selection actions">
        {single?.kind === "group" && (
          <>
            <IconButton icon="enter" name="Enter group" onClick={() => enter(single.id)} />
            <IconButton
              icon="ungroup"
              name="Ungroup"
              title="Ungroup (Ctrl/Cmd+Shift+G), removing group labels, colors and unbound ports"
              onClick={ungroupSelection}
            />
          </>
        )}
        {ids.length > 1 && (
          <IconButton
            icon="group"
            name="Group"
            title="Group (Ctrl/Cmd+G)"
            onClick={groupSelection}
          />
        )}
        <IconButton icon="duplicate" name="Duplicate" onClick={duplicate} />
        <IconButton
          icon="to-back"
          name="To back"
          title="To back ([)"
          onClick={() => stackSelection(false)}
        />
        <IconButton
          icon="to-front"
          name="To front"
          title="To front (])"
          onClick={() => stackSelection(true)}
        />
        {single?.kind !== "connector" && (
          <>
            <IconButton
              icon="mirror-x"
              name="Mirror X"
              onClick={() => transform(around(pivot, 0, -1, 1))}
            />
            <IconButton
              icon="mirror-y"
              name="Mirror Y"
              onClick={() => transform(around(pivot, 0, 1, -1))}
            />
          </>
        )}
      </div>
      {single?.kind === "connector" ? (
        <ConnectorFields
          edge={single}
          document={document}
          bounds={bounds}
          zoom={zoom}
          suggestion={suggestion}
          suggest={suggest}
          save={save}
          preview={previewItem}
          disabled={disabled}
        />
      ) : (
        <InspectorSection title="Layout">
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
          {single?.kind === "node" && single.geometry.kind === "junction" && (
            <div className="diagram-actions">
              <button
                aria-pressed={single.geometry.radius > 0}
                onClick={() => {
                  if (single.geometry.kind !== "junction") return;
                  const radius = single.geometry.radius ? 0 : 4;
                  save({
                    ...single,
                    geometry: { kind: "junction", radius },
                    style: setDiagramFill(
                      single.style,
                      radius ? diagramStrokeChoice(single.style) : null,
                    ),
                  });
                }}
              >
                Junction dot
              </button>
            </div>
          )}
          {ids.length > 1 && (
            <div
              className="diagram-icon-row diagram-align-row"
              role="group"
              aria-label="Align and size"
            >
              {arrangements.map((mode) => (
                <IconButton
                  key={mode}
                  icon={mode}
                  name={mode}
                  title={arrangementTitles[mode]}
                  disabled={mode.startsWith("Space") && ids.length < 3}
                  onClick={() => commit(arrange(selected, bounds, world, mode))}
                />
              ))}
            </div>
          )}
        </InspectorSection>
      )}
      {single?.kind === "group" && (
        <>
          <InspectorSection title="Colors">
            <ColorVariables
              document={document}
              owner={single.id}
              variables={single.colors ?? []}
              commit={commit}
              disabled={disabled}
            />
          </InspectorSection>
          <MatrixFields
            document={document}
            group={single}
            commit={commit}
            previewEdit={previewEdit}
            disabled={disabled}
          />
        </>
      )}
      {style && (
        <InspectorSection title="Appearance">
          <div className="diagram-fields">
            {canFill && (
              <ColorField
                name="Fill"
                disabled={disabled}
                value={style.fillColor}
                variable={style.fillVariable}
                options={colors}
                allowNone
                set={(choice) => paint((current) => setDiagramFill(current, choice), true)}
              />
            )}
            <NumberField
              name="Opacity %"
              min={0}
              max={100}
              value={style.opacity * 100}
              set={(v) => paint((current) => ({ ...current, opacity: v / 100 }))}
            />
            <ColorField
              name="Stroke"
              disabled={disabled}
              value={style.strokeColor}
              variable={style.strokeVariable}
              options={colors}
              set={(choice) => choice && paint((current) => setDiagramStroke(current, choice))}
            />
            <NumberField
              name="Stroke width"
              min={0}
              value={style.strokeWidth}
              set={(strokeWidth) => paint((current) => ({ ...current, strokeWidth }))}
            />
          </div>
          <div className="diagram-actions">
            <button
              aria-pressed={!!style.dash.length}
              onClick={() =>
                paint((current) => ({ ...current, dash: style.dash.length ? [] : [6, 4] }))
              }
            >
              Dashed
            </button>
          </div>
        </InspectorSection>
      )}
      {single && single.kind !== "connector" && (
        <>
          <Labels
            item={single}
            save={save}
            preview={previewItem}
            colors={single.kind === "group" ? availableDiagramColors(document, single.id) : colors}
            disabled={disabled}
          />
          <Ports item={single} document={document} save={save} />
        </>
      )}
    </fieldset>
  );
}

const arrangementTitles: Record<(typeof arrangements)[number], string> = {
  Left: "Align left edges",
  "Center X": "Align horizontal centers",
  Right: "Align right edges",
  Top: "Align top edges",
  "Center Y": "Align vertical centers",
  Bottom: "Align bottom edges",
  "Space X": "Space evenly across (3 or more objects)",
  "Space Y": "Space evenly down (3 or more objects)",
  "Equal width": "Equal width",
  "Equal height": "Equal height",
};

const markers = ["none", "arrow", "triangle", "circle", "diamond", "bar"] as const;
function ConnectorFields({
  edge,
  document,
  bounds,
  zoom,
  suggestion,
  suggest,
  save,
  preview,
  disabled,
}: Pick<Props, "document" | "bounds" | "zoom" | "suggestion" | "suggest"> & {
  edge: DiagramConnector;
  save: (e: DiagramConnector) => void;
  preview: (e?: DiagramConnector) => void;
  disabled: boolean;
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
  function patched(change: Partial<DiagramLabel>): DiagramConnector {
    return change.source === ""
      ? { ...rest, route }
      : { ...edge, label: { ...annotation, text: mergeLabel(annotation.text, change) } };
  }
  function change(route: DiagramRoute) {
    save({ ...edge, route });
  }
  return (
    <>
      <InspectorSection title="Connection">
        <Choice
          name="Route"
          value={route.kind}
          choices={["straight", "polyline", "orthogonal", "curved"]}
          set={(kind) => {
            if (kind !== route.kind)
              change(
                kind === "polyline" && route.kind !== "curved"
                  ? diagramPolylineRoute(path)
                  : defaultDiagramRoute(kind, path.start, end),
              );
          }}
        />
        {route.kind !== "curved" && (
          <p>
            Drag midpoint handles to add bends. Double-click a bend to remove it. Alt bypasses angle
            snapping.
          </p>
        )}
        <div className="diagram-actions">
          {(route.kind === "orthogonal" || route.kind === "polyline") && (
            <>
              <button
                disabled={route.bends.length >= DIAGRAM_LIMITS.pathSegments - 1}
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
          {route.kind !== "curved" && (
            <button
              title="Straighten small offsets and remove tiny jogs"
              onClick={() => save(tidyConnector(document, edge, zoom))}
            >
              Snap to best
            </button>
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
      </InspectorSection>
      <InspectorSection title="Annotation">
        <LabelFields
          label={annotation.text}
          present={!!label}
          patch={(change) => save(patched(change))}
          preview={(source) => preview(source === undefined ? undefined : patched({ source }))}
          colors={availableDiagramColors(document, edge.parentId)}
          disabled={disabled}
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
      </InspectorSection>
    </>
  );
}
