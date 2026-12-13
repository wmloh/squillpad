import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { vi } from "vitest";

import type { CanvasElement } from "@squillpad/core-model";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

export interface Mounted {
  readonly container: HTMLDivElement;
  /** Re-renders the mounted root inside `act`. */
  readonly render: (node: ReactNode) => Promise<void>;
}

const mounted: { readonly root: Root; readonly container: HTMLDivElement }[] = [];

/** Renders into a document-attached container that `unmountAll` removes after the test. */
export async function mount(node: ReactNode): Promise<Mounted> {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mounted.push({ root, container });
  const render = (next: ReactNode) =>
    act(async () => {
      root.render(next);
      await Promise.resolve();
    });
  await render(node);
  return { container, render };
}

/** Unmounts every root from `mount`; call it from `afterEach`. */
export function unmountAll(): Promise<void> {
  for (const { root, container } of mounted.splice(0).reverse()) {
    act(() => root.unmount());
    container.remove();
  }
  return Promise.resolve();
}

/** Lets pending effects, fetches and timers of the given delay finish inside `act`. */
export function settle(ms = 0): Promise<void> {
  return act(async () => {
    await new Promise((resolve) => window.setTimeout(resolve, ms));
  });
}

/** Clicks an element inside `act` and lets the resulting promise turn finish. */
export function click(element: HTMLElement | null | undefined): Promise<void> {
  return act(async () => {
    element?.click();
    await Promise.resolve();
  });
}

/** Renders static server markup into a detached element for DOM queries. */
export function staticDom(node: ReactNode): HTMLDivElement {
  const container = document.createElement("div");
  container.innerHTML = renderToStaticMarkup(node);
  return container;
}

/** Finds the first button whose text includes the given label. */
export function buttonWithText(root: ParentNode, text: string): HTMLButtonElement | undefined {
  return [...root.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
    button.textContent?.includes(text),
  );
}

/** Sets a controlled input's value the way user typing does and notifies React. */
export function typeInto(input: HTMLInputElement | null | undefined, value: string): Promise<void> {
  return act(async () => {
    if (input == null) throw new Error("Missing input");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
}

/** Returns the URL a mocked `fetch` call requested. */
export function requestUrl(input: RequestInfo | URL | undefined): string {
  if (input === undefined || typeof input === "string") return input ?? "";
  return input instanceof URL ? input.href : input.url;
}

/** Returns a mocked `fetch` call's string body; these tests only send JSON text. */
export function requestText(init: RequestInit | undefined): string {
  const body = init?.body;
  if (typeof body !== "string") throw new Error("Expected a string request body");
  return body;
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** Replaces `ResizeObserver` with an inert stub until `vi.unstubAllGlobals`. */
export function stubResizeObserver(): void {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
}

export function markdownElement(id: string, overrides: Partial<CanvasElement> = {}): CanvasElement {
  return {
    kind: "markdown",
    id,
    position: [0, 0],
    z: 0,
    width: 240,
    height: 120,
    source: `markdown/${id}.md`,
    ...overrides,
  } as CanvasElement;
}
