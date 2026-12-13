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
