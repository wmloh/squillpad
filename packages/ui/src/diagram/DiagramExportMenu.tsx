import { useEffect, useRef, useState } from "react";
import type { DiagramDocument } from "@squillpad/core-model";
import {
  closeAnimatedMenu,
  closeAnimatedMenuOnEscape,
  dismissAnimatedMenuFromInteraction,
  finishAnimatedMenu,
  prepareAnimatedMenu,
  prepareAnimatedMenuFromSummary,
} from "../animated-menu";
import { Dropdown } from "../Dropdown";
import {
  downloadExport,
  embedExportTypography,
  exportDiagramToSvg,
  rasterizeSvgToPng,
} from "../visual-export";

type Background = "transparent" | "white";
type Scale = "1" | "2" | "3" | "4";

/** Diagram-only SVG and PNG downloads, cropped to the drawing with a chosen background. */
export function DiagramExportMenu({
  document,
  disabled,
}: {
  readonly document: DiagramDocument;
  readonly disabled: boolean;
}) {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const [background, setBackground] = useState<Background>("white");
  const [scale, setScale] = useState<Scale>("2");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const unavailable = disabled || document.items.length === 0;

  useEffect(() => {
    const dismiss = (event: Event) =>
      dismissAnimatedMenuFromInteraction(detailsRef.current, event.target);
    window.addEventListener("pointerdown", dismiss);
    window.addEventListener("focusin", dismiss);
    return () => {
      window.removeEventListener("pointerdown", dismiss);
      window.removeEventListener("focusin", dismiss);
    };
  }, []);

  useEffect(() => {
    if (unavailable && detailsRef.current) closeAnimatedMenu(detailsRef.current);
  }, [unavailable]);

  async function download(format: "svg" | "png") {
    setBusy(true);
    setError(undefined);
    try {
      const exported = await embedExportTypography(
        exportDiagramToSvg(document, { background: background === "white" ? "#ffffff" : null }),
      );
      if (format === "svg") {
        downloadExport("diagram.svg", exported.svg, "image/svg+xml;charset=utf-8");
      } else {
        const png = await rasterizeSvgToPng(exported, Number(scale));
        downloadExport("diagram.png", png.blob, "image/png");
      }
      if (detailsRef.current) closeAnimatedMenu(detailsRef.current);
    } catch (failure) {
      setError(
        `${format.toUpperCase()} export failed: ${failure instanceof Error ? failure.message : String(failure)}`,
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <details
      ref={detailsRef}
      className="canvas-export-menu diagram-export-menu"
      aria-disabled={unavailable}
      onToggle={(event) => {
        // Escape can close the menu before the native toggle event reports it open.
        if (event.currentTarget.dataset.menuPhase !== "closing")
          prepareAnimatedMenu(event.currentTarget);
      }}
      onAnimationEnd={(event) =>
        finishAnimatedMenu(event.currentTarget, event.animationName, event.target)
      }
      onKeyDown={(event) => {
        // Escape closes this menu, even before the Escape stack registers it, not the editor.
        closeAnimatedMenuOnEscape(detailsRef.current, event);
      }}
    >
      <summary
        aria-label="Export diagram"
        title="Download only this diagram as SVG or PNG"
        onClick={(event) => {
          if (unavailable) event.preventDefault();
          else prepareAnimatedMenuFromSummary(event.currentTarget, event);
        }}
      >
        Export
      </summary>
      <div
        className="canvas-export-menu__content diagram-export-menu__content"
        data-animated-menu
        role="group"
        aria-label="Diagram export"
        aria-busy={busy}
      >
        <Dropdown
          ariaLabel="Export background"
          title="Background behind the exported diagram"
          disabled={busy}
          value={background}
          options={[
            { value: "white", label: "White background" },
            { value: "transparent", label: "Transparent background" },
          ]}
          onChange={setBackground}
        />
        <button type="button" disabled={busy} onClick={() => void download("svg")}>
          Download SVG
        </button>
        <Dropdown
          ariaLabel="PNG scale"
          title="Pixels per diagram unit in the PNG"
          disabled={busy}
          value={scale}
          options={(["1", "2", "3", "4"] as const).map((value) => ({
            value,
            label: `PNG at ${value}×`,
          }))}
          onChange={setScale}
        />
        <button type="button" disabled={busy} onClick={() => void download("png")}>
          Download PNG
        </button>
        {error !== undefined && (
          <p className="diagram-export-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </details>
  );
}
