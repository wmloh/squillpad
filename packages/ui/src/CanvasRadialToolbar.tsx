import { useState, type CSSProperties, type Dispatch, type SetStateAction } from "react";

import type { DrawingTool } from "./drawing-preferences";
import type { Point } from "./canvas-camera";
import type { ToolIconPlacement } from "./ToolIcon";

import { canvasToolAction } from "./canvas-tool-actions";
import {
  EraserToolIcon,
  HighlighterToolIcon,
  LaserToolIcon,
  PenToolIcon,
  TextToolIcon,
} from "./canvas-tool-icons";
import { useShortcutBindings } from "./keyboard-shortcut-context";

export interface RadialMenuState {
  readonly anchor: Point;
  readonly pointerId: number;
}

export interface RadialSectorGlow {
  readonly id: string;
  readonly path: string;
}

export type RadialTool = Extract<DrawingTool, "text" | "pen" | "highlighter" | "eraser" | "laser">;

export { RADIAL_LONG_PRESS_MS, RADIAL_HOLD_CANCEL_DISTANCE_SCREEN_PX } from "./canvas-radial-hold";
export const RADIAL_MENU_DIAMETER_SCREEN_PX = 220;
export const RADIAL_MENU_EXTENT_SCREEN_PX = RADIAL_MENU_DIAMETER_SCREEN_PX / 2;

const RADIAL_MENU_BASE_DIAMETER_SCREEN_PX = 206;
const RADIAL_MENU_SCALE = RADIAL_MENU_DIAMETER_SCREEN_PX / RADIAL_MENU_BASE_DIAMETER_SCREEN_PX;
const RADIAL_MENU_RADIUS = 100 * RADIAL_MENU_SCALE;
const RADIAL_CENTER_RADIUS = 20 * RADIAL_MENU_SCALE;
// Tool icons sit in the inner ring; colors take the outer ring, whose longer arcs keep up to
// twelve colors comfortable stylus targets.
const RADIAL_TOOL_INNER_RADIUS = RADIAL_CENTER_RADIUS;
const RADIAL_TOOL_OUTER_RADIUS = 54 * RADIAL_MENU_SCALE;
const RADIAL_TOOL_ICON_RADIUS = (RADIAL_TOOL_INNER_RADIUS + RADIAL_TOOL_OUTER_RADIUS) / 2;
const RADIAL_TOOL_ICON_SIZE = 20;
const RADIAL_COLOR_INNER_RADIUS = RADIAL_TOOL_OUTER_RADIUS;
const RADIAL_COLOR_OUTER_RADIUS = RADIAL_MENU_RADIUS;
const RADIAL_MENU_VIEW_BOX = `-${RADIAL_MENU_EXTENT_SCREEN_PX} -${RADIAL_MENU_EXTENT_SCREEN_PX} ${RADIAL_MENU_DIAMETER_SCREEN_PX} ${RADIAL_MENU_DIAMETER_SCREEN_PX}`;

/** Colors shown at once; larger palettes page through one fewer plus a next-page sector. */
export const RADIAL_COLOR_SECTOR_LIMIT = 12;

/** The colors on one radial page and whether the ring needs a next-page sector. */
export function radialColorPage(
  colorCount: number,
  page: number,
): { readonly start: number; readonly end: number; readonly pageCount: number } {
  if (colorCount <= RADIAL_COLOR_SECTOR_LIMIT) return { start: 0, end: colorCount, pageCount: 1 };
  const perPage = RADIAL_COLOR_SECTOR_LIMIT - 1;
  const pageCount = Math.ceil(colorCount / perPage);
  const bounded = ((page % pageCount) + pageCount) % pageCount;
  const start = bounded * perPage;
  return { start, end: Math.min(colorCount, start + perPage), pageCount };
}

/** The page that shows a palette position, so the menu opens on the active color. */
export function radialColorPageOf(colorCount: number, index: number): number {
  if (colorCount <= RADIAL_COLOR_SECTOR_LIMIT || index < 0) return 0;
  return Math.floor(index / (RADIAL_COLOR_SECTOR_LIMIT - 1));
}

const RADIAL_TOOLS: readonly {
  readonly tool: RadialTool;
  readonly label: string;
  readonly Icon: (placement: ToolIconPlacement) => React.JSX.Element;
}[] = [
  { tool: "text", label: "Text", Icon: TextToolIcon },
  { tool: "pen", label: "Pen", Icon: PenToolIcon },
  { tool: "highlighter", label: "Highlighter", Icon: HighlighterToolIcon },
  { tool: "eraser", label: "Erase", Icon: EraserToolIcon },
  { tool: "laser", label: "Laser", Icon: LaserToolIcon },
];

interface CanvasRadialToolbarProps {
  readonly radialMenu: RadialMenuState | undefined;
  readonly overlayZIndex: number;
  readonly readOnly: boolean;
  readonly tool: DrawingTool;
  readonly radialPalette: readonly string[];
  /** The palette position of the active color, or -1 when no palette color is active. */
  readonly radialActiveIndex: number;
  readonly radialSectorGlow: RadialSectorGlow | undefined;
  readonly onSectorGlowChange: Dispatch<SetStateAction<RadialSectorGlow | undefined>>;
  readonly onToolChange: (tool: RadialTool) => void;
  /** Chooses a color by its palette position. */
  readonly onColorChange: (index: number) => void;
  readonly onClose: () => void;
}

export function CanvasRadialToolbar({
  radialMenu,
  overlayZIndex,
  readOnly,
  tool,
  radialPalette,
  radialActiveIndex,
  radialSectorGlow,
  onSectorGlowChange,
  onToolChange,
  onColorChange,
  onClose,
}: CanvasRadialToolbarProps) {
  const shortcuts = useShortcutBindings();
  // Each opening starts on the page holding the active color.
  const [colorPage, setColorPage] = useState<{
    readonly menu: RadialMenuState | undefined;
    readonly page: number;
  }>({ menu: undefined, page: 0 });
  if (radialMenu === undefined || readOnly) return null;
  const page =
    colorPage.menu === radialMenu
      ? colorPage.page
      : radialColorPageOf(radialPalette.length, radialActiveIndex);
  const { start, end, pageCount } = radialColorPage(radialPalette.length, page);
  const pageColors = radialPalette.slice(start, end);
  const colorSectorCount = pageColors.length + (pageCount > 1 ? 1 : 0);
  const colorSweep = 360 / Math.max(1, colorSectorCount);
  // A lone sector is drawn just short of a full circle so its arcs stay well defined.
  const colorSectorSweep = colorSectorCount === 1 ? 359.99 : colorSweep;
  const showNextPage = () =>
    setColorPage({ menu: radialMenu, page: (page + 1) % Math.max(1, pageCount) });
  const nextPageAngle = -90 + pageColors.length * colorSweep;
  const nextPagePath = radialSectorPath(
    RADIAL_COLOR_INNER_RADIUS,
    RADIAL_COLOR_OUTER_RADIUS,
    nextPageAngle,
    colorSweep,
  );
  const nextPageLabelPoint = radialPoint(
    (RADIAL_COLOR_INNER_RADIUS + RADIAL_COLOR_OUTER_RADIUS) / 2,
    nextPageAngle,
  );

  const radialMenuStyle = {
    left: radialMenu.anchor.x,
    top: radialMenu.anchor.y,
    zIndex: overlayZIndex,
    "--canvas-radial-menu-diameter": `${RADIAL_MENU_DIAMETER_SCREEN_PX}px`,
    "--canvas-radial-menu-extent": `${RADIAL_MENU_EXTENT_SCREEN_PX}px`,
  } as CSSProperties;

  return (
    <div
      className="canvas-radial-menu"
      role="dialog"
      aria-label="Long-press radial toolbar"
      style={radialMenuStyle}
      onPointerDown={(event) => event.stopPropagation()}
      onPointerUp={(event) => event.stopPropagation()}
      onPointerCancel={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
    >
      <div className="canvas-radial-menu__halo" aria-hidden="true" />
      <div className="canvas-radial-menu__glass-layer" aria-hidden="true" />
      <svg className="canvas-radial-menu__disc" viewBox={RADIAL_MENU_VIEW_BOX}>
        <g role="group" aria-label="Radial tools">
          {RADIAL_TOOLS.map(({ tool: radialTool, label, Icon }, index) => {
            const angle = -90 + (index - 1) * (360 / RADIAL_TOOLS.length);
            const sectorId = `tool-${radialTool}`;
            const sectorPath = radialSectorPath(
              RADIAL_TOOL_INNER_RADIUS,
              RADIAL_TOOL_OUTER_RADIUS,
              angle,
              360 / RADIAL_TOOLS.length,
            );
            const action = canvasToolAction(
              radialTool,
              tool,
              readOnly,
              false,
              onToolChange,
              shortcuts,
            );
            const selectTool = () => {
              action.select();
              onClose();
            };
            const iconCenter = radialPoint(RADIAL_TOOL_ICON_RADIUS, angle);
            return (
              <g
                key={radialTool}
                className={`canvas-radial-menu__sector canvas-radial-menu__tool${action.active ? " is-active" : ""}`}
                role="button"
                tabIndex={0}
                aria-label={`Choose ${label.toLowerCase()} tool in radial toolbar`}
                aria-pressed={action.active}
                data-radial-angle={angle}
                onPointerEnter={() => onSectorGlowChange({ id: sectorId, path: sectorPath })}
                onPointerLeave={() =>
                  onSectorGlowChange((current) => (current?.id === sectorId ? undefined : current))
                }
                onFocus={() => onSectorGlowChange({ id: sectorId, path: sectorPath })}
                onBlur={() =>
                  onSectorGlowChange((current) => (current?.id === sectorId ? undefined : current))
                }
                onClick={selectTool}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" && event.key !== " ") return;
                  event.preventDefault();
                  selectTool();
                }}
              >
                <path className="canvas-radial-menu__sector-shape" d={sectorPath} />
                <title>{label}</title>
                <g className="canvas-radial-menu__icon">
                  <Icon
                    x={iconCenter.x - RADIAL_TOOL_ICON_SIZE / 2}
                    y={iconCenter.y - RADIAL_TOOL_ICON_SIZE / 2}
                    size={RADIAL_TOOL_ICON_SIZE}
                  />
                </g>
              </g>
            );
          })}
        </g>
        <g
          role="group"
          aria-label={
            pageCount > 1
              ? `Radial colors, page ${(page % pageCount) + 1} of ${pageCount}`
              : "Radial colors"
          }
          onWheel={(event) => {
            if (pageCount <= 1 || event.deltaY === 0) return;
            const step = event.deltaY > 0 ? 1 : -1;
            setColorPage({ menu: radialMenu, page: (page + step + pageCount) % pageCount });
          }}
        >
          {pageColors.map((color, offset) => {
            const index = start + offset;
            const angle = -90 + offset * colorSweep;
            const sectorId = `color-${index}`;
            const sectorPath = radialSectorPath(
              RADIAL_COLOR_INNER_RADIUS,
              RADIAL_COLOR_OUTER_RADIUS,
              angle,
              colorSectorSweep,
            );
            const selectColor = () => onColorChange(index);
            const active = radialActiveIndex === index;
            return (
              <g
                key={`${color}-${index}`}
                className={`canvas-radial-menu__sector canvas-radial-menu__color${active ? " is-active" : ""}`}
                role="button"
                tabIndex={0}
                aria-label={`Radial color ${color}`}
                aria-pressed={active}
                onPointerEnter={() => onSectorGlowChange({ id: sectorId, path: sectorPath })}
                onPointerLeave={() =>
                  onSectorGlowChange((current) => (current?.id === sectorId ? undefined : current))
                }
                onFocus={() => onSectorGlowChange({ id: sectorId, path: sectorPath })}
                onBlur={() =>
                  onSectorGlowChange((current) => (current?.id === sectorId ? undefined : current))
                }
                onClick={selectColor}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" && event.key !== " ") return;
                  event.preventDefault();
                  selectColor();
                }}
              >
                <path
                  className="canvas-radial-menu__sector-shape"
                  d={sectorPath}
                  style={{ fill: color }}
                />
              </g>
            );
          })}
          {pageCount > 1 && (
            <g
              className="canvas-radial-menu__sector canvas-radial-menu__page"
              role="button"
              tabIndex={0}
              aria-label={`Show more radial colors, page ${((page + 1) % pageCount) + 1} of ${pageCount}`}
              onPointerEnter={() => onSectorGlowChange({ id: "color-page", path: nextPagePath })}
              onPointerLeave={() =>
                onSectorGlowChange((current) =>
                  current?.id === "color-page" ? undefined : current,
                )
              }
              onFocus={() => onSectorGlowChange({ id: "color-page", path: nextPagePath })}
              onBlur={() =>
                onSectorGlowChange((current) =>
                  current?.id === "color-page" ? undefined : current,
                )
              }
              onClick={showNextPage}
              onKeyDown={(event) => {
                if (event.key !== "Enter" && event.key !== " ") return;
                event.preventDefault();
                showNextPage();
              }}
            >
              <path className="canvas-radial-menu__sector-shape" d={nextPagePath} />
              <text
                className="canvas-radial-menu__page-label"
                x={nextPageLabelPoint.x}
                y={nextPageLabelPoint.y}
                aria-hidden="true"
              >
                »
              </text>
            </g>
          )}
        </g>
        <g className="canvas-radial-menu__center" aria-hidden="true">
          <circle r={RADIAL_CENTER_RADIUS} />
        </g>
        {radialSectorGlow !== undefined && (
          <path
            className="canvas-radial-menu__sector-glow"
            d={radialSectorGlow.path}
            aria-hidden="true"
          />
        )}
      </svg>
    </div>
  );
}

function radialPoint(radius: number, angle: number): Point {
  const radians = (angle * Math.PI) / 180;
  return { x: radius * Math.cos(radians), y: radius * Math.sin(radians) };
}

function radialSectorPath(
  innerRadius: number,
  outerRadius: number,
  centerAngle: number,
  sweepAngle: number,
  offset: Point = { x: 0, y: 0 },
): string {
  const startAngle = centerAngle - sweepAngle / 2;
  const endAngle = centerAngle + sweepAngle / 2;
  const outerStart = radialPoint(outerRadius, startAngle);
  const outerEnd = radialPoint(outerRadius, endAngle);
  const innerEnd = radialPoint(innerRadius, endAngle);
  const innerStart = radialPoint(innerRadius, startAngle);

  return [
    `M ${outerStart.x + offset.x} ${outerStart.y + offset.y}`,
    `A ${outerRadius} ${outerRadius} 0 0 1 ${outerEnd.x + offset.x} ${outerEnd.y + offset.y}`,
    `L ${innerEnd.x + offset.x} ${innerEnd.y + offset.y}`,
    `A ${innerRadius} ${innerRadius} 0 0 0 ${innerStart.x + offset.x} ${innerStart.y + offset.y}`,
    "Z",
  ].join(" ");
}
