import { describe, expect, it } from "vitest";

import { HierarchyRequestOrder } from "./hierarchy-request-order";

describe("HierarchyRequestOrder", () => {
  it("drops a refresh issued before a command when it is delivered last", () => {
    const order = new HierarchyRequestOrder();
    const refresh = order.beginRefresh();
    const command = order.beginMutation();
    expect(order.acceptMutation(command)).toBe(true);
    order.endMutation();
    expect(order.acceptRefresh(refresh)).toBe(false);
    expect(order.acceptRefresh(order.beginRefresh())).toBe(true);
  });

  it("drops refreshes issued during a command even if delivered after it", () => {
    const order = new HierarchyRequestOrder();
    const command = order.beginMutation();
    const refresh = order.beginRefresh();
    expect(order.acceptRefresh(refresh)).toBe(false);
    expect(order.acceptMutation(command)).toBe(true);
    order.endMutation();
    expect(order.acceptRefresh(refresh)).toBe(false);
    expect(order.acceptRefresh(order.beginRefresh())).toBe(true);
  });

  it("keeps the newest of overlapping refreshes regardless of delivery order", () => {
    const order = new HierarchyRequestOrder();
    const older = order.beginRefresh();
    const newer = order.beginRefresh();
    expect(order.acceptRefresh(newer)).toBe(true);
    expect(order.acceptRefresh(older)).toBe(false);
  });
});
