import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { useNotebookHierarchy } from "./useNotebookHierarchy";

const noop = () => undefined;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("sends icon and archive commands, and none while the client is read-only", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const bodies: unknown[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation((_input, init) => {
    bodies.push(JSON.parse(init?.body as string));
    return Promise.resolve(Response.json({ notebook: { projectId: "p" }, sections: [] }));
  });
  const readOnly = { current: false };
  let hierarchy!: ReturnType<typeof useNotebookHierarchy>;
  function Harness() {
    hierarchy = useNotebookHierarchy({
      canvasRef: { current: null },
      markdownEditingRef: { current: false },
      clientReadOnlyRef: readOnly,
      busy: false,
      setBusy: noop,
      setError: noop,
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Harness />));

  await act(async () => {
    hierarchy.setIcon("s", "p1", "🧪");
    hierarchy.setArchived("s", undefined, true);
    await Promise.resolve();
  });
  await vi.waitFor(() => expect(bodies).toHaveLength(2));
  expect(bodies).toEqual([
    { action: "set-icon", sectionId: "s", pageId: "p1", icon: "🧪" },
    { action: "set-archived", sectionId: "s", archived: true },
  ]);

  readOnly.current = true;
  await act(async () => {
    hierarchy.setIcon("s", undefined, undefined);
    hierarchy.setArchived("s", "p1", false);
    await Promise.resolve();
  });
  expect(bodies).toHaveLength(2);
  await act(async () => root.unmount());
});
