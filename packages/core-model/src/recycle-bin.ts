import { isNotebookIconValue } from "./notebook-organization.js";

/** Project-relative recycle bin directory, kept out of snapshots and hierarchy validation. */
export const TRASH_DIRECTORY = "trash";
export const TRASH_MANIFEST_PATH = "trash/manifest.json";
export const TRASH_MANIFEST_VERSION = 1;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const MAX_USERNAME_LENGTH = 64;

/** A deleted page or whole section waiting in the recycle bin, with where it came from. */
export interface TrashItem {
  readonly kind: "page" | "section";
  /** The deleted page or section ID, which also names its directory under `trash/`. */
  readonly id: string;
  readonly title: string;
  readonly icon?: string;
  /** The origin section; for a section item this equals `id`. */
  readonly sectionId: string;
  readonly sectionTitle: string;
  /** Position in the origin section's pages, or in the notebook's sections. */
  readonly index: number;
  /** Pages the section held when it was deleted; sections only. */
  readonly pageCount?: number;
  readonly deletedAt: string;
  /** Profile that deleted the item, or null when the host had no profile. */
  readonly deletedBy: string | null;
}

export interface TrashManifest {
  readonly schemaVersion: typeof TRASH_MANIFEST_VERSION;
  /** Most recent deletion last. */
  readonly items: readonly TrashItem[];
}

export const EMPTY_TRASH_MANIFEST: TrashManifest = {
  schemaVersion: TRASH_MANIFEST_VERSION,
  items: [],
};

/** Returns the manifest when the value is a valid recycle bin manifest with unique item IDs. */
export function parseTrashManifest(value: unknown): TrashManifest | undefined {
  if (!isRecord(value) || value.schemaVersion !== TRASH_MANIFEST_VERSION) return undefined;
  if (!Array.isArray(value.items)) return undefined;
  const ids = new Set<string>();
  for (const item of value.items as unknown[]) {
    if (!isTrashItem(item) || ids.has(item.id)) return undefined;
    ids.add(item.id);
  }
  return value as unknown as TrashManifest;
}

function isTrashItem(value: unknown): value is TrashItem {
  if (!isRecord(value)) return false;
  const kind = value.kind;
  if (kind !== "page" && kind !== "section") return false;
  return (
    isId(value.id) &&
    isId(value.sectionId) &&
    (kind === "page" ? value.sectionId !== value.id : value.sectionId === value.id) &&
    isTitle(value.title) &&
    isTitle(value.sectionTitle) &&
    (value.icon === undefined || isNotebookIconValue(value.icon)) &&
    typeof value.index === "number" &&
    Number.isSafeInteger(value.index) &&
    value.index >= 0 &&
    (kind === "section"
      ? typeof value.pageCount === "number" &&
        Number.isSafeInteger(value.pageCount) &&
        value.pageCount >= 0
      : value.pageCount === undefined) &&
    typeof value.deletedAt === "string" &&
    !Number.isNaN(Date.parse(value.deletedAt)) &&
    (value.deletedBy === null ||
      (typeof value.deletedBy === "string" &&
        value.deletedBy.length > 0 &&
        value.deletedBy.length <= MAX_USERNAME_LENGTH))
  );
}

function isId(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

function isTitle(value: unknown): value is string {
  return typeof value === "string";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
