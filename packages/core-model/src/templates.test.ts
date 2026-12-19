import { describe, expect, it } from "vitest";

import { DEFAULT_LAYER, type CanvasLayer, type CanvasRecord } from "./canonical-format.js";
import {
  matchTemplateLayers,
  normalizeTemplateName,
  substituteTemplateMarkdown,
  templateBounds,
  validateTemplateManifest,
} from "./templates.js";

const ID = "11111111-1111-4111-8111-111111111111";
const LAYER_A = "22222222-2222-4222-8222-222222222222";
const LAYER_B = "33333333-3333-4333-8333-333333333333";

const block = (id: string, x: number, y: number, layerId?: string): CanvasRecord => ({
  id,
  kind: "markdown",
  position: [x, y],
  z: 0,
  width: 100,
  height: 40,
  source: `markdown/${id}.md`,
  ...(layerId === undefined ? {} : { layerId }),
});

describe("template manifests", () => {
  const manifest = {
    schemaVersion: 1,
    id: ID,
    name: "Weekly review",
    scope: "page",
    createdAt: "2026-12-14T10:00:00.000Z",
    updatedAt: "2026-12-14T10:00:00.000Z",
  };

  it("accepts a valid manifest and rejects unknown keys, bad names and scopes", () => {
    expect(validateTemplateManifest(manifest).success).toBe(true);
    const invalid = validateTemplateManifest({
      ...manifest,
      name: " padded ",
      scope: "region",
      extra: true,
    });
    expect(invalid.success).toBe(false);
    if (!invalid.success) {
      expect(invalid.issues.map((issue) => issue.path).sort()).toEqual([
        "$.extra",
        "$.name",
        "$.scope",
      ]);
    }
  });

  it("normalizes names and refuses blank ones", () => {
    expect(normalizeTemplateName("  Meeting \n notes ")).toBe("Meeting notes");
    expect(normalizeTemplateName("   ")).toBeUndefined();
    expect(normalizeTemplateName("x".repeat(150))).toHaveLength(100);
  });
});

describe("template substitution", () => {
  it("replaces date and title placeholders and leaves other braces alone", () => {
    expect(
      substituteTemplateMarkdown(
        { a: "# {{title}}\n{{ date }} · {{other}}", b: "{{title}}{{title}}" },
        { date: "2026-12-14", title: "Standup" },
      ),
    ).toEqual({ a: "# Standup\n2026-12-14 · {{other}}", b: "StandupStandup" });
  });
});

describe("template geometry and layers", () => {
  it("unions record bounds", () => {
    expect(templateBounds([block("a", 10, 20), block("b", 200, -30)])).toEqual({
      x: 10,
      y: -30,
      width: 290,
      height: 90,
    });
    expect(templateBounds([])).toBeUndefined();
  });

  it("puts default-layer records on the active layer, matches names and recreates missing layers", () => {
    const templateLayers: CanvasLayer[] = [
      DEFAULT_LAYER,
      { id: LAYER_A, name: "Notes", visible: false, locked: true, order: 1 },
      { id: LAYER_B, name: "Sketch", visible: true, locked: false, order: 2 },
      {
        id: "44444444-4444-4444-8444-444444444444",
        name: "Unused",
        visible: true,
        locked: false,
        order: 3,
      },
    ];
    const target: CanvasLayer[] = [
      DEFAULT_LAYER,
      {
        id: "55555555-5555-4555-8555-555555555555",
        name: " notes ",
        visible: true,
        locked: false,
        order: 4,
      },
    ];
    const match = matchTemplateLayers(
      templateLayers,
      [block("a", 0, 0), block("b", 0, 0, LAYER_A), block("c", 0, 0, LAYER_B)],
      target,
      "55555555-5555-4555-8555-555555555555",
      () => "66666666-6666-4666-8666-666666666666",
    );
    expect(match.changed).toBe(true);
    expect([...match.layerIds]).toEqual([
      [DEFAULT_LAYER.id, "55555555-5555-4555-8555-555555555555"],
      [LAYER_A, "55555555-5555-4555-8555-555555555555"],
      [LAYER_B, "66666666-6666-4666-8666-666666666666"],
    ]);
    expect(match.layers.at(-1)).toEqual({
      id: "66666666-6666-4666-8666-666666666666",
      name: "Sketch",
      visible: true,
      locked: false,
      order: 5,
    });
    const unchanged = matchTemplateLayers(
      undefined,
      [block("a", 0, 0)],
      target,
      "default",
      () => "",
    );
    expect(unchanged).toMatchObject({ changed: false, layers: target });
  });
});
