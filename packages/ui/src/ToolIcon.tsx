import type { ReactNode } from "react";

/** Placement for an icon drawn inside another SVG, where CSS cannot size the nested viewport. */
export interface ToolIconPlacement {
  readonly x?: number;
  readonly y?: number;
  readonly size?: number;
}

export function ToolIcon({
  children,
  x,
  y,
  size,
}: { readonly children: ReactNode } & ToolIconPlacement) {
  return (
    <svg
      className="tool-icon"
      {...(x === undefined ? {} : { x })}
      {...(y === undefined ? {} : { y })}
      {...(size === undefined ? {} : { width: size, height: size })}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}

/** A padlock, drawn open for unlocking. */
export function LockIcon({ open = false }: { readonly open?: boolean }) {
  return (
    <ToolIcon>
      <rect x="5" y="11" width="14" height="10" rx="2" />
      <path d={open ? "M8 11V7a4 4 0 0 1 7.7-1.5" : "M8 11V7a4 4 0 0 1 8 0v4"} />
    </ToolIcon>
  );
}
