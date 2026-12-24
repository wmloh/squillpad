import { randomUUID } from "node:crypto";
import {
  materializeNativeDiagram,
  type CanonicalPoint,
  type DiagramDocument,
  type NativeDiagramMember,
} from "@squillpad/core-model";
import { createPageDocument, PageSyncClient } from "@squillpad/synchronization";
import { expect, HOST, type Locator, type Page } from "./support";

export function diagramEditor(page: Page) {
  return page.getByRole("dialog", { name: "Diagram editor" });
}

export async function openEditor(page: Page) {
  await page.getByLabel("Diagrams", { exact: true }).click();
  await page.getByRole("button", { name: "New diagram…" }).click();
  const dialog = diagramEditor(page);
  await expect(dialog).toHaveAttribute("data-dialog-phase", "open");
  await expect(dialog.getByRole("searchbox", { name: "Search modules" })).toBeVisible();
  return dialog;
}

/**
 * Clicks the centre of a filled diagram member. Any member selects the whole group, even where
 * another member of it lies on top.
 */
export async function selectMember(page: Page, memberId: string) {
  await page.locator(`[data-canvas-element-id="${memberId}"]`).click({ force: true });
}

/** Selects a committed notebook diagram by one of its members and opens it for editing. */
export async function editDiagram(page: Page, memberId: string) {
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await selectMember(page, memberId);
  await page.getByLabel("Diagrams", { exact: true }).click();
  await page.getByRole("button", { name: "Edit diagram…" }).click();
  const dialog = diagramEditor(page);
  await expect(dialog).toHaveAttribute("data-dialog-phase", "open");
  return dialog;
}

/** Places a library module with the keyboard at the surface's default position. */
export async function addModule(page: Page, name: string) {
  const dialog = diagramEditor(page);
  await dialog.getByRole("searchbox").fill(name);
  await dialog.getByRole("button", { name, exact: true }).click();
  await expect(dialog.getByRole("region", { name: "Diagram drawing surface" })).toBeFocused();
  await page.keyboard.press("Enter");
  await dialog.getByRole("button", { name: "Select", exact: true }).click();
  await expect(dialog.getByRole("status").first()).toContainText("Saved locally", {
    ignoreCase: true,
  });
}

export async function closeDirty(page: Page, action: "Keep draft" | "Discard draft") {
  await diagramEditor(page).getByRole("button", { name: "Cancel", exact: true }).click();
  await page
    .getByRole("alertdialog", { name: "Close diagram?" })
    .getByRole("button", { name: action })
    .click();
  await expect(diagramEditor(page)).toHaveCount(0);
  await expect(page.getByLabel("Diagrams", { exact: true })).toBeFocused();
}

/** A live page client for the page the browser shows, used to seed and observe as a peer. */
export async function pagePeer(page: Page) {
  const route = new URL(page.url()).hash.split("/");
  const { synchronizationGeneration } = (await (
    await page.request.get(`${HOST}/api/sync/status`)
  ).json()) as { synchronizationGeneration: string };
  const peer = new PageSyncClient({
    document: createPageDocument(),
    pageId: route[6]!,
    projectId: route[2]!,
    synchronizationGeneration,
    serverUrl: `${HOST.replace("http", "ws")}/sync`,
    disableIndexedDb: true,
  });
  await expect.poll(() => peer.status).toBe("synchronized");
  return {
    client: peer,
    /** Inserts a committed native diagram group through the guarded host command path. */
    async insert(document: DiagramDocument, origin: CanonicalPoint, z = 0) {
      const groupId = randomUUID();
      const records: NativeDiagramMember[] = [
        ...materializeNativeDiagram(document, origin, {
          groupId,
          revision: randomUUID(),
          z,
          createId: randomUUID,
        }),
      ];
      // The host issues the committed revision; new groups are requested without one.
      const inserted = await peer.requestDiagram({
        action: "mutate",
        changes: [{ groupId, revision: null, records }],
      });
      if (inserted.kind !== "mutated")
        throw new Error(`Diagram insertion failed: ${inserted.kind}`);
      return { groupId, records, revision: inserted.revisions[groupId]! };
    },
    destroy() {
      peer.destroy();
      peer.document.destroy();
    },
  };
}

/**
 * A named editor button. Placed modules are also listed under Recently used, so that copy of a
 * library tile is left out.
 */
export function editorButton(editor: Locator, name: string) {
  return editor
    .getByRole("button", { name, exact: true })
    .and(editor.page().locator("button:not(#diagram-category-recent button)"));
}
