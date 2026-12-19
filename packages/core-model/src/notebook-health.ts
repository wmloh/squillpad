// Notebook health report shapes shared by the host API and the browser. Type-only, so the browser
// build can use them without importing host code. Reports never carry filesystem paths.

/** Element groups in a page's storage breakdown. Shapes include tables. */
export type NotebookHealthElementKind =
  | "strokes"
  | "shapes"
  | "markdown"
  | "boards"
  | "images"
  | "tags";

export const NOTEBOOK_HEALTH_ELEMENT_KINDS: readonly NotebookHealthElementKind[] = [
  "strokes",
  "shapes",
  "markdown",
  "boards",
  "images",
  "tags",
];

/** Element count and stored canonical bytes for one element group. */
export interface NotebookHealthElementUsage {
  readonly count: number;
  readonly bytes: number;
}

export type NotebookHealthElementBreakdown = Readonly<
  Record<NotebookHealthElementKind, NotebookHealthElementUsage>
>;

/** Where a page lives: in the notebook, archived (or in an archived section), or in the recycle bin. */
export type NotebookHealthPageLocation = "live" | "archived" | "trash";

export interface NotebookHealthPage {
  readonly sectionId: string;
  readonly pageId: string;
  readonly title: string;
  readonly sectionTitle: string;
  readonly location: NotebookHealthPageLocation;
  /** Element bytes plus the page manifest and layer list. */
  readonly bytes: number;
  readonly elements: NotebookHealthElementBreakdown;
  /** Distinct images on this page that another page also stores. */
  readonly sharedImageCount: number;
  /** The page's files could not be read, so its breakdown is empty. */
  readonly unreadable?: true;
}

/** Notebook-wide totals for live and archived pages; shared images are counted once. */
export interface NotebookHealthTotals {
  readonly sections: number;
  readonly pages: number;
  readonly archivedPages: number;
  readonly bytes: number;
  readonly elements: NotebookHealthElementBreakdown;
  /** Distinct images stored by more than one page. */
  readonly sharedImages: number;
  /** Bytes the shared images would take if every copy were counted. */
  readonly sharedImageDuplicateBytes: number;
}

export interface NotebookHealthStorage {
  readonly canonicalBytes: number;
  readonly canonicalFileCount: number;
  readonly runtimeCacheBytes: number;
  readonly runtimeCacheFileCount: number;
  readonly trashBytes: number;
  readonly trashFileCount: number;
}

interface PageIssueBase {
  readonly sectionId: string;
  readonly pageId: string;
  readonly pageTitle: string;
  readonly location: NotebookHealthPageLocation;
}

export type NotebookHealthIssue =
  | (PageIssueBase & {
      readonly kind: "missing-image";
      readonly elementId: string;
    })
  | (PageIssueBase & {
      readonly kind: "orphan-images";
      readonly count: number;
      readonly bytes: number;
    })
  | (PageIssueBase & {
      readonly kind: "broken-link";
      /** The Markdown block or board holding the link. */
      readonly elementId: string;
      /** The card, when the link is a board card's page link. */
      readonly cardId?: string;
      /** The `[[target]]` text, or absent for a card's page link. */
      readonly target?: string;
      /** missing: no page matches; trashed: only a recycle bin page matches; ambiguous: several do. */
      readonly reason: "missing" | "trashed" | "ambiguous";
    })
  | (PageIssueBase & { readonly kind: "failed-save" })
  | (PageIssueBase & { readonly kind: "unreadable-page" })
  | {
      readonly kind: "recovery-journal";
      /** Plain-language name of the interrupted operation, such as "page save". */
      readonly operation: string;
      readonly createdAt?: string;
    };

export type NotebookHealthIssueKind = NotebookHealthIssue["kind"];

export interface NotebookHealthReport {
  readonly measuredAt: string;
  readonly totals: NotebookHealthTotals;
  readonly storage: NotebookHealthStorage;
  /** Live and archived pages in notebook order, then recycle bin pages. */
  readonly pages: readonly NotebookHealthPage[];
  readonly issues: readonly NotebookHealthIssue[];
}

/** What the top-bar Health chip shows, served from the host's cached page summaries. */
export interface NotebookHealthSummary {
  readonly measuredAt: string;
  readonly issueCount: number;
}

export interface NotebookHealthCleanupResult {
  readonly removedBytes: number;
  readonly removedFileCount: number;
}
