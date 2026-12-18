import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LanSharing } from "./LanSharing";
import { jsonResponse, mount, settle, typeInto, unmountAll } from "./test-support/dom";

afterEach(async () => {
  await unmountAll();
  vi.restoreAllMocks();
});

async function renderSharing(host?: boolean): Promise<HTMLDivElement> {
  const { container } = await mount(host === true ? <LanSharing host /> : <LanSharing />);
  await settle();
  return container;
}

describe("LanSharing", () => {
  it("renders sharing links in a compact animated disclosure", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse({
        enabled: true,
        clientLimit: 5,
        connectedClients: 1,
        clientSlotsUsed: 1,
        connections: [
          { url: "http://192.168.1.4:4173/#access_token=test", qr: "data:image/png;base64,qr" },
        ],
      }),
    );
    const container = await renderSharing(true);

    expect(container.querySelector("summary")?.textContent).toBe("LAN sharing on");
    expect(container.querySelector("summary")?.classList.contains("save-status")).toBe(true);
    expect(container.querySelector(".lan-sharing--enabled")).not.toBeNull();
    expect(container.querySelector("[data-animated-menu]")).not.toBeNull();
    expect(container.textContent).toContain("Anyone with the link can edit.");
    expect(container.querySelector(".lan-sharing__badge")?.getAttribute("title")).toContain(
      "unencrypted HTTP",
    );
    const link = container.querySelector<HTMLAnchorElement>(".lan-sharing__url");
    expect(link?.textContent).toBe("192.168.1.4:4173");
    expect(link?.getAttribute("href")).toBe("http://192.168.1.4:4173/#access_token=test");
    expect(container.querySelector("img")).toBeNull();
    const qrToggle = container.querySelector<HTMLButtonElement>(".lan-sharing__qr-toggle");
    expect(qrToggle?.getAttribute("aria-expanded")).toBe("false");
    await act(async () => qrToggle?.click());
    expect(qrToggle?.getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,qr");
    expect(container.querySelector("img")?.classList.contains("lan-sharing__qr")).toBe(true);
    expect(container.querySelectorAll(".toggle-switch input[type='checkbox']")).toHaveLength(2);
    expect(container.querySelector(".lan-sharing__capacity")?.textContent).toContain("1 of 5");
    expect(container.querySelector(".lan-sharing__meter")).not.toBeNull();
  });

  it("copies the full sharing link and confirms it", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse({
        enabled: true,
        connections: [{ url: "http://192.168.1.4:4173/#access_token=test", qr: "data:," }],
      }),
    );
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const container = await renderSharing(true);

    const copy = container.querySelector<HTMLButtonElement>(".lan-sharing__copy");
    expect(copy?.getAttribute("aria-label")).toBe("Copy link");
    await act(async () => copy?.click());
    expect(writeText).toHaveBeenCalledWith("http://192.168.1.4:4173/#access_token=test");
    expect(copy?.getAttribute("aria-label")).toBe("Link copied");
  });

  it("lets only the host apply a bounded in-memory client limit", async () => {
    const requests: RequestInit[] = [];
    let limit = 5;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      requests.push(init ?? {});
      if (init?.method === "POST") limit = 12;
      return jsonResponse({
        enabled: true,
        clientLimit: limit,
        clientSlotsUsed: 1,
        connections: [],
      });
    });
    const container = await renderSharing(true);

    const input = container.querySelector<HTMLInputElement>("#lan-sharing-client-limit");
    expect(input?.value).toBe("5");
    await typeInto(input, "12");
    expect(input?.value).toBe("12");

    const apply = container.querySelector<HTMLButtonElement>(".lan-sharing__limit-form button");
    expect(apply?.disabled).toBe(false);
    await act(async () => apply?.click());
    const mutations = requests.filter(({ method }) => method === "POST");
    expect(mutations).toHaveLength(1);
    expect(mutations[0]?.body).toBe(JSON.stringify({ clientLimit: 12 }));
    expect(input?.value).toBe("12");
  });

  it("does not render or fetch sharing data for non-hosts", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const container = await renderSharing();

    expect(container.querySelector(".lan-sharing")).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("keeps a gray status capsule when sharing is disabled", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse({ enabled: false, connections: [] }),
    );
    const container = await renderSharing(true);

    expect(container.querySelector(".lan-sharing--disabled")).not.toBeNull();
    expect(container.querySelector("summary")?.getAttribute("aria-label")).toBe("LAN sharing off");
    expect(container.querySelector("[data-animated-menu]")).not.toBeNull();
    expect(container.textContent).toContain("Other devices are read-only.");
    expect(container.querySelector(".lan-sharing__connection")).toBeNull();
  });

  it("keeps a gray status capsule when sharing status fails", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
    const container = await renderSharing(true);

    expect(container.querySelector(".lan-sharing--error")).not.toBeNull();
    expect(container.querySelector("summary")?.getAttribute("aria-label")).toBe(
      "LAN sharing: unavailable",
    );
  });
});
