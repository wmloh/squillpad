import { useEffect, useRef, useState } from "react";
import {
  closeAnimatedMenu,
  dismissAnimatedMenuFromInteraction,
  finishAnimatedMenu,
  prepareAnimatedMenu,
  prepareAnimatedMenuFromSummary,
  refreshAnimatedMenuOrigin,
} from "../animated-menu";
import { ToolIcon } from "../ToolIcon";
import { DiagramEditor } from "./DiagramEditor";
import type { DiagramEditorServices, DiagramEditTarget } from "./diagram-editor-services";

export function DiagramMenu({
  services,
  readOnly,
  fullscreen,
  position,
}: {
  readonly services: DiagramEditorServices;
  readonly readOnly: boolean;
  readonly fullscreen: boolean;
  readonly position: (details: HTMLDetailsElement) => void;
}) {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const summaryRef = useRef<HTMLElement>(null);
  const [session, setSession] = useState<{
    serial: number;
    target: DiagramEditTarget | undefined;
  }>();
  const [open, setOpen] = useState(false);
  const draftDisabled =
    (readOnly && !services.allowOfflineDrafts) || services.placementActive === true;

  useEffect(() => {
    const dismiss = (event: Event) =>
      dismissAnimatedMenuFromInteraction(detailsRef.current, event.target);
    const layout = () => {
      const details = detailsRef.current;
      if (details?.open) {
        position(details);
        refreshAnimatedMenuOrigin(details);
      }
    };
    window.addEventListener("pointerdown", dismiss);
    window.addEventListener("focusin", dismiss);
    window.addEventListener("resize", layout);
    return () => {
      window.removeEventListener("pointerdown", dismiss);
      window.removeEventListener("focusin", dismiss);
      window.removeEventListener("resize", layout);
    };
  }, [position]);

  useEffect(() => {
    if (detailsRef.current) closeAnimatedMenu(detailsRef.current);
  }, [fullscreen, readOnly]);

  function start(target?: DiagramEditTarget) {
    if (draftDisabled) return;
    if (detailsRef.current) closeAnimatedMenu(detailsRef.current);
    setSession((current) => ({ serial: (current?.serial ?? 0) + 1, target }));
    setOpen(true);
  }

  return (
    <>
      <details
        ref={detailsRef}
        className="canvas-tool-menu canvas-diagram-menu"
        onToggle={(event) => {
          if (event.currentTarget.open) position(event.currentTarget);
          prepareAnimatedMenu(event.currentTarget);
        }}
        onAnimationEnd={(event) =>
          finishAnimatedMenu(event.currentTarget, event.animationName, event.target)
        }
      >
        <summary
          ref={summaryRef}
          aria-label="Diagrams"
          aria-disabled={draftDisabled}
          title="Diagrams"
          onClick={(event) => {
            if (draftDisabled) {
              event.preventDefault();
              return;
            }
            if (detailsRef.current) position(detailsRef.current);
            prepareAnimatedMenuFromSummary(event.currentTarget, event);
          }}
        >
          <ToolIcon>
            <rect x="2" y="3" width="8" height="6" rx="1" />
            <rect x="14" y="15" width="8" height="6" rx="1" />
            <path d="M6 9v9h8" />
          </ToolIcon>
          <span className="canvas-toolbar-label">Diagrams</span>
        </summary>
        <div
          className="canvas-tool-menu__content"
          data-animated-menu
          role="group"
          aria-label="Diagram commands"
        >
          <button type="button" disabled={draftDisabled} onClick={() => start()}>
            New diagram…
          </button>
          <button
            type="button"
            disabled={draftDisabled || services.selectedDiagram === undefined}
            onClick={() => start(services.selectedDiagram)}
          >
            Edit diagram…
          </button>
          {services.detach && (
            <button
              type="button"
              disabled={readOnly}
              onClick={() => {
                if (detailsRef.current) closeAnimatedMenu(detailsRef.current);
                services.detach?.();
              }}
            >
              Detach into shapes
            </button>
          )}
        </div>
      </details>
      {session && (
        <DiagramEditor
          key={session.serial}
          open={open}
          services={services}
          target={session.target}
          readOnly={readOnly}
          trigger={() => summaryRef.current}
          onClose={() => setOpen(false)}
          onClosed={() => setSession(undefined)}
        />
      )}
    </>
  );
}
