import { describe, expect, it } from "vitest";

import {
  expandMarkdownTemplate,
  markdownTemplateProblems,
  mergeMarkdownTemplates,
  readMarkdownTemplates,
  withMarkdownTemplate,
  withoutMarkdownTemplate,
  type MarkdownTemplate,
} from "./markdown-templates.js";
import {
  createProjectSettingsExport,
  isProjectSettingsExport,
  mergePortableProjectSettings,
} from "./project-settings.js";
import { substituteTemplateText } from "./templates.js";

const id = (n: number) => `20000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const template = (n: number, name: string, body = `${name} body`): MarkdownTemplate => ({
  id: id(n),
  name,
  body,
});
const VALUES = { date: "2026-12-15", title: "Plans" };

describe("Markdown templates", () => {
  it("stores, replaces, sorts and deletes templates in project metadata", () => {
    let metadata = withMarkdownTemplate({ other: 1 }, template(2, "Standup"));
    metadata = withMarkdownTemplate(metadata, template(1, "agenda"));
    metadata = withMarkdownTemplate(metadata, template(2, "Standup", "Changed"));
    expect(readMarkdownTemplates(metadata)).toEqual([
      template(1, "agenda"),
      template(2, "Standup", "Changed"),
    ]);
    expect(() => withMarkdownTemplate(metadata, template(3, " AGENDA "))).toThrow();
    expect(() => withMarkdownTemplate(metadata, { ...template(3, "x"), id: "bad" })).toThrow();
    metadata = withoutMarkdownTemplate(metadata, id(1));
    expect(readMarkdownTemplates(metadata)).toEqual([template(2, "Standup", "Changed")]);
    expect(metadata.other).toBe(1);
  });

  it("explains problems before saving", () => {
    const existing = [template(1, "Standup")];
    expect(markdownTemplateProblems(template(2, "  "), existing)).toEqual([
      "Give the template a name.",
    ]);
    expect(markdownTemplateProblems(template(2, "standup"), existing)).toEqual([
      "Another Markdown template already has this name.",
    ]);
    expect(markdownTemplateProblems(template(1, "Standup", "new"), existing)).toEqual([]);
  });

  it("leaves tag reference tokens untouched", () => {
    const body = "{{tag:date}} {{tag:guide/title}} {{tag:cursor}} {{title}}{{cursor}}";
    expect(expandMarkdownTemplate(body, VALUES)).toEqual({
      text: `{{tag:date}} {{tag:guide/title}} {{tag:cursor}} ${VALUES.title}`,
      caret: `{{tag:date}} {{tag:guide/title}} {{tag:cursor}} ${VALUES.title}`.length,
    });
    expect(substituteTemplateText("{{ tag:date }} {{tag:date}}", VALUES)).toBe(
      "{{ tag:date }} {{tag:date}}",
    );
  });

  it("fills placeholders and places the caret at the first cursor marker", () => {
    expect(
      expandMarkdownTemplate("# {{ title }} {{date}}\n- {{cursor}}\n{{cursor}}x", VALUES),
    ).toEqual({ text: "# Plans 2026-12-15\n- \nx", caret: 21 });
    expect(expandMarkdownTemplate("{{other}}", VALUES)).toEqual({
      text: "{{other}}",
      caret: 9,
    });
  });

  it("travels with project settings and merges by name then ID", () => {
    const empty = createProjectSettingsExport({ defaultZoom: 1, metadata: {} });
    expect(empty.settings).not.toHaveProperty("markdownTemplates");
    const exported = createProjectSettingsExport({
      defaultZoom: 1,
      metadata: withMarkdownTemplate({}, template(1, "Standup")),
    });
    expect(isProjectSettingsExport(exported)).toBe(true);
    expect(exported.settings.markdownTemplates).toEqual([template(1, "Standup")]);

    const current = withMarkdownTemplate(
      withMarkdownTemplate({}, template(5, "standup", "old")),
      template(6, "Retro"),
    );
    const merged = mergePortableProjectSettings(
      { defaultZoom: 1, metadata: current },
      exported.settings,
    );
    expect(readMarkdownTemplates(merged.metadata)).toEqual([
      template(6, "Retro"),
      { ...template(1, "Standup"), id: id(5) },
    ]);
    expect(() =>
      mergeMarkdownTemplates([template(1, "A")], [template(5, "A"), template(1, "B")]),
    ).toThrow(/ambiguous/);
    expect(
      isProjectSettingsExport({
        ...exported,
        settings: { ...exported.settings, markdownTemplates: [template(1, "A"), template(2, "a")] },
      }),
    ).toBe(false);
  });
});
