import { useEffect } from "react";
import type { ChangeEvent, ReactNode, RefObject } from "react";

import {
  AUTOSAVE_INTERVAL_SECONDS,
  KEYBOARD_PAN_SPEED_MULTIPLIER_MAX,
  KEYBOARD_PAN_SPEED_MULTIPLIER_MIN,
  KEYBOARD_PAN_SPEED_MULTIPLIER_STEP,
  LASER_POINTER_DECAY_MAX_SECONDS,
  LASER_POINTER_DECAY_MIN_SECONDS,
  LASER_POINTER_DECAY_STEP_SECONDS,
  MARKDOWN_FONT_SIZE_MAX,
  MARKDOWN_FONT_SIZE_MIN,
  MARKDOWN_FONT_SIZE_STEP,
  type AutosaveIntervalSeconds,
  type LaserPointerSettings,
  type MarkdownBoxAppearance,
  type ProfileApplicationTheme,
} from "@squillpad/core-model";
import {
  ANIMATED_MENU_CLOSE,
  CANVAS_TOOLBAR_HEIGHT_MAX,
  CANVAS_TOOLBAR_HEIGHT_MIN,
  closeAnimatedMenu,
  finishAnimatedMenu,
  prepareAnimatedMenu,
  prepareAnimatedMenuFromSummary,
  refreshAnimatedMenuOrigin,
  type DrawingPreferences,
} from "@squillpad/ui";

import { SettingsIcon } from "./AppChrome";
import { Dropdown } from "./Dropdown";
import { ScrollFrame } from "./ScrollFrame";
import { ToggleSwitch } from "./ToggleSwitch";

const SETTINGS_MENU_GUTTER = 8;
const SETTINGS_MENU_GAP = 6;
const PAGE_BACKGROUND_OPTIONS = [
  { value: "blank", label: "Blank" },
  { value: "ruled", label: "Ruled" },
  { value: "grid", label: "Grid" },
] as const;
const AUTOSAVE_NOTE = "Used only while LAN sharing is off. With sharing on, changes save at once.";

export interface AppSettingsProps {
  readonly detailsRef: RefObject<HTMLDetailsElement | null>;
  readonly markdownBoxAppearance: MarkdownBoxAppearance;
  readonly laserPointerSettings: LaserPointerSettings;
  readonly keyboardPanSpeedMultiplier: number;
  readonly autosaveIntervalSeconds: AutosaveIntervalSeconds;
  readonly efficiencyMode: boolean;
  readonly drawingPreferences: DrawingPreferences;
  readonly palmRejection: boolean;
  readonly canvasToolbarHeightDraft: string;
  readonly authenticatedUsername: string | undefined;
  readonly applicationTheme: ProfileApplicationTheme;
  readonly applicationPageBackground: "blank" | "ruled" | "grid";
  readonly hostSession: boolean;
  readonly lanHostingEnabled: boolean;
  readonly passwordsRequired: boolean;
  readonly clientReadOnly: boolean;
  readonly busy: boolean;
  readonly profileSettingsImportRef: RefObject<HTMLInputElement | null>;
  readonly projectSettingsImportRef: RefObject<HTMLInputElement | null>;
  readonly onMarkdownBoxAppearanceChange: (appearance: MarkdownBoxAppearance) => void;
  readonly onLaserPointerSettingsChange: (settings: LaserPointerSettings) => void;
  readonly onKeyboardPanSpeedMultiplierChange: (multiplier: number) => void;
  readonly onAutosaveIntervalChange: (seconds: AutosaveIntervalSeconds) => void;
  readonly onEfficiencyModeChange: (enabled: boolean) => void;
  readonly onPenDrawsTouchNavigatesChange: (enabled: boolean) => void;
  readonly onRadialToolbarEnabledChange: (enabled: boolean) => void;
  readonly onLeftHandedModeChange: (enabled: boolean) => void;
  readonly onPalmRejectionChange: (enabled: boolean) => void;
  readonly onCanvasToolbarHeightDraftChange: (value: string) => void;
  readonly onCanvasToolbarHeightCommit: () => void;
  readonly onPageBackgroundChange: (background: "blank" | "ruled" | "grid") => void;
  readonly onExportProfileSettings: () => void;
  readonly onImportProfileSettings: (event: ChangeEvent<HTMLInputElement>) => void;
  readonly onExportProjectSettings: () => void;
  readonly onImportProjectSettings: (event: ChangeEvent<HTMLInputElement>) => void;
  readonly onLanHostingEnabledChange: (enabled: boolean) => void;
  readonly onPasswordsRequiredChange: (required: boolean) => void;
  readonly onOpenKeyboardShortcuts: () => void;
}

export function AppSettings({
  detailsRef,
  markdownBoxAppearance,
  laserPointerSettings,
  keyboardPanSpeedMultiplier,
  autosaveIntervalSeconds,
  efficiencyMode,
  drawingPreferences,
  palmRejection,
  canvasToolbarHeightDraft,
  authenticatedUsername,
  applicationTheme,
  applicationPageBackground,
  hostSession,
  lanHostingEnabled,
  passwordsRequired,
  clientReadOnly,
  busy,
  profileSettingsImportRef,
  projectSettingsImportRef,
  onMarkdownBoxAppearanceChange,
  onLaserPointerSettingsChange,
  onKeyboardPanSpeedMultiplierChange,
  onAutosaveIntervalChange,
  onEfficiencyModeChange,
  onPenDrawsTouchNavigatesChange,
  onRadialToolbarEnabledChange,
  onLeftHandedModeChange,
  onPalmRejectionChange,
  onCanvasToolbarHeightDraftChange,
  onCanvasToolbarHeightCommit,
  onPageBackgroundChange,
  onExportProfileSettings,
  onImportProfileSettings,
  onExportProjectSettings,
  onImportProjectSettings,
  onLanHostingEnabledChange,
  onPasswordsRequiredChange,
  onOpenKeyboardShortcuts,
}: AppSettingsProps) {
  useFooterMenuPosition(detailsRef);

  return (
    <details
      ref={detailsRef}
      className="topbar-settings section-settings"
      onToggle={(event) => {
        const details = event.currentTarget;
        if (details.open) positionFooterMenu(details);
        prepareAnimatedMenu(details);
      }}
      onAnimationEnd={(event) => {
        finishAnimatedMenu(event.currentTarget, event.animationName, event.target);
        if (event.animationName === ANIMATED_MENU_CLOSE && !event.currentTarget.open) {
          event.currentTarget.style.removeProperty("--section-settings-menu-left");
          event.currentTarget.style.removeProperty("--section-settings-menu-top");
          event.currentTarget.style.removeProperty("--section-settings-menu-max-height");
        }
      }}
    >
      <summary
        aria-label="Settings"
        title="Settings"
        onClick={(event) => {
          const details = event.currentTarget.parentElement;
          if (details instanceof HTMLDetailsElement && !details.open) {
            positionFooterMenu(details);
          }
          prepareAnimatedMenuFromSummary(event.currentTarget, event);
        }}
      >
        <SettingsIcon />
      </summary>
      <div
        className="topbar-settings__menu section-settings__menu"
        data-animated-menu
        role="group"
        aria-label="Settings"
      >
        <ScrollFrame className="footer-menu__frame">
          <div className="footer-menu__scroll">
            {/*
             * Settings are grouped by where they are stored, each scope with one persistence note,
             * then into titled cards by topic. Every row puts its label at the start and its control
             * at the end; sliders put their value there and run full width beneath. Each scope ends
             * with its transfer buttons.
             */}
            <section className="settings-scope" aria-labelledby="settings-profile-heading">
              <header className="settings-scope__header">
                <h2
                  id="settings-profile-heading"
                  className="settings-scope__heading"
                  title={
                    authenticatedUsername === undefined
                      ? "Saved in this browser. Sign in to keep them with a profile."
                      : `Saved to the ${authenticatedUsername} profile on this host.`
                  }
                >
                  Your preferences
                </h2>
              </header>
              <SettingsGroup id="settings-profile-canvas" title="Canvas">
                <label className="settings-select-control">
                  <span>Page background</span>
                  <Dropdown
                    ariaLabel="Page background"
                    title="Page background"
                    value={applicationPageBackground}
                    options={PAGE_BACKGROUND_OPTIONS}
                    onChange={onPageBackgroundChange}
                  />
                </label>
                <label className="settings-number-control">
                  <span>Toolbar height</span>
                  <span className="settings-number-control__field">
                    <input
                      aria-label="Canvas toolbar height"
                      type="number"
                      min={CANVAS_TOOLBAR_HEIGHT_MIN}
                      max={CANVAS_TOOLBAR_HEIGHT_MAX}
                      step="1"
                      value={canvasToolbarHeightDraft}
                      disabled={clientReadOnly}
                      onChange={(event) => onCanvasToolbarHeightDraftChange(event.target.value)}
                      onBlur={onCanvasToolbarHeightCommit}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") event.currentTarget.blur();
                      }}
                    />
                    <span aria-hidden="true">px</span>
                  </span>
                </label>
                <label className="settings-range-control">
                  <span>Arrow key panning speed</span>
                  <input
                    aria-label="Arrow key panning speed"
                    type="range"
                    min={KEYBOARD_PAN_SPEED_MULTIPLIER_MIN}
                    max={KEYBOARD_PAN_SPEED_MULTIPLIER_MAX}
                    step={KEYBOARD_PAN_SPEED_MULTIPLIER_STEP}
                    value={keyboardPanSpeedMultiplier}
                    disabled={clientReadOnly}
                    onChange={(event) =>
                      onKeyboardPanSpeedMultiplierChange(Number(event.target.value))
                    }
                  />
                  <output>{formatKeyboardPanSpeedMultiplier(keyboardPanSpeedMultiplier)}</output>
                </label>
                <div className="settings-select-control">
                  <span>Keyboard shortcuts</span>
                  <button
                    type="button"
                    className="settings-row-button"
                    aria-label="Keyboard shortcuts"
                    aria-haspopup="dialog"
                    onClick={() => {
                      // The dialog grows from and returns focus to the Settings button.
                      const details = detailsRef.current;
                      const summary = details?.querySelector("summary");
                      summary?.focus({ preventScroll: true });
                      if (details !== null) closeAnimatedMenu(details);
                      onOpenKeyboardShortcuts();
                    }}
                  >
                    Customize…
                  </button>
                </div>
              </SettingsGroup>
              <SettingsGroup id="settings-profile-input" title="Pen and touch">
                <ToggleSwitch
                  className="settings-toggle"
                  checked={drawingPreferences.penDrawsTouchNavigates}
                  disabled={clientReadOnly}
                  label="Pen draws, touch navigates"
                  onChange={onPenDrawsTouchNavigatesChange}
                />
                <ToggleSwitch
                  className="settings-toggle"
                  checked={drawingPreferences.radialToolbarEnabled}
                  disabled={clientReadOnly}
                  label="Radial toolbar"
                  title="Long-press the fullscreen canvas to open a radial toolbar at the pointer."
                  onChange={onRadialToolbarEnabledChange}
                />
                <ToggleSwitch
                  className="settings-toggle"
                  checked={palmRejection}
                  disabled={clientReadOnly}
                  label="Touch input lock"
                  title={`Touch input is blocked on the fullscreen canvas to prevent accidental touches. Hold the patterned circle in the bottom-${drawingPreferences.leftHandedMode === true ? "right" : "left"} corner to temporarily enable touch for panning or zooming.`}
                  onChange={onPalmRejectionChange}
                />
                <ToggleSwitch
                  className="settings-toggle"
                  checked={drawingPreferences.leftHandedMode === true}
                  disabled={clientReadOnly}
                  label="Left-handed mode"
                  title="Moves the minimap, touch input lock release, drawing layer picker and the layers panel's default side to the right edge of the canvas."
                  onChange={onLeftHandedModeChange}
                />
              </SettingsGroup>
              {authenticatedUsername !== undefined && (
                <div
                  className="settings-action-row"
                  role="group"
                  aria-label="Transfer profile settings"
                  title="Settings only; passwords, sessions, and access tokens are never included."
                >
                  <button
                    type="button"
                    aria-label="Export profile settings"
                    onClick={onExportProfileSettings}
                  >
                    <ExportIcon /> Export
                  </button>
                  <button
                    type="button"
                    aria-label="Import profile settings"
                    disabled={busy || clientReadOnly}
                    onClick={() => profileSettingsImportRef.current?.click()}
                  >
                    <ImportIcon /> Import
                  </button>
                  <input
                    ref={profileSettingsImportRef}
                    type="file"
                    accept="application/json,.json"
                    hidden
                    onChange={onImportProfileSettings}
                  />
                </div>
              )}
            </section>
            <section className="settings-scope" aria-labelledby="settings-project-heading">
              <header className="settings-scope__header">
                <h2
                  id="settings-project-heading"
                  className="settings-scope__heading"
                  title="Shared with everyone who opens this project."
                >
                  This project
                </h2>
              </header>
              <SettingsGroup id="settings-project-markdown" title="Markdown">
                <label className="settings-range-control">
                  <span>Box opacity</span>
                  <input
                    aria-label="Markdown box opacity"
                    type="range"
                    min="0"
                    max="1"
                    step="0.05"
                    value={markdownBoxAppearance.opacity}
                    disabled={clientReadOnly}
                    onChange={(event) =>
                      onMarkdownBoxAppearanceChange({
                        ...markdownBoxAppearance,
                        opacity: Number(event.target.value),
                      })
                    }
                  />
                  <output>{Math.round(markdownBoxAppearance.opacity * 100)}%</output>
                </label>
                <label className="settings-range-control">
                  <span>Rendered font size</span>
                  <input
                    aria-label="Rendered Markdown font size"
                    type="range"
                    min={MARKDOWN_FONT_SIZE_MIN}
                    max={MARKDOWN_FONT_SIZE_MAX}
                    step={MARKDOWN_FONT_SIZE_STEP}
                    value={markdownBoxAppearance.fontSize}
                    disabled={clientReadOnly}
                    onChange={(event) =>
                      onMarkdownBoxAppearanceChange({
                        ...markdownBoxAppearance,
                        fontSize: Number(event.target.value),
                      })
                    }
                  />
                  <output>{markdownBoxAppearance.fontSize}px</output>
                </label>
              </SettingsGroup>
              <SettingsGroup id="settings-project-laser" title="Laser pointer">
                <label className="settings-range-control">
                  <span>Trace decay</span>
                  <input
                    aria-label="Laser trace decay"
                    type="range"
                    min={LASER_POINTER_DECAY_MIN_SECONDS}
                    max={LASER_POINTER_DECAY_MAX_SECONDS}
                    step={LASER_POINTER_DECAY_STEP_SECONDS}
                    value={laserPointerSettings.decaySeconds}
                    disabled={clientReadOnly}
                    onChange={(event) =>
                      onLaserPointerSettingsChange({ decaySeconds: Number(event.target.value) })
                    }
                  />
                  <output>{laserPointerSettings.decaySeconds.toFixed(1)}s</output>
                </label>
              </SettingsGroup>
              {hostSession && (
                <>
                  <SettingsGroup id="settings-project-hosting" title="Saving and access">
                    <label className="settings-select-control" title={AUTOSAVE_NOTE}>
                      <span>Autosave</span>
                      <Dropdown
                        ariaLabel="Autosave frequency"
                        title={AUTOSAVE_NOTE}
                        value={String(autosaveIntervalSeconds)}
                        disabled={clientReadOnly}
                        options={AUTOSAVE_INTERVAL_SECONDS.map((seconds) => ({
                          value: String(seconds),
                          label: autosaveIntervalLabel(seconds),
                        }))}
                        onChange={(value) =>
                          onAutosaveIntervalChange(Number(value) as AutosaveIntervalSeconds)
                        }
                      />
                    </label>
                    <ToggleSwitch
                      className="settings-toggle"
                      checked={efficiencyMode}
                      disabled={busy || clientReadOnly}
                      label="Efficiency mode"
                      description="For every browser on this notebook: idle after one minute, fewer pages kept loaded, and hidden idle pages freed until shown. LAN sharing turns off after two minutes with no remote browsers."
                      onChange={onEfficiencyModeChange}
                    />
                    <ToggleSwitch
                      className="settings-toggle"
                      checked={passwordsRequired}
                      disabled={busy || clientReadOnly}
                      label="Require profile passwords"
                      onChange={onPasswordsRequiredChange}
                    />
                    <ToggleSwitch
                      className="settings-toggle"
                      checked={lanHostingEnabled}
                      disabled={busy || clientReadOnly}
                      label="Allow LAN hosting"
                      description="Applies after restarting the notebook host."
                      onChange={onLanHostingEnabledChange}
                    />
                  </SettingsGroup>
                  <div
                    className="settings-action-row"
                    role="group"
                    aria-label="Transfer project settings"
                    title="Project preferences only; hierarchy, names, pages, and content are never included."
                  >
                    <button
                      type="button"
                      aria-label="Export project settings"
                      disabled={busy || clientReadOnly}
                      onClick={onExportProjectSettings}
                    >
                      <ExportIcon /> Export
                    </button>
                    <button
                      type="button"
                      aria-label="Import project settings"
                      disabled={busy || clientReadOnly}
                      onClick={() => projectSettingsImportRef.current?.click()}
                    >
                      <ImportIcon /> Import
                    </button>
                    <input
                      ref={projectSettingsImportRef}
                      type="file"
                      accept="application/json,.json"
                      hidden
                      onChange={onImportProjectSettings}
                    />
                  </div>
                </>
              )}
            </section>
            <footer className="settings-help">
              <HelpGuides theme={applicationTheme} />
            </footer>
          </div>
        </ScrollFrame>
      </div>
    </details>
  );
}

/** Keeps an open sidebar-footer disclosure menu within the viewport as the layout changes. */
export function useFooterMenuPosition(detailsRef: RefObject<HTMLDetailsElement | null>): void {
  useEffect(() => {
    const reposition = () => {
      const details = detailsRef.current;
      if (details === null || !details.open) return;
      positionFooterMenu(details);
      refreshAnimatedMenuOrigin(details);
    };
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    window.visualViewport?.addEventListener("resize", reposition);
    window.visualViewport?.addEventListener("scroll", reposition);
    return () => {
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
      window.visualViewport?.removeEventListener("resize", reposition);
      window.visualViewport?.removeEventListener("scroll", reposition);
    };
  }, [detailsRef]);
}

/** Places a sidebar-footer disclosure menu beside its trigger, above it when roomier. */
export function positionFooterMenu(details: HTMLDetailsElement): void {
  const summary = details.firstElementChild;
  const menu = [...details.children].find(
    (child): child is HTMLElement =>
      child instanceof HTMLElement && child.dataset.animatedMenu !== undefined,
  );
  if (!(summary instanceof HTMLElement) || menu === undefined) return;

  const summaryBounds = summary.getBoundingClientRect();
  const detailsBounds = details.getBoundingClientRect();
  const previousAnimation = menu.style.animation;
  const previousTransform = menu.style.transform;
  menu.style.animation = "none";
  menu.style.transform = "none";
  const menuWidth =
    menu.getBoundingClientRect().width ||
    Math.min(20 * 16, Math.max(0, window.innerWidth - SETTINGS_MENU_GUTTER * 2));
  menu.style.animation = previousAnimation;
  menu.style.transform = previousTransform;

  const viewportWidth = window.visualViewport?.width ?? window.innerWidth;
  const viewportHeight = window.visualViewport?.height ?? window.innerHeight;
  const left = Math.max(
    SETTINGS_MENU_GUTTER,
    Math.min(summaryBounds.left, viewportWidth - menuWidth - SETTINGS_MENU_GUTTER),
  );
  // The trigger sits in the sidebar footer, so open upward when more room is above it.
  const spaceBelow =
    viewportHeight - summaryBounds.bottom - SETTINGS_MENU_GAP - SETTINGS_MENU_GUTTER;
  const spaceAbove = summaryBounds.top - SETTINGS_MENU_GAP - SETTINGS_MENU_GUTTER;
  // The panel's own height is capped, so add back what its inner scroller hides.
  const scroller = menu.querySelector<HTMLElement>(".footer-menu__scroll");
  const menuHeight =
    scroller === null
      ? menu.scrollHeight
      : menu.offsetHeight - scroller.clientHeight + scroller.scrollHeight;
  const openAbove = spaceBelow < menuHeight && spaceAbove > spaceBelow;
  const maxHeight = Math.max(0, openAbove ? spaceAbove : spaceBelow);
  const top = openAbove
    ? summaryBounds.top - SETTINGS_MENU_GAP - Math.min(menuHeight, maxHeight)
    : summaryBounds.bottom + SETTINGS_MENU_GAP;
  details.style.setProperty("--section-settings-menu-left", `${left - detailsBounds.left}px`);
  details.style.setProperty("--section-settings-menu-top", `${top - detailsBounds.top}px`);
  details.style.setProperty("--section-settings-menu-max-height", `${maxHeight}px`);
}

function formatKeyboardPanSpeedMultiplier(value: number): string {
  return `${value}×`;
}

/** A titled card of related settings within one storage scope. */
function SettingsGroup({
  id,
  title,
  children,
}: {
  readonly id: string;
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="settings-group" role="group" aria-labelledby={id}>
      <h3 id={id} className="settings-group__heading">
        {title}
      </h3>
      <div className="settings-group__card">{children}</div>
    </div>
  );
}

export function HelpGuides({ theme }: { readonly theme: ProfileApplicationTheme }) {
  return (
    <a
      className="settings-guide-link"
      href={`./docs.html?theme=${theme}`}
      target="_blank"
      rel="noopener noreferrer"
      title="Open the full guide in a new tab"
    >
      <GuideIcon />
      <span>Guide</span>
    </a>
  );
}

function ExportIcon() {
  return (
    <svg className="settings-button-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 15V4m-4 4 4-4 4 4M5 14v5h14v-5" />
    </svg>
  );
}

function ImportIcon() {
  return (
    <svg className="settings-button-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 4v11m-4-4 4 4 4-4M5 14v5h14v-5" />
    </svg>
  );
}

function GuideIcon() {
  return (
    <svg className="settings-button-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 5.5C6.5 4.5 9.5 4.5 12 6c2.5-1.5 5.5-1.5 8-.5v13c-2.5-1-5.5-1-8 .5-2.5-1.5-5.5-1.5-8-.5z" />
      <path d="M12 6v13" />
    </svg>
  );
}

function autosaveIntervalLabel(seconds: AutosaveIntervalSeconds): string {
  if (seconds === 0) return "Never";
  if (seconds < 60) return `${seconds} seconds`;
  return `${seconds / 60} minute${seconds === 60 ? "" : "s"}`;
}
