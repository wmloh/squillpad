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
    expect(container.textContent).toContain(
      "Anyone on this network with a link below can read and edit this notebook.",
    );
    expect(container.textContent).toContain("http://192.168.1.4:4173/#access_token=test");
    expect(container.querySelector("img")).toBeNull();
    const qrToggle = container.querySelector<HTMLButtonElement>(".lan-sharing__qr-toggle");
    expect(qrToggle?.getAttribute("aria-expanded")).toBe("false");
    await act(async () => qrToggle?.click());
    expect(qrToggle?.getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,qr");
    expect(container.querySelector("img")?.classList.contains("lan-sharing__qr")).toBe(true);
    expect(container.querySelectorAll(".toggle-switch input[type='checkbox']")).toHaveLength(2);
    expect(container.querySelector(".lan-sharing__capacity")?.textContent).toContain("1 of 5");
  });

  it("lets only the host apply a bounded in-memory client limit", async () => {
    const requests: RequestInit[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      requests.push(init ?? {});
      return jsonResponse({
        enabled: true,
        clientLimit: init?.method === "POST" ? 12 : 5,
        clientSlotsUsed: 1,
        connections: [],
      });
    });
    const container = await renderSharing(true);

    const input = container.querySelector<HTMLInputElement>("#lan-sharing-client-limit");
    expect(input?.value).toBe("5");
    await typeInto(input, "12");
    expect(input?.value).toBe("12");

    const apply = container.querySelector<HTMLButtonElement>(".lan-sharing__limit-control button");
    expect(apply?.disabled).toBe(false);
    await act(async () => apply?.click());
    expect(requests).toHaveLength(2);
    expect(requests[1]?.body).toBe(JSON.stringify({ clientLimit: 12 }));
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
