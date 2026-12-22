import { ToolIcon } from "../ToolIcon";

/** Diagram-specific controls use the same stroke and viewport as the canvas tool icons. */
const paths = {
  library: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M9 4v16M5 8h2M5 12h2M5 16h2" />
    </>
  ),
  inspector: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M15 4v16M17 8h2M17 12h2M17 16h2" />
    </>
  ),
  connect: (
    <>
      <circle cx="5" cy="6" r="2" />
      <path d="M7 6h5v12h8m-4-4 4 4-4 4" />
    </>
  ),
  "connector-arrow": <path d="M4 18 20 6m-7 0h7v7" />,
  "connector-elbow": <path d="M4 18h8V6h8m-4-4 4 4-4 4" />,
  "connector-curved": <path d="M4 18C16 18 8 6 20 6m-4-4 4 4-4 4" />,
  "connector-line": <path d="M4 18 20 6" />,
  polygon: <path d="m4 17 4-12 10 2 3 12-10 1Z" />,
  polyline: <path d="m3 19 6-12 6 6 6-9" />,
  "snap-grid": (
    <>
      <path d="M5 3v18M12 3v18M19 3v18M3 5h18M3 12h18M3 19h18" strokeDasharray="1 3" />
      <rect x="5" y="5" width="7" height="7" rx="1" />
    </>
  ),
  "snap-align": (
    <>
      <path d="M5 3v18" strokeDasharray="2 2" />
      <rect x="7" y="5" width="12" height="5" rx="1" />
      <rect x="7" y="14" width="8" height="5" rx="1" />
    </>
  ),
  "snap-ports": (
    <>
      <circle cx="5" cy="12" r="2.5" />
      <circle cx="19" cy="12" r="2.5" />
      <path d="M8 12h8" strokeDasharray="2 2" />
    </>
  ),
  dark: <path d="M20 15a9 9 0 0 1-11-11 8.5 8.5 0 1 0 11 11Z" />,
  grid: <path d="M4 4h16v16H4zM4 9h16M4 15h16M9 4v16M15 4v16" />,
  "zoom-in": (
    <>
      <circle cx="10" cy="10" r="6" />
      <path d="m14.5 14.5 5.5 5.5M10 7v6M7 10h6" />
    </>
  ),
  "zoom-out": (
    <>
      <circle cx="10" cy="10" r="6" />
      <path d="m14.5 14.5 5.5 5.5M7 10h6" />
    </>
  ),
  fit: <path d="M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5M9 9h6v6H9z" />,
  colors: (
    <>
      <path d="M12 3a9 9 0 1 0 0 18c1.4 0 2-.9 2-1.8 0-1.3-1-1.6-1-2.7 0-.9.7-1.5 1.7-1.5H17a4 4 0 0 0 4-4c0-4.4-4-8-9-8Z" />
      <path d="M7.5 12h.01M9.5 7.8h.01M14.5 7.8h.01M17 11h.01" strokeWidth="2.4" />
    </>
  ),
  "save-module": (
    <>
      <path d="M20 11V7.5L12 3 4 7.5v9l8 4.5 1.5-.8M4 7.5l8 4.5 8-4.5M12 12v9" />
      <path d="M18.5 14.5v7M15 18h7" />
    </>
  ),
  refresh: <path d="M20 5v5h-5M4 19v-5h5M19.5 10A8 8 0 0 0 5.6 7M4.5 14a8 8 0 0 0 13.9 3" />,
  chevron: <path d="m9 5 7 7-7 7" />,
  add: <path d="M12 5v14M5 12h14" />,
  remove: <path d="m6 6 12 12M18 6 6 18" />,
  enter: <path d="M13 4h7v16h-7M4 12h11m-4-4 4 4-4 4" />,
  group: (
    <>
      <rect x="3" y="3" width="18" height="18" rx="2" strokeDasharray="3 2.5" />
      <path d="M7 7h6v6H7zM11 13v4h6v-6h-4" />
    </>
  ),
  ungroup: <path d="M4 4h8v8H4zM15 12h5v8h-8v-5" />,
  duplicate: (
    <>
      <rect x="8" y="8" width="12" height="12" rx="2" />
      <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
    </>
  ),
  "to-back": <path d="M12 4v11m-4-4 4 4 4-4M5 20h14" />,
  "to-front": <path d="M12 20V9m-4 4 4-4 4 4M5 4h14" />,
  "mirror-x": <path d="M12 3v18M9 7v10H3zM15 7v10h6z" />,
  "mirror-y": <path d="M3 12h18M7 9h10V3zM7 15h10v6z" />,
  Left: <path d="M4 3v18M8 6h12v4H8zM8 14h7v4H8z" />,
  "Center X": <path d="M12 3v3m0 4v4m0 4v3M5 6h14v4H5zM8 14h8v4H8z" />,
  Right: <path d="M20 3v18M4 6h12v4H4zM9 14h7v4H9z" />,
  Top: <path d="M3 4h18M6 8h4v12H6zM14 8h4v7h-4z" />,
  "Center Y": <path d="M3 12h3m4 0h4m4 0h3M6 5h4v14H6zM14 8h4v8h-4z" />,
  Bottom: <path d="M3 20h18M6 4h4v12H6zM14 9h4v7h-4z" />,
  "Space X": <path d="M4 4v16M20 4v16M10 7h4v10h-4z" />,
  "Space Y": <path d="M4 4h16M4 20h16M7 10h10v4H7z" />,
  "Equal width": <path d="M4 4v16M20 4v16M7 12h10m-7-3-3 3 3 3m4-6 3 3-3 3" />,
  "Equal height": <path d="M4 4h16M4 20h16M12 7v10m-3-7 3-3 3 3m-6 4 3 3 3-3" />,
};

export type DiagramToolIconName = keyof typeof paths;

export function connectorIcon(id: string): DiagramToolIconName {
  switch (id) {
    case "connector-arrow":
    case "connector-elbow":
    case "connector-curved":
    case "connector-line":
      return id;
    default:
      return "connect";
  }
}

export function DiagramToolIcon({ name }: { readonly name: DiagramToolIconName }) {
  return <ToolIcon>{paths[name]}</ToolIcon>;
}
