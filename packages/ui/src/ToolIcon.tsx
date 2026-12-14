import type { ReactNode } from "react";

export function ToolIcon({ children }: { readonly children: ReactNode }) {
  return (
    <svg
      className="tool-icon"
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
