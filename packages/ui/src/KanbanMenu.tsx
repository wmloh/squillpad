import { useState, useRef, type ReactNode } from "react";

import {
  closeAnimatedMenu,
  closeAnimatedMenuOnEscape,
  finishAnimatedMenu,
  prepareAnimatedMenu,
  prepareAnimatedMenuFromSummary,
} from "./animated-menu";

/**
 * A board disclosure menu that closes after a button choice. The owning board dismisses open
 * `details.kanban-menu` elements on outside interaction.
 */
export function KanbanMenu({
  label,
  trigger,
  className,
  children,
}: {
  readonly label: string;
  /** Summary content; a three-dot icon by default. */
  readonly trigger?: ReactNode;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  const ref = useRef<HTMLDetailsElement>(null);
  // Contents render from the first opening on, so large boards keep closed menus empty.
  const [rendered, setRendered] = useState(false);
  return (
    <details
      ref={ref}
      className={`kanban-menu${className === undefined ? "" : ` ${className}`}`}
      data-canvas-editor="active"
      onToggle={(event) => {
        if (event.currentTarget.open) setRendered(true);
        prepareAnimatedMenu(event.currentTarget);
      }}
      onAnimationEnd={(event) =>
        finishAnimatedMenu(event.currentTarget, event.animationName, event.target)
      }
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => closeAnimatedMenuOnEscape(ref.current, event)}
      onClick={(event) => {
        if (event.target instanceof Element && event.target.closest("button") !== null) {
          closeAnimatedMenu(event.currentTarget);
        }
      }}
    >
      <summary
        className="kanban-button kanban-menu__trigger"
        aria-label={trigger === undefined ? label : undefined}
        title={label}
        onClick={(event) => {
          setRendered(true);
          prepareAnimatedMenuFromSummary(event.currentTarget, event);
        }}
      >
        {trigger ?? (
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="5" cy="12" r="1.6" />
            <circle cx="12" cy="12" r="1.6" />
            <circle cx="19" cy="12" r="1.6" />
          </svg>
        )}
      </summary>
      <div className="kanban-menu__content" data-animated-menu role="group" aria-label={label}>
        {rendered && children}
      </div>
    </details>
  );
}
