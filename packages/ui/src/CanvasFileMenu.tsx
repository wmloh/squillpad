import type { Ref } from "react";

import {
  closeAnimatedMenu,
  finishAnimatedMenu,
  prepareAnimatedMenu,
  prepareAnimatedMenuFromSummary,
} from "./animated-menu";
import { Dropdown } from "./Dropdown";

export type CanvasExportRegionMode = "content" | "visible" | "selection";

export interface CanvasFileMenuProps {
  readonly detailsRef?: Ref<HTMLDetailsElement>;
  readonly disabled?: boolean;
  readonly importDisabled?: boolean;
  readonly exportRegionMode: CanvasExportRegionMode;
  readonly onExportMarkdown: () => void;
  readonly onExportPng: () => void | Promise<void>;
  readonly onExportPdf?: (() => void | Promise<void>) | undefined;
  readonly onExportRegionModeChange: (mode: CanvasExportRegionMode) => void;
  readonly onExportSvg: () => void;
  readonly onImportMarkdown: () => void;
  /** Saves the whole page as a shared template; the entry is hidden when omitted. */
  readonly onSaveAsTemplate?: (() => void) | undefined;
  readonly selectionAvailable: boolean;
}

export function CanvasFileMenu({
  detailsRef,
  disabled = false,
  importDisabled = false,
  exportRegionMode,
  onExportMarkdown,
  onExportPng,
  onExportPdf,
  onExportRegionModeChange,
  onExportSvg,
  onImportMarkdown,
  onSaveAsTemplate,
  selectionAvailable,
}: CanvasFileMenuProps) {
  return (
    <details
      ref={detailsRef}
      className="tool-group canvas-export-menu"
      aria-disabled={disabled}
      onToggle={(event) => prepareAnimatedMenu(event.currentTarget)}
      onAnimationEnd={(event) =>
        finishAnimatedMenu(event.currentTarget, event.animationName, event.target)
      }
      onClick={(event) => {
        // The export-region combobox is an inline preference, so its list stays in this menu.
        if (
          event.target instanceof Element &&
          event.target.closest('button:not([role="combobox"])') !== null
        ) {
          closeAnimatedMenu(event.currentTarget);
        }
      }}
    >
      <summary
        aria-label="Page actions"
        title="Import and export Markdown and images, or save the page as a template"
        onClick={(event) => {
          if (disabled) event.preventDefault();
          else prepareAnimatedMenuFromSummary(event.currentTarget, event);
        }}
      >
        Page
      </summary>
      <div
        className="canvas-export-menu__content"
        data-animated-menu
        role="group"
        aria-label="Import and export"
      >
        <button
          type="button"
          disabled={disabled || importDisabled}
          title="Import a Markdown file"
          onClick={onImportMarkdown}
        >
          Import Markdown
        </button>
        <button
          type="button"
          disabled={disabled}
          title="Export Markdown in reading order"
          onClick={onExportMarkdown}
        >
          Export page Markdown
        </button>
        <Dropdown
          ariaLabel="Export region"
          title="Region to export as an image or SVG"
          disabled={disabled}
          value={exportRegionMode}
          options={[
            { value: "content", label: "Content bounds" },
            { value: "visible", label: "Visible viewport" },
            { value: "selection", label: "Selected objects", disabled: !selectionAvailable },
          ]}
          onChange={onExportRegionModeChange}
        />
        <button
          type="button"
          disabled={disabled}
          title="Export the page as editable vector SVG"
          onClick={onExportSvg}
        >
          Export SVG
        </button>
        <button
          type="button"
          disabled={disabled}
          title="Export the page as a PNG image"
          onClick={() => void onExportPng()}
        >
          Export PNG
        </button>
        {onExportPdf !== undefined && (
          <button
            type="button"
            disabled={disabled}
            title="Export all discrete pages as one PDF"
            onClick={() => void onExportPdf()}
          >
            Export PDF
          </button>
        )}
        {onSaveAsTemplate !== undefined && (
          <button
            type="button"
            disabled={disabled}
            title="Save this page as a template shared with everyone using the notebook"
            onClick={onSaveAsTemplate}
          >
            Save page as template…
          </button>
        )}
      </div>
    </details>
  );
}
