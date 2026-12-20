import { useId, useMemo } from "react";
import type { CanvasStamp } from "@squillpad/core-model";
import { exportPageToSvg } from "./visual-export";

export interface CanvasStampServices {
  readonly permanent: readonly CanvasStamp[];
  readonly temporary: readonly CanvasStamp[];
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
  readonly grouped: boolean;
  readonly setGrouped: (grouped: boolean) => void;
  readonly pending: boolean;
  readonly capture: (stamp: CanvasStamp) => void;
  readonly promote: (stamp: CanvasStamp) => void;
  readonly remove: (id: string, temporary: boolean) => void;
}

export function StampIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M8 13c0-3 1.5-4 1.5-6a2.5 2.5 0 0 1 5 0c0 2 1.5 3 1.5 6M5 13h14l1 5H4zM5 21h14" />
    </svg>
  );
}

function StampPreview({
  stamp,
  theme,
}: {
  readonly stamp: CanvasStamp;
  readonly theme: "light" | "dark";
}) {
  const source = useMemo(() => {
    const { svg } = exportPageToSvg({
      elements: stamp.elements,
      background: null,
      theme,
      padding: 4,
    });
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }, [stamp, theme]);
  return <img src={source} alt="" draggable={false} />;
}

export function CanvasStampsPanel({
  services,
  activeId,
  onSelect,
  onClose,
  theme,
  canPlace,
}: {
  readonly services: CanvasStampServices;
  readonly activeId: string | undefined;
  readonly onSelect: (id: string) => void;
  readonly onClose: () => void;
  readonly theme: "light" | "dark";
  readonly canPlace: boolean;
}) {
  const helpId = useId();
  const stamps = [
    ...services.permanent.map((stamp) => ({ stamp, temporary: false })),
    ...services.temporary.map((stamp) => ({ stamp, temporary: true })),
  ];
  return (
    <aside
      className="canvas-stamps-panel"
      aria-label="Stamps"
      data-canvas-editor="active"
      data-escape-local
    >
      <header>
        <div className="canvas-stamps-heading">
          <strong>Stamps</strong>
          <span className="canvas-stamps-info-control">
            <button
              type="button"
              className="canvas-stamps-info"
              aria-label="Stamp placement help"
              aria-describedby={helpId}
              onKeyDown={(event) => {
                if (event.key !== "Escape") return;
                event.preventDefault();
                event.currentTarget.blur();
              }}
            >
              <svg
                viewBox="0 0 24 24"
                width="16"
                height="16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="8.5" />
                <path d="M12 11v5M12 8h.01" />
              </svg>
            </button>
            <span id={helpId} className="canvas-stamps-info-tooltip" role="tooltip">
              Tap the canvas to place. Drag the selected copy to move it. Escape stops stamping.
            </span>
          </span>
        </div>
        <button type="button" title="Close stamps" aria-label="Close stamps" onClick={onClose}>
          ×
        </button>
      </header>
      <label className="toggle-switch">
        <input
          className="toggle-switch__input"
          type="checkbox"
          checked={services.grouped}
          onChange={(event) => services.setGrouped(event.target.checked)}
        />
        <span className="toggle-switch__track" aria-hidden="true">
          <span className="toggle-switch__thumb" />
        </span>
        <span className="toggle-switch__label">Paste as grouped</span>
      </label>
      {stamps.length === 0 ? (
        <p>Select drawings and right-click to create a temporary stamp.</p>
      ) : (
        <div className="canvas-stamps-grid">
          {stamps.map(({ stamp, temporary }, index) => (
            <div key={stamp.id} className="canvas-stamp-tile">
              <button
                type="button"
                className="canvas-stamp-preview"
                aria-label={`Select stamp ${index + 1}`}
                aria-pressed={activeId === stamp.id}
                disabled={!canPlace}
                onClick={() => onSelect(stamp.id)}
              >
                <StampPreview stamp={stamp} theme={theme} />
              </button>
              {temporary && (
                <span
                  className="canvas-stamp-clock"
                  title="Temporary stamp for this browser session"
                  aria-label="Temporary stamp for this browser session"
                >
                  <svg
                    viewBox="0 0 16 16"
                    width="14"
                    height="14"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    aria-hidden="true"
                  >
                    <circle cx="8" cy="8" r="6" />
                    <path d="M8 4v4l3 2" />
                  </svg>
                </span>
              )}
              <div className="canvas-stamp-actions">
                {temporary && (
                  <button
                    type="button"
                    title="Make permanent"
                    aria-label={`Make stamp ${index + 1} permanent`}
                    disabled={services.pending}
                    onClick={() => services.promote(stamp)}
                  >
                    <svg
                      viewBox="0 0 16 16"
                      width="16"
                      height="16"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      aria-hidden="true"
                    >
                      <path d="M8 12V3m-4 4 4-4 4 4M3 10v4h10v-4" />
                    </svg>
                  </button>
                )}
                <button
                  type="button"
                  className="canvas-stamp-delete"
                  title="Delete stamp"
                  aria-label={`Delete stamp ${index + 1}`}
                  disabled={services.pending}
                  onClick={() => services.remove(stamp.id, temporary)}
                >
                  <svg
                    viewBox="0 0 16 16"
                    width="16"
                    height="16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    aria-hidden="true"
                  >
                    <path d="M3 4h10M6 4V2h4v2M4 4l1 10h6l1-10M7 6v6m2-6v6" />
                  </svg>
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </aside>
  );
}
