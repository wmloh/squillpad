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
  chevron: <path d="m9 5 7 7-7 7" />,
};

export function connectorIcon(id: string): keyof typeof paths {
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

export function DiagramToolIcon({ name }: { readonly name: keyof typeof paths }) {
  return <ToolIcon>{paths[name]}</ToolIcon>;
}
