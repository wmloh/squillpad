import { useState } from "react";
import {
  availableDiagramColors,
  DIAGRAM_AUTHORING_SCALE,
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

const NEW_LABEL_SIZE = 16 * DIAGRAM_AUTHORING_SCALE;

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
  const label = item.labels[slot] ?? diagramLabel("", DIAGRAM_LIGHT_PALETTE, NEW_LABEL_SIZE);
  function patched(change: Partial<DiagramLabel>) {
    const labels = { ...item.labels, [slot]: mergeLabel(label, change) };
    if (change.source === "") delete labels[slot];
    return { ...item, labels };
  }
  return (
    <InspectorSection
      title="Labels"
      hint="Text and math shown in, above or below the selected object"
    >
      <Choice
        name="Position"
        hint="Which label to edit: inside, above or below the object. Each can hold its own text"
        choices={["inside", "above", "below"]}
        value={slot}
        set={setSlot}
      />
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
        hint="Text to show. Put math between $ signs. Ctrl/Cmd+Enter applies it"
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
              hint="Text size, in diagram units"
              min={0.1}
              value={label.fontSize}
              set={(fontSize) =>
                patch({ fontSize, minimumFontSize: Math.min(label.minimumFontSize, fontSize) })
              }
            />
            <NumberField
              name="Minimum"
              hint="Smallest text size Auto fit may shrink to"
              min={0.1}
              max={label.fontSize}
              value={label.minimumFontSize}
              set={(minimumFontSize) => patch({ minimumFontSize })}
            />
            <NumberField
              name="Padding"
              hint="Space kept clear between the text and the edges of its area"
              min={0}
              value={label.padding}
              set={(padding) => patch({ padding })}
            />
            <ColorField
              name="Text color"
              hint="Color of this label. Follow a named color to change them together"
              disabled={disabled}
              value={label.color}
              variable={label.colorVariable}
              options={colors}
              set={(choice) => choice && patch(setDiagramLabelColor(label, choice))}
            />
            <Choice
              name="Alignment"
              hint="Horizontal alignment of the text"
              choices={["left", "center", "right"]}
              value={label.alignment}
              set={(alignment) => patch({ alignment })}
            />
          </div>
          <div className="diagram-actions">
            <button
              title="Break long text onto several lines"
              aria-pressed={label.wrap}
              onClick={() => patch({ wrap: !label.wrap })}
            >
              Wrap
            </button>
            <button
              title="Shrink text that does not fit, down to the minimum size"
              aria-pressed={label.fit}
              onClick={() => patch({ fit: !label.fit })}
            >
              Auto fit
            </button>
            {rotate && (
              <button
                title="Turn the label with the object instead of keeping it upright"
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
    <InspectorSection
      title="Ports"
      hint="Named points where connectors attach to this object"
      defaultOpen={false}
    >
      <div className="diagram-actions">
        {item.ports.map((p) => (
          <button
            key={p.id}
            title={`Edit the port “${p.name}”`}
            aria-pressed={p === port}
            onClick={() => choose(p.id)}
          >
            {p.name}
          </button>
        ))}
        <button
          title="Add a connection point to this object"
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
          <div className="diagram-fields diagram-fields--single">
            <TextField
              name="Port name"
              hint="Name shown for this port in lists"
              value={port.name}
              set={(name) => patch({ name })}
            />
            <Choice
              name="Role"
              hint="Whether connectors usually end here (input), start here (output) or both (either). Used to choose between equally close ports"
              choices={["input", "output", "either"]}
              value={port.role}
              set={(role) => patch({ role })}
            />
          </div>
          {port.direction ? (
            <div className="diagram-fields">
              <NumberField
                name="Direction °"
                hint="Direction a connector leaves the port: 0 is right, 90 is down"
                value={(Math.atan2(port.direction[1], port.direction[0]) * 180) / Math.PI}
                set={(v) =>
                  patch({
                    direction: [Math.cos((v * Math.PI) / 180), Math.sin((v * Math.PI) / 180)],
                  })
                }
              />
              <button
                title="Let connectors leave this port in any direction"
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
            <button
              title="Fix the direction connectors leave this port"
              onClick={() => patch({ direction: [1, 0] })}
            >
              Set direction
            </button>
          )}
          {item.kind === "group" && targets.length > 0 && (
            <div className="diagram-choice">
              <span title={bindHint}>Bind to internal port</span>
              <Dropdown
                ariaLabel="Bind to internal port"
                title={bindHint}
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
                    hint={
                      axis === 0
                        ? "Horizontal position across the object: 0 is the left edge, 100 the right"
                        : "Vertical position down the object: 0 is the top edge, 100 the bottom"
                    }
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
            <button
              title="Place this port by its position within the object"
              onClick={() => patch({ location: { kind: "relative", point: [0.5, 0.5] } })}
            >
              Set custom position
            </button>
          )}
          <button
            disabled={referenced}
            title={referenced ? "This port is in use" : "Delete this port"}
            onClick={() => save({ ...item, ports: item.ports.filter((p) => p !== port) })}
          >
            Remove port
          </button>
        </>
      )}
    </InspectorSection>
  );
}

const bindHint =
  "Place this port on a port of an object inside the group, so that it follows the object";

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
            <IconButton
              icon="enter"
              name="Enter group"
              title="Enter group to edit the objects inside it"
              onClick={() => enter(single.id)}
            />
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
              title="Mirror X: flip left to right"
              onClick={() => transform(around(pivot, 0, -1, 1))}
            />
            <IconButton
              icon="mirror-y"
              name="Mirror Y"
              title="Mirror Y: flip top to bottom"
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
        <InspectorSection title="Layout" hint="Position, size and rotation of the selection">
          <div className="diagram-fields">
            <NumberField
              name="X"
              hint="Left edge of the selection, in diagram units"
              value={box.left}
              set={(x) => transform(diagramTranslation(x - box.left, 0))}
            />
            <NumberField
              name="Y"
              hint="Top edge of the selection, in diagram units. Larger values are lower"
              value={box.top}
              set={(y) => transform(diagramTranslation(0, y - box.top))}
            />
            {width(box) > 0 && (
              <NumberField
                name="Width"
                hint="Width of the selection. Labels keep their text size"
                min={0.01}
                value={width(box)}
                set={(w) => transform(around([box.left, box.top], 0, w / width(box), 1))}
              />
            )}
            {height(box) > 0 && (
              <NumberField
                name="Height"
                hint="Height of the selection. Labels keep their text size"
                min={0.01}
                value={height(box)}
                set={(h) => transform(around([box.left, box.top], 0, 1, h / height(box)))}
              />
            )}
            <NumberField
              name="Angle °"
              hint="Clockwise rotation, in degrees"
              value={angle}
              set={(v) => transform(around(pivot, ((v - angle) * Math.PI) / 180))}
            />
            <NumberField
              name="Scale by %"
              hint="Resize the selection and its label text together. 100 keeps the current size"
              min={0.01}
              value={100}
              set={(v) => transform(around(pivot, 0, v / 100, v / 100), v / 100)}
            />
          </div>
          {single?.kind === "node" && single.geometry.kind === "junction" && (
            <div className="diagram-actions">
              <button
                title="Show or hide a dot where the connectors meet"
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
          <InspectorSection
            title="Colors"
            hint="Named colors of this module. Changing one recolors every part that uses it"
          >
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
        <InspectorSection title="Appearance" hint="Fill, outline and transparency of the selection">
          <div className="diagram-fields">
            {canFill && (
              <ColorField
                name="Fill"
                hint="Color inside the shape"
                disabled={disabled}
                value={style.fillColor}
                variable={style.fillVariable}
                options={colors}
                allowNone
                set={(choice) => paint((current) => setDiagramFill(current, choice), true)}
              />
            )}
            <ColorField
              name="Stroke"
              hint="Color of the outline or line"
              disabled={disabled}
              value={style.strokeColor}
              variable={style.strokeVariable}
              options={colors}
              set={(choice) => choice && paint((current) => setDiagramStroke(current, choice))}
            />
            <NumberField
              name="Stroke width"
              hint="Thickness of the outline or line, in diagram units"
              min={0}
              value={style.strokeWidth}
              set={(strokeWidth) => paint((current) => ({ ...current, strokeWidth }))}
            />
            <NumberField
              name="Opacity %"
              hint="0 is fully transparent and 100 is solid"
              min={0}
              max={100}
              value={style.opacity * 100}
              set={(v) => paint((current) => ({ ...current, opacity: v / 100 }))}
            />
          </div>
          <div className="diagram-actions">
            <button
              title="Draw the outline or line with dashes"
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
    offset: [0, -14 * DIAGRAM_AUTHORING_SCALE] as const,
    text: diagramLabel("", DIAGRAM_LIGHT_PALETTE, NEW_LABEL_SIZE),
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
      <InspectorSection title="Connection" hint="Path and ends of this connector">
        <Choice
          name="Route"
          hint="How the connector travels between its ends: directly, through bends, in right angles or along a curve"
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
                title="Add a corner near the end of the connector"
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
                title="Remove the corner nearest the end of the connector"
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
              <button title="Use the previewed route" onClick={() => change(suggestion)}>
                Accept route
              </button>
              <button title="Discard the previewed route" onClick={() => suggest()}>
                Dismiss
              </button>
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
            hint="Symbol drawn where the connector starts"
            choices={markers}
            value={edge.startMarker}
            set={(startMarker) => save({ ...edge, startMarker })}
          />
          <Choice
            name="End marker"
            hint="Symbol drawn where the connector ends"
            choices={markers}
            value={edge.endMarker}
            set={(endMarker) => save({ ...edge, endMarker })}
          />
        </div>
      </InspectorSection>
      <InspectorSection title="Annotation" hint="Text attached to this connector">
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
              hint="Where the text sits along the connector: 0 is the start, 100 the end"
              min={0}
              max={100}
              value={100 * label.t}
              set={(t) => save({ ...edge, label: { ...label, t: t / 100 } })}
            />
            <NumberField
              name="Offset X"
              hint="Moves the text right of its point on the connector. Negative values move it left"
              value={label.offset[0]}
              set={(x) => save({ ...edge, label: { ...label, offset: [x, label.offset[1]] } })}
            />
            <NumberField
              name="Offset Y"
              hint="Moves the text below its point on the connector. Negative values move it up"
              value={label.offset[1]}
              set={(y) => save({ ...edge, label: { ...label, offset: [label.offset[0], y] } })}
            />
          </div>
        )}
      </InspectorSection>
    </>
  );
}
