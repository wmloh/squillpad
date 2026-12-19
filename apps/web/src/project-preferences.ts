import { useMemo, useState, type RefObject } from "react";
import {
  DEFAULT_LASER_POINTER_SETTINGS,
  DEFAULT_MARKDOWN_BOX_APPEARANCE,
  EMPTY_MARKDOWN_COLOR_STYLE_LIBRARY,
  DEFAULT_AUTOSAVE_INTERVAL_SECONDS,
  readAutosaveIntervalSeconds,
  readCardTemplates,
  readEfficiencyMode,
  readMarkdownTemplates,
  sortCardTemplates,
  sortMarkdownTemplates,
  readLaserPointerSettings,
  readMarkdownBoxAppearance,
  readMarkdownColorStyles,
  type AutosaveIntervalSeconds,
  type CardTemplate,
  type LaserPointerSettings,
  type MarkdownTemplate,
  type MarkdownBoxAppearance,
  type MarkdownColorStyleLibrary,
  type NotebookHierarchy,
} from "@squillpad/core-model";
import type { HierarchyCommand } from "./app-types";

export function projectPreferences(
  metadata: NotebookHierarchy["notebook"]["settings"]["metadata"] = {},
) {
  return {
    markdownBoxAppearance: readMarkdownBoxAppearance(metadata) ?? DEFAULT_MARKDOWN_BOX_APPEARANCE,
    markdownColorStyles: readMarkdownColorStyles(metadata) ?? EMPTY_MARKDOWN_COLOR_STYLE_LIBRARY,
    laserPointerSettings: readLaserPointerSettings(metadata) ?? DEFAULT_LASER_POINTER_SETTINGS,
    autosaveIntervalSeconds:
      readAutosaveIntervalSeconds(metadata) ?? DEFAULT_AUTOSAVE_INTERVAL_SECONDS,
    efficiencyMode: readEfficiencyMode(metadata),
    cardTemplates: readCardTemplates(metadata),
    markdownTemplates: readMarkdownTemplates(metadata),
  };
}

export function useProjectPreferences(
  hierarchy: NotebookHierarchy | undefined,
  command: (value: HierarchyCommand) => Promise<void>,
  clientReadOnlyRef: RefObject<boolean>,
  hostSessionRef: RefObject<boolean>,
) {
  const [optimistic, setOptimistic] = useState<{
    hierarchy: NotebookHierarchy | undefined;
    preferences: ReturnType<typeof projectPreferences>;
  }>();
  const metadata = hierarchy?.notebook.settings.metadata;
  const projected = useMemo(() => projectPreferences(metadata), [metadata]);
  const preferences =
    optimistic !== undefined && optimistic.hierarchy === hierarchy
      ? optimistic.preferences
      : projected;
  const patch = <Key extends keyof typeof preferences>(
    key: Key,
    value: (typeof preferences)[Key],
  ) => {
    setOptimistic((current) => ({
      hierarchy,
      preferences: {
        ...(current !== undefined && current.hierarchy === hierarchy
          ? current.preferences
          : preferences),
        [key]: value,
      },
    }));
  };

  const updateMarkdownBoxAppearance = (appearance: MarkdownBoxAppearance) => {
    if (clientReadOnlyRef.current) return;
    patch("markdownBoxAppearance", appearance);
    void command({
      action: "update-markdown-box-appearance",
      opacity: appearance.opacity,
      fontSize: appearance.fontSize,
    });
  };

  const updateMarkdownColorStyles = (library: MarkdownColorStyleLibrary) => {
    if (clientReadOnlyRef.current) return;
    patch("markdownColorStyles", library);
    void command({ action: "update-markdown-color-styles", library });
  };

  const updateLaserPointerSettings = (settings: LaserPointerSettings) => {
    if (clientReadOnlyRef.current) return;
    patch("laserPointerSettings", settings);
    void command({
      action: "update-laser-pointer-settings",
      decaySeconds: settings.decaySeconds,
    });
  };

  const updateAutosaveFrequency = (seconds: AutosaveIntervalSeconds) => {
    if (!hostSessionRef.current || clientReadOnlyRef.current) return;
    patch("autosaveIntervalSeconds", seconds);
    void command({ action: "update-autosave-frequency", intervalSeconds: seconds });
  };

  const updateEfficiencyMode = (enabled: boolean) => {
    if (!hostSessionRef.current || clientReadOnlyRef.current) return;
    patch("efficiencyMode", enabled);
    void command({ action: "update-efficiency-mode", enabled });
  };

  const saveCardTemplate = (template: CardTemplate) => {
    if (clientReadOnlyRef.current) return;
    patch(
      "cardTemplates",
      sortCardTemplates([
        ...preferences.cardTemplates.filter((item) => item.id !== template.id),
        template,
      ]),
    );
    void command({ action: "save-card-template", template });
  };

  const deleteCardTemplate = (templateId: string) => {
    if (clientReadOnlyRef.current) return;
    patch(
      "cardTemplates",
      preferences.cardTemplates.filter((item) => item.id !== templateId),
    );
    void command({ action: "delete-card-template", templateId });
  };

  const saveMarkdownTemplate = (template: MarkdownTemplate) => {
    if (clientReadOnlyRef.current) return;
    patch(
      "markdownTemplates",
      sortMarkdownTemplates([
        ...preferences.markdownTemplates.filter((item) => item.id !== template.id),
        template,
      ]),
    );
    void command({ action: "save-markdown-template", template });
  };

  const deleteMarkdownTemplate = (templateId: string) => {
    if (clientReadOnlyRef.current) return;
    patch(
      "markdownTemplates",
      preferences.markdownTemplates.filter((item) => item.id !== templateId),
    );
    void command({ action: "delete-markdown-template", templateId });
  };

  return {
    ...preferences,
    saveCardTemplate,
    deleteCardTemplate,
    saveMarkdownTemplate,
    deleteMarkdownTemplate,
    updateMarkdownBoxAppearance,
    updateMarkdownColorStyles,
    updateLaserPointerSettings,
    updateAutosaveFrequency,
    updateEfficiencyMode,
  };
}
