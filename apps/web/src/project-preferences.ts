import { useMemo, useState, type RefObject } from "react";
import {
  DEFAULT_LASER_POINTER_SETTINGS,
  DEFAULT_MARKDOWN_BOX_APPEARANCE,
  EMPTY_MARKDOWN_COLOR_STYLE_LIBRARY,
  DEFAULT_AUTOSAVE_INTERVAL_SECONDS,
  readAutosaveIntervalSeconds,
  readLaserPointerSettings,
  readMarkdownBoxAppearance,
  readMarkdownColorStyles,
  type AutosaveIntervalSeconds,
  type LaserPointerSettings,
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

  return {
    ...preferences,
    updateMarkdownBoxAppearance,
    updateMarkdownColorStyles,
    updateLaserPointerSettings,
    updateAutosaveFrequency,
  };
}
