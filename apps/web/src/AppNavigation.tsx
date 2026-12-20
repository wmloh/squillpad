import {
  Fragment,
  createContext,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import {
  BUILT_IN_NOTEBOOK_ICONS,
  isEmojiIcon,
  readArchived,
  readNotebookIcon,
  readPageKey,
  readSectionColor,
  type NotebookHierarchy,
  type NotebookIcon,
  type NotebookSection,
  type PageManifest,
} from "@squillpad/core-model";
import { useEscapeLayer } from "@squillpad/ui";

import { EditableTitle, MoonIcon, PanelsIcon, SunIcon } from "./AppChrome";
import { AppSettings, type AppSettingsProps } from "./AppSettings";
import { BoundedPageGlyph } from "./BoundedPageDialog";
import { RecycleBin, type RecycleBinProps } from "./RecycleBin";
import { ScrollFrame } from "./ScrollFrame";
import type { Selection } from "./app-types";
import {
  fullOrderMove,
  isSectionArchived,
  isSectionListed,
  listedPages,
  listedSections,
  type HierarchyFilter,
} from "./hierarchy-visibility";
import { BUILT_IN_ICON_DEFINITIONS, NotebookIconGlyph, notebookIconLabel } from "./notebook-icons";
import { navigateToPage } from "./page-routing";
import { PageShortcuts } from "./PageShortcuts";
import type { PageShortcuts as PageShortcutsState } from "./usePageShortcuts";
import { useMotionSettle } from "./useMotionSettle";

export { navigateToPage } from "./page-routing";
export { moveItem } from "./useNotebookHierarchy";

const PAGE_MOVE_MENU_CLOSE_DELAY_MS = 120;
const DRAG_START_DISTANCE = 6;
/** Depth of the band at a list's top and bottom where a reorder drag scrolls the list. */
const DRAG_AUTO_SCROLL_ZONE = 40;
/** How far past a list's edge the pointer can go and still scroll it. */
const DRAG_AUTO_SCROLL_OVERSHOOT = 24;
const DRAG_AUTO_SCROLL_MAX_SPEED = 14;
const NAVIGATION_SIDEBAR_DEFAULT_WIDTH = 264;
const NAVIGATION_SIDEBAR_MIN_WIDTH = 208;
const NAVIGATION_SIDEBAR_MAX_WIDTH = 440;
const NAVIGATION_WORKSPACE_MIN_WIDTH = 320;
// Each list keeps its heading row and at least one item visible.
const NAVIGATION_LIST_MIN_HEIGHT = 96;
const NAVIGATION_SECTIONS_DEFAULT_SHARE = 1 / 3;
// Matches the .navigation-split-handle block size in navigation.css.
const NAVIGATION_SPLIT_HANDLE_HEIGHT = 12;
const NAVIGATION_RESIZE_KEY_STEP = 16;
const SECTION_COLOR_PICKER_FALLBACK = "#7656b3";
const SUGGESTED_EMOJI_ICONS = [
  "📚",
  "📝",
  "💡",
  "✅",
  "📌",
  "🎯",
  "🧪",
  "🎨",
  "💼",
  "🏠",
  "⭐",
  "🔒",
];

type PageMoveMenuPhase = "closed" | "opening" | "open" | "closing";

interface PageMoveMenuPosition {
  readonly side: "left" | "right";
  readonly left: number;
  readonly top: number;
  readonly originX: number;
  readonly originY: number;
}

type ReorderKind = "section" | "page";
type NavigationResizeKind = "width" | "split";

interface NavigationResize {
  readonly kind: NavigationResizeKind;
  readonly pointerId: number;
  readonly startX: number;
  readonly startWidth: number;
}

interface NavigationMeasurements {
  readonly layoutWidth: number | undefined;
  readonly listsHeight: number | undefined;
}

interface Bounds {
  readonly min: number;
  readonly max: number;
}

interface ReorderDrag {
  readonly kind: ReorderKind;
  readonly id: string;
  readonly sourceIndex: number;
  readonly dropIndex: number;
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  readonly active: boolean;
  readonly sourceSectionId: string | undefined;
  readonly targetSectionId: string | undefined;
}

type HierarchyClipboard =
  | { readonly kind: "section"; readonly sectionId: string }
  | { readonly kind: "page"; readonly sectionId: string; readonly pageId: string };

type ContextMenuState =
  | {
      readonly key: string;
      readonly kind: "section";
      readonly sectionId: string;
      /** Position among the listed rows; `realIndex` is the position in the full order. */
      readonly index: number;
      readonly realIndex: number;
      readonly title: string;
      readonly anchorX: number;
      readonly anchorY: number;
      readonly left: number;
      readonly top: number;
      readonly originX: number;
      readonly originY: number;
      readonly phase: "opening" | "open" | "closing";
    }
  | {
      readonly key: string;
      readonly kind: "page";
      readonly iconOnly?: boolean;
      readonly sectionId: string;
      readonly pageId: string;
      readonly index: number;
      readonly realIndex: number;
      readonly title: string;
      readonly anchorX: number;
      readonly anchorY: number;
      readonly left: number;
      readonly top: number;
      readonly originX: number;
      readonly originY: number;
      readonly phase: "opening" | "open" | "closing";
    };

type ContextMenuInput =
  | Omit<
      Extract<ContextMenuState, { readonly kind: "section" }>,
      "left" | "top" | "originX" | "originY" | "phase"
    >
  | Omit<
      Extract<ContextMenuState, { readonly kind: "page" }>,
      "left" | "top" | "originX" | "originY" | "phase"
    >;

export const PageHeadingIconMenuContext = createContext<{
  readonly expanded: boolean;
  readonly onClick: (event: ReactMouseEvent<HTMLButtonElement>) => void;
} | null>(null);

export interface AppNavigationProps {
  readonly hierarchy: NotebookHierarchy;
  readonly selectedSection: NotebookSection | undefined;
  readonly selectedPage: PageManifest | undefined;
  readonly navigationOpen: boolean;
  /** Footer control that hides or shows the section and page lists; focus returns here. */
  readonly navigationToggleRef: RefObject<HTMLButtonElement | null>;
  readonly onToggleNavigation: () => void;
  readonly mutationDisabled: boolean;
  readonly navigationDisabled: boolean;
  readonly theme: "light" | "dark";
  readonly settings: AppSettingsProps;
  readonly recycleBin: RecycleBinProps;
  readonly pageShortcuts: PageShortcutsState;
  /** True while the notebook dashboard is shown instead of a page. */
  readonly homeActive: boolean;
  readonly onOpenHome: () => void;
  readonly todoActive: boolean;
  readonly todoAvailable: boolean;
  readonly onOpenTodo: () => void;
  readonly onCreateSection: (targetIndex?: number) => void;
  readonly onCreatePage: (targetIndex?: number) => void;
  readonly onCreateBoundedPage: () => void;
  /** Opens the template picker to create a page in the selected section. */
  readonly onCreatePageFromTemplate: () => void;
  readonly onRenameSection: (title: string) => void;
  readonly onSectionColorChange: (sectionId: string, color: string | undefined) => void;
  /** Assigns or clears an icon on a section, or on a page when `pageId` is given. */
  readonly onSetIcon: (
    sectionId: string,
    pageId: string | undefined,
    icon: string | undefined,
  ) => void;
  /** Opens the dialog that sets, changes or clears a page's page ID. */
  readonly onEditPageKey: (sectionId: string, pageId: string) => void;
  /** Archives or unarchives a section, or a page when `pageId` is given. */
  readonly onSetArchived: (
    sectionId: string,
    pageId: string | undefined,
    archived: boolean,
  ) => void;
  readonly onDeleteSection: (sectionId: string) => void;
  readonly onReorderSection: (fromIndex: number, toIndex: number) => void;
  readonly onNavigateToPage: (pageId: string) => void;
  readonly onReorderPage: (fromIndex: number, toIndex: number) => void;
  readonly onMovePage: (sourceSectionId: string, pageId: string, targetSectionId: string) => void;
  readonly onPasteSection: (sourceSectionId: string, targetIndex: number) => void;
  readonly onDuplicateSection: (sectionId: string, targetIndex: number) => void;
  readonly onPastePage: (
    sourceSectionId: string,
    sourcePageId: string,
    targetSectionId: string,
    targetIndex: number,
  ) => void;
  readonly onDuplicatePage: (sectionId: string, pageId: string, targetIndex: number) => void;
  readonly onDeletePage: (sectionId: string, pageId: string) => void;
  readonly onSelectionChange: (selection: Selection) => void;
  /** Present the sidebar as a dismissible overlay above the workspace instead of a column. */
  readonly navigationOverlay: boolean;
  readonly onCloseNavigation: (options: { readonly restoreFocus: boolean }) => void;
  readonly nextTheme: "light" | "dark";
  readonly onToggleTheme: () => void;
  readonly children?: ReactNode;
}

export function AppNavigation({
  hierarchy,
  selectedSection,
  selectedPage,
  navigationOpen,
  navigationToggleRef,
  onToggleNavigation,
  mutationDisabled,
  navigationDisabled,
  theme,
  settings,
  recycleBin,
  pageShortcuts,
  onCreateSection,
  onCreatePage,
  onCreatePageFromTemplate,
  onCreateBoundedPage,
  homeActive,
  onOpenHome,
  todoActive,
  todoAvailable,
  onOpenTodo,
  onRenameSection,
  onSectionColorChange,
  onSetIcon,
  onEditPageKey,
  onSetArchived,
  onDeleteSection,
  onReorderSection,
  onNavigateToPage,
  onReorderPage,
  onMovePage,
  onPasteSection,
  onDuplicateSection,
  onPastePage,
  onDuplicatePage,
  onDeletePage,
  onSelectionChange,
  navigationOverlay,
  onCloseNavigation,
  nextTheme,
  onToggleTheme,
  children,
}: AppNavigationProps) {
  const layoutRef = useRef<HTMLDivElement>(null);
  const sidebarRef = useRef<HTMLDivElement>(null);
  const listsRef = useRef<HTMLDivElement>(null);
  const sectionListRef = useRef<HTMLOListElement>(null);
  const pageListRef = useRef<HTMLOListElement>(null);
  const reorderRef = useRef<ReorderDrag | undefined>(undefined);
  const autoScrollRef = useRef<{ frame: number | undefined; x: number; y: number } | undefined>(
    undefined,
  );
  const suppressedClickRef = useRef<
    { readonly key: string; readonly expiresAt: number } | undefined
  >(undefined);
  const resizeRef = useRef<NavigationResize | undefined>(undefined);
  const contextMenuElementRef = useRef<HTMLDivElement>(null);
  const contextMenuStateRef = useRef<ContextMenuState | undefined>(undefined);
  const contextMenuTriggerRef = useRef<HTMLElement | undefined>(undefined);
  const pendingReorderFocusRef = useRef<
    { readonly kind: ReorderKind; readonly id: string } | undefined
  >(undefined);
  const [dragging, setDragging] = useState<ReorderDrag>();
  const [sidebarWidth, setSidebarWidth] = useState(NAVIGATION_SIDEBAR_DEFAULT_WIDTH);
  const [sectionsShare, setSectionsShare] = useState(NAVIGATION_SECTIONS_DEFAULT_SHARE);
  const [measurements, setMeasurements] = useState<NavigationMeasurements>({
    layoutWidth: undefined,
    listsHeight: undefined,
  });
  const [resizing, setResizing] = useState<NavigationResizeKind>();
  const [clipboard, setClipboard] = useState<HierarchyClipboard>();
  const [contextMenu, setContextMenu] = useState<ContextMenuState>();
  const [filter, setFilter] = useState<HierarchyFilter>("active");
  const visibleSections = listedSections(hierarchy, filter);
  const selectedSectionListed =
    selectedSection !== undefined && isSectionListed(selectedSection, filter);
  const visiblePages =
    selectedSection === undefined || !selectedSectionListed
      ? []
      : listedPages(selectedSection, filter);
  const selectedSectionIcon =
    selectedSection === undefined ? undefined : readNotebookIcon(selectedSection.manifest.metadata);
  // New rows would not be archived, so the Archived filter offers no creation.
  const creationDisabled = mutationDisabled || filter === "archived";
  contextMenuStateRef.current = contextMenu;
  const contextMenuKey = contextMenu?.key;
  const contextMenuPhase = contextMenu?.phase;
  const contextMenuOpen = contextMenu !== undefined;
  const headingIconMenu = contextMenu?.kind === "page" && contextMenu.iconOnly === true;

  const captureContextMenuReversal = useMotionSettle(
    contextMenuElementRef,
    contextMenuPhase,
    (settled) => {
      if (settled === "opening") {
        setContextMenu((current) =>
          current?.phase === "opening" ? { ...current, phase: "open" } : current,
        );
        return;
      }
      setContextMenu(undefined);
      const trigger = contextMenuTriggerRef.current;
      const restoreFocus =
        !headingIconMenu ||
        contextMenuElementRef.current?.contains(document.activeElement) === true ||
        document.activeElement === document.body;
      if (restoreFocus && trigger?.isConnected === true) trigger.focus({ preventScroll: true });
      contextMenuTriggerRef.current = undefined;
    },
    { identity: contextMenuKey },
  );

  const closeContextMenu = useCallback(() => {
    const current = contextMenuStateRef.current;
    if (current === undefined || current.phase === "closing") return;
    captureContextMenuReversal();
    setContextMenu({ ...current, phase: "closing" });
  }, [captureContextMenuReversal]);

  const openContextMenu = useCallback(
    (next: ContextMenuInput, event: ReactMouseEvent<HTMLElement>) => {
      const key = next.key;
      // Reopening the same item while it closes turns the motion around instead of restarting.
      const current = contextMenuStateRef.current;
      if (current?.key === key && current.phase === "closing") captureContextMenuReversal();
      contextMenuTriggerRef.current =
        (event.target instanceof Element
          ? event.target.closest<HTMLElement>(
              "[data-context-menu-trigger], button, [href], [tabindex]",
            )
          : null) ??
        event.currentTarget.querySelector<HTMLElement>("[data-context-menu-trigger], button") ??
        undefined;
      setContextMenu({
        ...next,
        left: next.anchorX,
        top: next.anchorY,
        originX: 0,
        originY: 0,
        phase: "opening",
      });
    },
    [captureContextMenuReversal],
  );

  const repositionContextMenu = useCallback(() => {
    const current = contextMenuStateRef.current;
    const menu = contextMenuElementRef.current;
    if (current === undefined || menu === null) return;
    // Layout size, not the bounding box: the opening animation scales the menu down.
    const width = menu.offsetWidth;
    const height = menu.offsetHeight;
    const margin = 8;
    const trigger = contextMenuTriggerRef.current;
    if (current.kind === "page" && current.iconOnly && !trigger?.isConnected) return;
    const triggerRect =
      current.kind === "page" && current.iconOnly ? trigger?.getBoundingClientRect() : undefined;
    const anchorX =
      triggerRect === undefined ? current.anchorX : triggerRect.left + triggerRect.width / 2;
    const anchorY =
      triggerRect === undefined ? current.anchorY : triggerRect.top + triggerRect.height / 2;
    const left = Math.min(
      Math.max(margin, triggerRect?.left ?? anchorX),
      Math.max(margin, window.innerWidth - width - margin),
    );
    const top = Math.min(
      Math.max(margin, triggerRect === undefined ? anchorY : triggerRect.bottom + 4),
      Math.max(margin, window.innerHeight - height - margin),
    );
    const originX = anchorX - left;
    const originY = anchorY - top;
    if (
      current.left === left &&
      current.top === top &&
      current.originX === originX &&
      current.originY === originY
    ) {
      return;
    }
    setContextMenu((value) =>
      value?.key === current.key ? { ...value, left, top, originX, originY } : value,
    );
  }, []);

  useLayoutEffect(() => {
    if (contextMenuKey === undefined) return;
    repositionContextMenu();
    // The icon picker changes the menu's size, so keep it inside the viewport.
    const menu = contextMenuElementRef.current;
    if (menu === null || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => repositionContextMenu());
    observer.observe(menu);
    // The heading changes width as the navigation sidebar slides open or closed.
    const heading = headingIconMenu ? contextMenuTriggerRef.current?.parentElement : undefined;
    if (heading !== undefined && heading !== null) observer.observe(heading);
    return () => observer.disconnect();
  }, [contextMenuKey, headingIconMenu, repositionContextMenu]);

  useEffect(() => {
    if (!contextMenuOpen) return;
    const handleResize = () => repositionContextMenu();
    window.addEventListener("resize", handleResize);
    window.visualViewport?.addEventListener("resize", handleResize);
    return () => {
      window.removeEventListener("resize", handleResize);
      window.visualViewport?.removeEventListener("resize", handleResize);
    };
  }, [contextMenuOpen, repositionContextMenu]);

  useEffect(() => {
    if (!contextMenuOpen) return;
    const handlePointerDown = (event: globalThis.PointerEvent) => {
      if (event.target instanceof Node && contextMenuElementRef.current?.contains(event.target)) {
        return;
      }
      if (
        headingIconMenu &&
        event.target instanceof Node &&
        contextMenuTriggerRef.current?.contains(event.target)
      )
        return;
      closeContextMenu();
    };
    const handleFocusIn = (event: FocusEvent) => {
      if (event.target instanceof Node && contextMenuElementRef.current?.contains(event.target)) {
        return;
      }
      if (headingIconMenu && event.target === contextMenuTriggerRef.current) return;
      closeContextMenu();
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("focusin", handleFocusIn);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("focusin", handleFocusIn);
    };
  }, [contextMenuOpen, closeContextMenu, headingIconMenu]);
  useEscapeLayer(contextMenuOpen, {
    element: () => contextMenuElementRef.current,
    onEscape: closeContextMenu,
  });

  useEffect(() => {
    if (contextMenuKey === undefined || contextMenuPhase === "closing") return;
    const frame = window.requestAnimationFrame(() => {
      const menu = contextMenuElementRef.current;
      // Keep focus that already moved into the menu, such as onto a submenu, while it settles.
      if (menu === null || menu.contains(document.activeElement)) return;
      menu
        .querySelector<HTMLButtonElement>("button:not(:disabled)")
        ?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [contextMenuKey, contextMenuPhase]);

  useEffect(() => {
    if (navigationOpen) return;
    closeContextMenu();
    // The hidden panel shows only its toggle, so footer menus close at once rather than animate.
    for (const details of [settings.detailsRef.current, recycleBin.detailsRef.current]) {
      if (details === null || !details.open) continue;
      details.open = false;
      delete details.dataset.menuPhase;
    }
  }, [closeContextMenu, navigationOpen, recycleBin.detailsRef, settings.detailsRef]);

  useEffect(() => {
    if (contextMenu === undefined) return;
    const targetStillExists =
      contextMenu.kind === "section"
        ? hierarchy.sections.some((section) => section.manifest.id === contextMenu.sectionId)
        : selectedSection?.manifest.id === contextMenu.sectionId &&
          selectedSection.pages.some((page) => page.id === contextMenu.pageId);
    if (
      !targetStillExists ||
      (contextMenu.kind === "page" &&
        contextMenu.iconOnly &&
        (selectedPage?.id !== contextMenu.pageId ||
          readNotebookIcon(selectedPage.metadata) === undefined ||
          mutationDisabled ||
          homeActive ||
          todoActive))
    )
      closeContextMenu();
  }, [
    closeContextMenu,
    contextMenu,
    hierarchy.sections,
    selectedSection,
    selectedPage,
    mutationDisabled,
    homeActive,
    todoActive,
  ]);

  const openHeadingIconMenu = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (mutationDisabled || selectedSection === undefined || selectedPage === undefined) return;
    if (headingIconMenu && contextMenuPhase !== "closing") {
      closeContextMenu();
      return;
    }
    const anchor = event.currentTarget.getBoundingClientRect();
    openContextMenu(
      {
        key: `heading-icon:${selectedPage.id}`,
        kind: "page",
        iconOnly: true,
        sectionId: selectedSection.manifest.id,
        pageId: selectedPage.id,
        index: visiblePages.findIndex((page) => page.id === selectedPage.id),
        realIndex: selectedSection.manifest.pageIds.indexOf(selectedPage.id),
        title: selectedPage.title,
        anchorX: anchor.left + anchor.width / 2,
        anchorY: anchor.top + anchor.height / 2,
      },
      event,
    );
  };

  useEffect(
    () => () => {
      reorderRef.current = undefined;
      resizeRef.current = undefined;
    },
    [],
  );

  useLayoutEffect(() => {
    const layout = layoutRef.current;
    const lists = listsRef.current;
    if (layout === null || lists === null) return;
    const measure = () => {
      const layoutWidth = layout.getBoundingClientRect().width;
      const listsHeight = lists.getBoundingClientRect().height;
      setMeasurements((current) =>
        current.layoutWidth === layoutWidth && current.listsHeight === listsHeight
          ? current
          : { layoutWidth, listsHeight },
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(layout);
    observer.observe(lists);
    return () => observer.disconnect();
  }, []);

  const widthBounds = useCallback((): Bounds => {
    const layoutWidth =
      layoutRef.current?.getBoundingClientRect().width || measurements.layoutWidth;
    const available =
      layoutWidth === undefined || layoutWidth <= 0
        ? NAVIGATION_SIDEBAR_MAX_WIDTH
        : layoutWidth - NAVIGATION_WORKSPACE_MIN_WIDTH;
    return {
      min: NAVIGATION_SIDEBAR_MIN_WIDTH,
      max: Math.max(
        NAVIGATION_SIDEBAR_MIN_WIDTH,
        Math.min(NAVIGATION_SIDEBAR_MAX_WIDTH, Math.floor(available)),
      ),
    };
  }, [measurements.layoutWidth]);

  /** Heights available to the two lists, excluding the divider between them. */
  const splitAvailableHeight = useCallback(() => {
    const lists = listsRef.current;
    const handle = lists?.querySelector<HTMLElement>(".navigation-split-handle");
    const listsHeight = lists?.getBoundingClientRect().height || measurements.listsHeight;
    if (listsHeight === undefined || listsHeight <= 0) return undefined;
    return Math.max(0, listsHeight - (handle?.getBoundingClientRect().height ?? 0));
  }, [measurements.listsHeight]);

  const splitBounds = useCallback((available: number): Bounds => {
    const max = Math.max(NAVIGATION_LIST_MIN_HEIGHT, available - NAVIGATION_LIST_MIN_HEIGHT);
    return { min: Math.min(NAVIGATION_LIST_MIN_HEIGHT, max), max };
  }, []);

  const setSectionsHeight = useCallback(
    (height: number, available: number) => {
      if (available <= 0) return;
      const bounds = splitBounds(available);
      setSectionsShare(clamp(height, bounds.min, bounds.max) / available);
    },
    [splitBounds],
  );

  const beginResize = useCallback(
    (kind: NavigationResizeKind, event: ReactPointerEvent<HTMLButtonElement>) => {
      if (!navigationOpen || event.button !== 0 || event.isPrimary === false) return;
      resizeRef.current = {
        kind,
        pointerId: event.pointerId,
        startX: event.clientX,
        startWidth: sidebarRef.current?.getBoundingClientRect().width || sidebarWidth,
      };
      setResizing(kind);
      event.currentTarget.setPointerCapture(event.pointerId);
      event.preventDefault();
    },
    [navigationOpen, sidebarWidth],
  );

  const updateResize = useCallback(
    (kind: NavigationResizeKind, event: ReactPointerEvent<HTMLButtonElement>) => {
      const current = resizeRef.current;
      if (current === undefined || current.kind !== kind || current.pointerId !== event.pointerId) {
        return;
      }
      event.preventDefault();
      if (kind === "width") {
        const bounds = widthBounds();
        setSidebarWidth(
          clamp(current.startWidth + event.clientX - current.startX, bounds.min, bounds.max),
        );
        return;
      }
      const lists = listsRef.current;
      const available = splitAvailableHeight();
      if (lists === null || available === undefined) return;
      const handleHeight = event.currentTarget.getBoundingClientRect().height;
      setSectionsHeight(
        event.clientY - lists.getBoundingClientRect().top - handleHeight / 2,
        available,
      );
    },
    [setSectionsHeight, splitAvailableHeight, widthBounds],
  );

  const finishResize = useCallback(
    (kind: NavigationResizeKind, event: ReactPointerEvent<HTMLButtonElement>) => {
      const current = resizeRef.current;
      if (current === undefined || current.kind !== kind || current.pointerId !== event.pointerId) {
        return;
      }
      resizeRef.current = undefined;
      setResizing(undefined);
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    },
    [],
  );

  const cancelResize = useCallback((kind: NavigationResizeKind) => {
    if (resizeRef.current?.kind !== kind) return;
    resizeRef.current = undefined;
    setResizing(undefined);
  }, []);

  const handleResizeKeyDown = useCallback(
    (kind: NavigationResizeKind, event: ReactKeyboardEvent<HTMLButtonElement>) => {
      if (!navigationOpen) return;
      const step = event.shiftKey ? NAVIGATION_RESIZE_KEY_STEP * 3 : NAVIGATION_RESIZE_KEY_STEP;
      if (kind === "width") {
        const bounds = widthBounds();
        const current = clamp(sidebarWidth, bounds.min, bounds.max);
        const next =
          event.key === "ArrowRight" || event.key === "ArrowUp"
            ? current + step
            : event.key === "ArrowLeft" || event.key === "ArrowDown"
              ? current - step
              : event.key === "Home"
                ? bounds.min
                : event.key === "End"
                  ? bounds.max
                  : undefined;
        if (next === undefined) return;
        event.preventDefault();
        setSidebarWidth(clamp(next, bounds.min, bounds.max));
        return;
      }
      const available = splitAvailableHeight();
      if (available === undefined) return;
      const bounds = splitBounds(available);
      const current = sectionsShare * available;
      // The divider moves with the arrow: up gives pages more room, down gives sections more.
      const next =
        event.key === "ArrowDown" || event.key === "ArrowRight"
          ? current + step
          : event.key === "ArrowUp" || event.key === "ArrowLeft"
            ? current - step
            : event.key === "Home"
              ? bounds.min
              : event.key === "End"
                ? bounds.max
                : undefined;
      if (next === undefined) return;
      event.preventDefault();
      setSectionsHeight(next, available);
    },
    [
      navigationOpen,
      sectionsShare,
      setSectionsHeight,
      sidebarWidth,
      splitAvailableHeight,
      splitBounds,
      widthBounds,
    ],
  );

  /** Lists a reorder drag may scroll, in the order they are tried. */
  const reorderScrollLists = useCallback((kind: ReorderKind) => {
    const lists =
      kind === "section"
        ? [sectionListRef.current]
        : // A page can also be dropped on a section, so the section list scrolls too.
          [pageListRef.current, sectionListRef.current];
    return lists.filter((list): list is HTMLOListElement => list !== null);
  }, []);

  const stopReorderAutoScroll = useCallback(() => {
    const auto = autoScrollRef.current;
    if (auto?.frame !== undefined) window.cancelAnimationFrame(auto.frame);
    autoScrollRef.current = undefined;
  }, []);

  const stepReorderAutoScroll = useCallback(() => {
    const auto = autoScrollRef.current;
    const current = reorderRef.current;
    if (auto === undefined) return;
    auto.frame = undefined;
    if (current === undefined || !current.active) return;
    let scrolled = false;
    for (const list of reorderScrollLists(current.kind)) {
      const delta = autoScrollDelta(list, auto.x, auto.y);
      if (delta === 0) continue;
      const before = list.scrollTop;
      list.scrollTop += delta;
      scrolled = list.scrollTop !== before;
      break;
    }
    if (!scrolled) return;
    // Rows moved under a still pointer, so the drop slot is measured again.
    const list = current.kind === "section" ? sectionListRef.current : pageListRef.current;
    if (list !== null) {
      const next = reorderAtPointer(current, list, auto.x, auto.y);
      reorderRef.current = next;
      setDragging(next);
    }
    auto.frame = window.requestAnimationFrame(stepReorderAutoScroll);
  }, [reorderScrollLists]);

  /** Scrolls a list while an active reorder drag rests near its top or bottom edge. */
  const followReorderPointer = useCallback(
    (x: number, y: number) => {
      const auto = autoScrollRef.current ?? { frame: undefined, x, y };
      auto.x = x;
      auto.y = y;
      autoScrollRef.current = auto;
      if (auto.frame === undefined) {
        auto.frame = window.requestAnimationFrame(stepReorderAutoScroll);
      }
    },
    [stepReorderAutoScroll],
  );

  useEffect(() => stopReorderAutoScroll, [stopReorderAutoScroll]);

  const finishReorder = useCallback(
    (
      kind: ReorderKind,
      event: ReactPointerEvent<HTMLLIElement>,
      onReorder: (fromIndex: number, toIndex: number) => void,
    ) => {
      const current = reorderRef.current;
      if (current === undefined || current.kind !== kind || current.pointerId !== event.pointerId) {
        return;
      }
      if (current.active) {
        event.preventDefault();
        suppressedClickRef.current = {
          key: reorderKey(kind, current.id),
          expiresAt: Date.now() + 400,
        };
        if (
          kind === "page" &&
          current.sourceSectionId !== undefined &&
          current.targetSectionId !== undefined &&
          current.sourceSectionId !== current.targetSectionId
        ) {
          onMovePage(current.sourceSectionId, current.id, current.targetSectionId);
        } else if (current.sourceIndex !== current.dropIndex) {
          onReorder(current.sourceIndex, current.dropIndex);
        }
      }
      reorderRef.current = undefined;
      stopReorderAutoScroll();
      setDragging(undefined);
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    },
    [onMovePage, stopReorderAutoScroll],
  );

  const cancelReorder = useCallback(
    (kind: ReorderKind) => {
      if (reorderRef.current?.kind !== kind) return;
      reorderRef.current = undefined;
      stopReorderAutoScroll();
      setDragging(undefined);
    },
    [stopReorderAutoScroll],
  );

  const beginReorder = useCallback(
    (
      kind: ReorderKind,
      id: string,
      index: number,
      event: ReactPointerEvent<HTMLLIElement>,
      list: HTMLOListElement | null,
      sourceSectionId?: string,
    ) => {
      // Touch scrolls the lists; touch reordering goes through the item menu instead.
      if (
        mutationDisabled ||
        event.button !== 0 ||
        event.pointerType === "touch" ||
        list === null ||
        isContextMenuTriggerTarget(event.target)
      ) {
        return;
      }
      const current: ReorderDrag = {
        kind,
        id,
        sourceIndex: index,
        dropIndex: index,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        active: false,
        sourceSectionId: kind === "page" ? sourceSectionId : undefined,
        targetSectionId: undefined,
      };
      reorderRef.current = current;
    },
    [mutationDisabled],
  );

  const updateReorder = useCallback(
    (kind: ReorderKind, event: ReactPointerEvent<HTMLLIElement>, list: HTMLOListElement | null) => {
      const current = reorderRef.current;
      if (
        current === undefined ||
        current.kind !== kind ||
        current.pointerId !== event.pointerId ||
        list === null
      ) {
        return;
      }
      const moved =
        Math.hypot(event.clientX - current.startX, event.clientY - current.startY) >=
        DRAG_START_DISTANCE;
      if (!current.active && !moved) return;
      if (!current.active) event.currentTarget.setPointerCapture(event.pointerId);
      const next = reorderAtPointer(current, list, event.clientX, event.clientY);
      reorderRef.current = next;
      setDragging(next);
      event.preventDefault();
      followReorderPointer(event.clientX, event.clientY);
    },
    [followReorderPointer],
  );

  const contextMenuCanPaste =
    contextMenu === undefined
      ? false
      : contextMenu.kind === "section"
        ? clipboard?.kind === "section" &&
          hierarchy.sections.some((section) => section.manifest.id === clipboard.sectionId)
        : clipboard?.kind === "page" &&
          hierarchy.sections.some(
            (section) =>
              section.manifest.id === clipboard.sectionId &&
              section.pages.some((page) => page.id === clipboard.pageId),
          );

  const contextMenuSectionColor =
    contextMenu?.kind === "section"
      ? readSectionColor(
          hierarchy.sections.find((section) => section.manifest.id === contextMenu.sectionId)
            ?.manifest.metadata ?? {},
        )
      : undefined;

  const contextMenuSection =
    contextMenu === undefined
      ? undefined
      : hierarchy.sections.find((section) => section.manifest.id === contextMenu.sectionId);
  const contextMenuMetadata =
    contextMenu?.kind === "page"
      ? contextMenuSection?.pages.find((page) => page.id === contextMenu.pageId)?.metadata
      : contextMenuSection?.manifest.metadata;

  /** Reorders from a listed position to a listed slot, keeping hidden items in place. */
  const reorderListedSection = (fromIndex: number, toSlot: number) => {
    const moved = visibleSections[fromIndex];
    if (moved === undefined) return;
    const move = fullOrderMove(
      hierarchy.notebook.sectionIds,
      visibleSections.map((section) => section.manifest.id),
      moved.manifest.id,
      toSlot,
    );
    if (move !== undefined && move.from !== move.to) onReorderSection(move.from, move.to);
  };

  const reorderListedPage = (fromIndex: number, toSlot: number) => {
    const moved = visiblePages[fromIndex];
    if (selectedSection === undefined || moved === undefined) return;
    const move = fullOrderMove(
      selectedSection.manifest.pageIds,
      visiblePages.map((page) => page.id),
      moved.id,
      toSlot,
    );
    if (move !== undefined && move.from !== move.to) onReorderPage(move.from, move.to);
  };

  /** Switches between normal navigation and the Archived filter, selecting a listed item. */
  const toggleFilter = () => {
    const next: HierarchyFilter = filter === "active" ? "archived" : "active";
    setFilter(next);
    if (navigationDisabled) return;
    const section =
      selectedSection !== undefined && isSectionListed(selectedSection, next)
        ? selectedSection
        : listedSections(hierarchy, next)[0];
    if (section === undefined) return;
    const pages = listedPages(section, next);
    const pageListed =
      selectedPage !== undefined && pages.some((page) => page.id === selectedPage.id);
    if (section === selectedSection && (pageListed || pages.length === 0)) return;
    selectSection(hierarchy, section, onSelectionChange, next);
  };

  /** Archives or unarchives an item, first moving the selection off an item it hides. */
  const setItemArchived = (target: ContextMenuState, archived: boolean) => {
    if (archived && filter === "active") {
      if (target.kind === "section" && target.sectionId === selectedSection?.manifest.id) {
        const remaining = visibleSections.filter(
          (section) => section.manifest.id !== target.sectionId,
        );
        const next = remaining[Math.min(target.index, remaining.length - 1)];
        if (next === undefined) {
          onSelectionChange({});
          history.replaceState(null, "", "#/");
        } else {
          selectSection(hierarchy, next, onSelectionChange);
        }
      } else if (target.kind === "page" && target.pageId === selectedPage?.id) {
        const remaining = visiblePages.filter((page) => page.id !== target.pageId);
        const next = remaining[Math.min(target.index, remaining.length - 1)];
        if (next === undefined) {
          onSelectionChange({ sectionId: target.sectionId });
          history.replaceState(null, "", "#/");
        } else {
          navigateToPage(hierarchy.notebook.projectId, target.sectionId, next.id);
        }
      }
    }
    onSetArchived(target.sectionId, target.kind === "page" ? target.pageId : undefined, archived);
  };

  const runContextMenuAction = useCallback(
    (action: () => void) => {
      closeContextMenu();
      action();
    },
    [closeContextMenu],
  );

  const consumeSuppressedClick = useCallback((kind: ReorderKind, id: string) => {
    const suppressed = suppressedClickRef.current;
    if (suppressed === undefined) return false;
    suppressedClickRef.current = undefined;
    return suppressed.key === reorderKey(kind, id) && suppressed.expiresAt >= Date.now();
  }, []);

  const moveByKeyboard = useCallback(
    (
      kind: ReorderKind,
      id: string,
      index: number,
      count: number,
      event: ReactKeyboardEvent<HTMLButtonElement>,
      onReorder: (fromIndex: number, toIndex: number) => void,
    ) => {
      if (!event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
      event.preventDefault();
      const target = index + (event.key === "ArrowUp" ? -1 : 1);
      if (mutationDisabled || target < 0 || target >= count) return;
      pendingReorderFocusRef.current = { kind, id };
      onReorder(index, target);
    },
    [mutationDisabled],
  );

  // Reordering disables the rows while the command runs, so return focus to the moved row.
  useEffect(() => {
    const pending = pendingReorderFocusRef.current;
    if (pending === undefined || navigationDisabled) return;
    const list = pending.kind === "section" ? sectionListRef.current : pageListRef.current;
    const button = [...(list?.querySelectorAll<HTMLLIElement>("li[data-reorder-id]") ?? [])]
      .find((item) => item.dataset.reorderId === pending.id)
      ?.querySelector<HTMLButtonElement>(".section-select, .page-select");
    if (button === undefined || button === null || button.disabled) return;
    pendingReorderFocusRef.current = undefined;
    if (document.activeElement !== button) button.focus({ preventScroll: true });
    revealItem(button.closest("li"));
  }, [hierarchy, navigationDisabled]);

  // Keep the selected rows visible after navigation, resizing or reopening.
  useEffect(() => {
    if (!navigationOpen) return;
    revealItem(sectionListRef.current?.querySelector("li.is-active"));
    revealItem(pageListRef.current?.querySelector("li.is-active"));
  }, [
    navigationOpen,
    selectedPage?.id,
    selectedSection?.manifest.id,
    sectionsShare,
    measurements.listsHeight,
  ]);

  // Move focus into the overlay when it opens so keyboard users land on the lists.
  const overlayOpen = navigationOverlay && navigationOpen;
  useEffect(() => {
    if (!overlayOpen) return;
    const frame = window.requestAnimationFrame(() => {
      const sidebar = sidebarRef.current;
      // The footer toggle stays focused after opening, so only focus already in the lists counts.
      const lists = sidebar?.querySelector(".navigation-lists");
      if (sidebar === null || lists?.contains(document.activeElement)) return;
      const target =
        sidebar.querySelector<HTMLButtonElement>(".page-list li.is-active .page-select") ??
        sidebar.querySelector<HTMLButtonElement>(".section-list li.is-active .section-select") ??
        sidebar.querySelector<HTMLButtonElement>("button:not(:disabled)");
      target?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [overlayOpen]);

  // Menus and dialogs opened over the overlay are newer layers and close first.
  useEscapeLayer(overlayOpen, {
    element: () => sidebarRef.current,
    onEscape: () => onCloseNavigation({ restoreFocus: true }),
  });

  const navigateFromList = useCallback(
    (pageId: string) => {
      onNavigateToPage(pageId);
      if (navigationOverlay) onCloseNavigation({ restoreFocus: true });
    },
    [navigationOverlay, onCloseNavigation, onNavigateToPage],
  );

  const openPageShortcut = (sectionId: string, pageId: string) => {
    navigateToPage(hierarchy.notebook.projectId, sectionId, pageId);
    if (navigationOverlay) onCloseNavigation({ restoreFocus: true });
  };

  const createPageFromList = useCallback(
    (targetIndex?: number) => {
      // The new page's title is focused in the workspace, so uncover it.
      if (navigationOverlay) onCloseNavigation({ restoreFocus: false });
      onCreatePage(targetIndex);
    },
    [navigationOverlay, onCloseNavigation, onCreatePage],
  );

  let sectionDropSlot = 0;
  let pageDropSlot = 0;
  const currentWidthBounds = widthBounds();
  const effectiveSidebarWidth = clamp(sidebarWidth, currentWidthBounds.min, currentWidthBounds.max);
  const splitAvailable =
    measurements.listsHeight === undefined
      ? undefined
      : Math.max(0, measurements.listsHeight - NAVIGATION_SPLIT_HANDLE_HEIGHT);
  const currentSplitBounds =
    splitAvailable === undefined || splitAvailable <= 0 ? undefined : splitBounds(splitAvailable);
  const splitPercent = (value: number) =>
    splitAvailable === undefined || splitAvailable <= 0
      ? Math.round(value * 100)
      : Math.round((value / splitAvailable) * 100);
  const navigationLayoutStyle = {
    "--navigation-sidebar-width": `${effectiveSidebarWidth}px`,
  } as CSSProperties;
  const listsStyle: CSSProperties = {
    gridTemplateRows: `minmax(${NAVIGATION_LIST_MIN_HEIGHT}px, ${sectionsShare}fr) auto minmax(${NAVIGATION_LIST_MIN_HEIGHT}px, ${1 - sectionsShare}fr)`,
  };
  const sectionsPercent = Math.round(sectionsShare * 100);

  return (
    <>
      <div
        ref={layoutRef}
        id="notebook-layout"
        className={[
          "notebook-layout",
          navigationOpen ? "" : "navigation-collapsed",
          navigationOverlay ? "is-navigation-overlay" : "",
          resizing === undefined ? "" : "is-navigation-resizing",
          resizing === "width" ? "is-width-resizing" : "",
          resizing === "split" ? "is-split-resizing" : "",
        ]
          .filter(Boolean)
          .join(" ")}
        style={navigationLayoutStyle}
      >
        <div
          ref={sidebarRef}
          id="notebook-navigation"
          className="navigation-sidebar"
          onContextMenu={(event) => event.preventDefault()}
        >
          <div className="navigation-home" aria-hidden={!navigationOpen} inert={!navigationOpen}>
            <button
              className={["navigation-home__button", homeActive ? "is-active" : ""]
                .filter(Boolean)
                .join(" ")}
              type="button"
              aria-current={homeActive ? "page" : undefined}
              disabled={navigationDisabled}
              title="Notebook home: tasks, recent changes and shortcuts"
              onClick={() => {
                onOpenHome();
                if (navigationOverlay) onCloseNavigation({ restoreFocus: true });
              }}
            >
              <NotebookIconGlyph
                icon={{ kind: "built-in", name: "home" }}
                className="navigation-home__icon"
              />
              Home
            </button>
            <button
              className={`navigation-todo__button${todoActive ? " is-active" : ""}`}
              type="button"
              aria-current={todoActive ? "page" : undefined}
              disabled={navigationDisabled || !todoAvailable}
              onClick={() => {
                onOpenTodo();
                if (navigationOverlay) onCloseNavigation({ restoreFocus: true });
              }}
            >
              <svg
                className="navigation-home__icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                aria-hidden="true"
              >
                <rect x="3" y="3" width="18" height="18" rx="3" />
                <path d="m7 12 3 3 7-7" />
              </svg>
              To-Do
            </button>
          </div>
          <PageShortcuts
            favorites={pageShortcuts.favorites}
            recent={pageShortcuts.recent}
            selectedPageId={selectedPage?.id}
            disabled={navigationDisabled}
            concealed={!navigationOpen}
            onOpenPage={openPageShortcut}
          />
          <div
            ref={listsRef}
            className="navigation-lists"
            style={listsStyle}
            aria-hidden={!navigationOpen}
            inert={!navigationOpen}
          >
            <nav id="notebook-navigation-sections" className="section-rail" aria-label="Sections">
              <div className="navigation-panel-top">
                <h2 className="rail-heading">{filter === "archived" ? "Archived" : "Sections"}</h2>
                <button
                  className="new-navigation-button archive-filter-toggle"
                  type="button"
                  aria-pressed={filter === "archived"}
                  aria-label="Show archived"
                  title={
                    filter === "archived"
                      ? "Return to sections and pages"
                      : "Show archived sections and pages"
                  }
                  onClick={toggleFilter}
                >
                  <NavigationIcon name="archive" />
                </button>
                <button
                  className="new-navigation-button"
                  type="button"
                  title="New section"
                  disabled={creationDisabled}
                  onClick={() => onCreateSection()}
                >
                  <PlusIcon />
                  <span className="visually-hidden">New section</span>
                </button>
              </div>
              <ScrollFrame className="section-list-frame" scrollbar>
                <ol ref={sectionListRef} className="section-list">
                  {visibleSections.map((section, index) => {
                    const realIndex = hierarchy.sections.indexOf(section);
                    const isDragged =
                      dragging?.kind === "section" && dragging.id === section.manifest.id;
                    const sectionColor = readSectionColor(section.manifest.metadata);
                    const sectionIcon = readNotebookIcon(section.manifest.metadata);
                    const sectionIconStyle =
                      sectionColor === undefined ? undefined : { color: sectionColor };
                    const showIndicator =
                      dragging?.kind === "section" &&
                      !isDragged &&
                      dragging.dropIndex === sectionDropSlot;
                    if (!isDragged) sectionDropSlot += 1;
                    return (
                      <Fragment key={section.manifest.id}>
                        {showIndicator && <ReorderDropIndicator />}
                        <li
                          className={[
                            section.manifest.id === selectedSection?.manifest.id ? "is-active" : "",
                            section.manifest.id === selectedSection?.manifest.id &&
                            selectedPage !== undefined
                              ? "is-open-page-section"
                              : "",
                            isDragged ? "is-dragging" : "",
                            dragging?.kind === "page" &&
                            dragging.targetSectionId === section.manifest.id &&
                            dragging.sourceSectionId !== section.manifest.id
                              ? "is-page-drop-target"
                              : "",
                          ]
                            .filter(Boolean)
                            .join(" ")}
                          data-reorder-id={section.manifest.id}
                          data-section-drop-target={section.manifest.id}
                          onPointerDown={(event) =>
                            beginReorder(
                              "section",
                              section.manifest.id,
                              index,
                              event,
                              sectionListRef.current,
                            )
                          }
                          onPointerMove={(event) =>
                            updateReorder("section", event, sectionListRef.current)
                          }
                          onPointerUp={(event) =>
                            finishReorder("section", event, reorderListedSection)
                          }
                          onPointerCancel={() => cancelReorder("section")}
                          onLostPointerCapture={() => cancelReorder("section")}
                          onContextMenu={(event) => {
                            event.preventDefault();
                            if (!navigationDisabled)
                              selectSection(hierarchy, section, onSelectionChange, filter);
                            openContextMenu(
                              {
                                key: `section:${section.manifest.id}`,
                                kind: "section",
                                sectionId: section.manifest.id,
                                index,
                                realIndex,
                                title: section.manifest.title,
                                anchorX: event.clientX,
                                anchorY: event.clientY,
                              },
                              event,
                            );
                          }}
                        >
                          <button
                            className="section-select"
                            disabled={navigationDisabled}
                            aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                            onKeyDown={(event) =>
                              moveByKeyboard(
                                "section",
                                section.manifest.id,
                                index,
                                visibleSections.length,
                                event,
                                reorderListedSection,
                              )
                            }
                            onClick={(event) => {
                              if (consumeSuppressedClick("section", section.manifest.id)) {
                                event.preventDefault();
                                return;
                              }
                              selectSection(hierarchy, section, onSelectionChange, filter);
                            }}
                          >
                            {sectionIcon === undefined ? (
                              <BookmarkIcon
                                className="section-bookmark"
                                {...(sectionIconStyle === undefined
                                  ? {}
                                  : { style: sectionIconStyle })}
                              />
                            ) : (
                              <NotebookIconGlyph
                                icon={sectionIcon}
                                className="section-bookmark"
                                {...(sectionIconStyle === undefined
                                  ? {}
                                  : { style: sectionIconStyle })}
                              />
                            )}
                            <span className="navigation-item-title">{section.manifest.title}</span>
                          </button>
                          <button
                            className="hierarchy-context-trigger"
                            type="button"
                            aria-label={`More actions for section ${section.manifest.title}`}
                            aria-haspopup="menu"
                            title={`More actions for section ${section.manifest.title}`}
                            data-context-menu-trigger="true"
                            onPointerDown={(event) => event.stopPropagation()}
                            onClick={(event) => {
                              event.stopPropagation();
                              if (!navigationDisabled)
                                selectSection(hierarchy, section, onSelectionChange, filter);
                              const anchor = contextMenuAnchorForEvent(event);
                              openContextMenu(
                                {
                                  key: `section:${section.manifest.id}`,
                                  kind: "section",
                                  sectionId: section.manifest.id,
                                  index,
                                  realIndex,
                                  title: section.manifest.title,
                                  anchorX: anchor.x,
                                  anchorY: anchor.y,
                                },
                                event,
                              );
                            }}
                          >
                            <NavigationIcon name="more" />
                          </button>
                        </li>
                      </Fragment>
                    );
                  })}
                  {dragging?.kind === "section" && dragging.dropIndex === sectionDropSlot && (
                    <ReorderDropIndicator />
                  )}
                </ol>
              </ScrollFrame>
              {visibleSections.length === 0 && (
                <p className="empty-message">
                  {filter === "archived" ? "Nothing is archived." : "Every section is archived."}
                </p>
              )}
            </nav>
            <button
              className="navigation-split-handle"
              type="button"
              role="separator"
              aria-label="Resize sections and pages lists"
              aria-orientation="horizontal"
              aria-controls="notebook-navigation-sections notebook-navigation-pages"
              aria-valuemin={
                currentSplitBounds === undefined ? 0 : splitPercent(currentSplitBounds.min)
              }
              aria-valuemax={
                currentSplitBounds === undefined ? 100 : splitPercent(currentSplitBounds.max)
              }
              aria-valuenow={sectionsPercent}
              aria-valuetext={`Sections ${sectionsPercent}%, pages ${100 - sectionsPercent}%`}
              title="Drag or use the arrow keys to divide space between sections and pages"
              onPointerDown={(event) => beginResize("split", event)}
              onPointerMove={(event) => updateResize("split", event)}
              onPointerUp={(event) => finishResize("split", event)}
              onPointerCancel={() => cancelResize("split")}
              onLostPointerCapture={() => cancelResize("split")}
              onKeyDown={(event) => handleResizeKeyDown("split", event)}
            />
            <aside id="notebook-navigation-pages" className="page-sidebar" aria-label="Pages">
              <div className="navigation-panel-top">
                <div className="sidebar-heading">
                  {selectedSection === undefined ? (
                    <h2 className="rail-heading">Pages</h2>
                  ) : (
                    <>
                      {selectedSectionIcon !== undefined && (
                        <NotebookIconGlyph
                          icon={selectedSectionIcon}
                          className="sidebar-heading__icon"
                        />
                      )}
                      <EditableTitle
                        ariaLabel="Section title"
                        value={selectedSection.manifest.title}
                        disabled={mutationDisabled}
                        onCommit={onRenameSection}
                      />
                    </>
                  )}
                </div>
                <button
                  className="new-navigation-button"
                  type="button"
                  title="New page"
                  disabled={
                    creationDisabled || selectedSection === undefined || !selectedSectionListed
                  }
                  onClick={() => createPageFromList()}
                >
                  <PlusIcon />
                  <span className="visually-hidden">New page</span>
                </button>
                <button
                  className="new-navigation-button"
                  type="button"
                  title="New bounded page"
                  aria-haspopup="dialog"
                  disabled={
                    creationDisabled || selectedSection === undefined || !selectedSectionListed
                  }
                  onClick={onCreateBoundedPage}
                >
                  <BoundedPageGlyph />
                  <span className="visually-hidden">New bounded page</span>
                </button>
                <button
                  className="new-navigation-button"
                  type="button"
                  title="New page from template"
                  disabled={
                    creationDisabled || selectedSection === undefined || !selectedSectionListed
                  }
                  onClick={onCreatePageFromTemplate}
                >
                  <TemplatePageIcon />
                  <span className="visually-hidden">New page from template</span>
                </button>
              </div>
              {selectedSection === undefined ? (
                <p className="empty-message">
                  {filter === "archived" ? "Nothing is archived." : "Create a section to begin."}
                </p>
              ) : !selectedSectionListed ? (
                <p className="empty-message">
                  {filter === "archived"
                    ? "Nothing in this section is archived."
                    : "This section is archived."}
                </p>
              ) : (
                <>
                  <ScrollFrame className="page-list-frame" scrollbar>
                    <ol ref={pageListRef} className="page-list">
                      {visiblePages.map((page, index) => {
                        const realIndex = selectedSection.pages.indexOf(page);
                        const pageIcon = readNotebookIcon(page.metadata);
                        const isDragged = dragging?.kind === "page" && dragging.id === page.id;
                        const showIndicator =
                          dragging?.kind === "page" &&
                          !isDragged &&
                          dragging.dropIndex === pageDropSlot;
                        if (!isDragged) pageDropSlot += 1;
                        return (
                          <Fragment key={page.id}>
                            {showIndicator && <ReorderDropIndicator />}
                            <li
                              className={[
                                page.id === selectedPage?.id ? "is-active" : "",
                                isDragged ? "is-dragging" : "",
                              ]
                                .filter(Boolean)
                                .join(" ")}
                              data-reorder-id={page.id}
                              onPointerDown={(event) =>
                                beginReorder(
                                  "page",
                                  page.id,
                                  index,
                                  event,
                                  pageListRef.current,
                                  selectedSection.manifest.id,
                                )
                              }
                              onPointerMove={(event) =>
                                updateReorder("page", event, pageListRef.current)
                              }
                              onPointerUp={(event) =>
                                finishReorder("page", event, reorderListedPage)
                              }
                              onPointerCancel={() => cancelReorder("page")}
                              onLostPointerCapture={() => cancelReorder("page")}
                              onContextMenu={(event) => {
                                event.preventDefault();
                                if (!navigationDisabled) onNavigateToPage(page.id);
                                openContextMenu(
                                  {
                                    key: `page:${selectedSection.manifest.id}:${page.id}`,
                                    kind: "page",
                                    sectionId: selectedSection.manifest.id,
                                    pageId: page.id,
                                    index,
                                    realIndex,
                                    title: page.title,
                                    anchorX: event.clientX,
                                    anchorY: event.clientY,
                                  },
                                  event,
                                );
                              }}
                            >
                              <button
                                className="page-select"
                                disabled={navigationDisabled}
                                aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                                onKeyDown={(event) =>
                                  moveByKeyboard(
                                    "page",
                                    page.id,
                                    index,
                                    visiblePages.length,
                                    event,
                                    reorderListedPage,
                                  )
                                }
                                onClick={(event) => {
                                  if (consumeSuppressedClick("page", page.id)) {
                                    event.preventDefault();
                                    return;
                                  }
                                  navigateFromList(page.id);
                                }}
                              >
                                {pageIcon !== undefined && (
                                  <NotebookIconGlyph icon={pageIcon} className="page-icon" />
                                )}
                                <span className="navigation-item-title">{page.title}</span>
                              </button>
                              <button
                                className="hierarchy-context-trigger"
                                type="button"
                                aria-label={`More actions for page ${page.title}`}
                                aria-haspopup="menu"
                                title={`More actions for page ${page.title}`}
                                data-context-menu-trigger="true"
                                onPointerDown={(event) => event.stopPropagation()}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  if (!navigationDisabled) onNavigateToPage(page.id);
                                  const anchor = contextMenuAnchorForEvent(event);
                                  openContextMenu(
                                    {
                                      key: `page:${selectedSection.manifest.id}:${page.id}`,
                                      kind: "page",
                                      sectionId: selectedSection.manifest.id,
                                      pageId: page.id,
                                      index,
                                      realIndex,
                                      title: page.title,
                                      anchorX: anchor.x,
                                      anchorY: anchor.y,
                                    },
                                    event,
                                  );
                                }}
                              >
                                <NavigationIcon name="more" />
                              </button>
                            </li>
                          </Fragment>
                        );
                      })}
                      {dragging?.kind === "page" && dragging.dropIndex === pageDropSlot && (
                        <ReorderDropIndicator />
                      )}
                    </ol>
                  </ScrollFrame>
                </>
              )}
            </aside>
          </div>
          <div className="navigation-footer">
            <AppSettings {...settings} />
            <RecycleBin {...recycleBin} />
            <button
              className="theme-toggle"
              type="button"
              aria-label={`Switch to ${nextTheme} mode`}
              aria-pressed={theme === "dark"}
              title={`Switch to ${nextTheme} mode`}
              onClick={onToggleTheme}
            >
              {theme === "light" ? <MoonIcon /> : <SunIcon />}
            </button>
            <button
              ref={navigationToggleRef}
              className="navigation-toggle"
              type="button"
              aria-controls="notebook-navigation-sections notebook-navigation-pages"
              aria-expanded={navigationOpen}
              aria-label={navigationOpen ? "Hide sections and pages" : "Show sections and pages"}
              title={navigationOpen ? "Hide sections and pages" : "Show sections and pages"}
              onClick={onToggleNavigation}
            >
              <PanelsIcon />
            </button>
          </div>
          {navigationOpen && !navigationOverlay && (
            <button
              className="navigation-resize-handle"
              type="button"
              role="separator"
              aria-label="Resize navigation sidebar"
              aria-orientation="vertical"
              aria-controls="notebook-navigation"
              aria-valuemin={currentWidthBounds.min}
              aria-valuemax={currentWidthBounds.max}
              aria-valuenow={Math.round(effectiveSidebarWidth)}
              aria-valuetext={`${Math.round(effectiveSidebarWidth)} pixels wide`}
              title="Drag or use the arrow keys to resize the sidebar"
              onPointerDown={(event) => beginResize("width", event)}
              onPointerMove={(event) => updateResize("width", event)}
              onPointerUp={(event) => finishResize("width", event)}
              onPointerCancel={() => cancelResize("width")}
              onLostPointerCapture={() => cancelResize("width")}
              onKeyDown={(event) => handleResizeKeyDown("width", event)}
            />
          )}
        </div>
        {overlayOpen && (
          <div
            className="navigation-scrim"
            aria-hidden="true"
            onPointerDown={(event) => {
              // Dismiss without letting the press reach the canvas underneath.
              event.preventDefault();
              event.stopPropagation();
              onCloseNavigation({ restoreFocus: true });
            }}
          />
        )}
        <PageHeadingIconMenuContext.Provider
          value={{
            expanded: headingIconMenu && contextMenuPhase !== "closing",
            onClick: openHeadingIconMenu,
          }}
        >
          {children}
        </PageHeadingIconMenuContext.Provider>
      </div>
      {contextMenu !== undefined && (
        <NavigationContextMenu
          key={contextMenu.key}
          menuRef={contextMenuElementRef}
          target={contextMenu}
          style={contextMenuStyle(contextMenu)}
          mutationDisabled={mutationDisabled}
          creationDisabled={creationDisabled}
          canPaste={contextMenuCanPaste}
          sections={hierarchy.sections}
          sectionColor={contextMenuSectionColor}
          icon={
            contextMenuMetadata === undefined ? undefined : readNotebookIcon(contextMenuMetadata)
          }
          archived={contextMenuMetadata !== undefined && readArchived(contextMenuMetadata)}
          favorite={contextMenu.kind === "page" && pageShortcuts.isFavorite(contextMenu.pageId)}
          favoriteDisabled={pageShortcuts.favoritesDisabled}
          pageKey={
            contextMenu.kind === "page" && contextMenuMetadata !== undefined
              ? readPageKey(contextMenuMetadata)
              : undefined
          }
          onEditPageKey={() =>
            runContextMenuAction(() => {
              if (contextMenu.kind === "page") {
                onEditPageKey(contextMenu.sectionId, contextMenu.pageId);
              }
            })
          }
          onFavoriteChange={() =>
            runContextMenuAction(() => {
              if (contextMenu.kind === "page") pageShortcuts.toggleFavorite(contextMenu.pageId);
            })
          }
          sectionArchived={
            contextMenu.kind === "page" &&
            contextMenuSection !== undefined &&
            isSectionArchived(contextMenuSection)
          }
          onSectionColorChange={(color) => {
            if (contextMenu.kind === "section") {
              onSectionColorChange(contextMenu.sectionId, color);
            }
          }}
          onIconChange={(icon) =>
            runContextMenuAction(() =>
              onSetIcon(
                contextMenu.sectionId,
                contextMenu.kind === "page" ? contextMenu.pageId : undefined,
                icon,
              ),
            )
          }
          onArchivedChange={(archived) =>
            runContextMenuAction(() => setItemArchived(contextMenu, archived))
          }
          itemCount={contextMenu.kind === "section" ? visibleSections.length : visiblePages.length}
          onMove={(offset) =>
            runContextMenuAction(() => {
              // Closing the menu returns focus to the moved row's menu trigger.
              const target = contextMenu.index + offset;
              if (contextMenu.kind === "section") reorderListedSection(contextMenu.index, target);
              else reorderListedPage(contextMenu.index, target);
            })
          }
          onAdd={() =>
            runContextMenuAction(() =>
              contextMenu.kind === "section"
                ? onCreateSection(contextMenu.realIndex + 1)
                : createPageFromList(contextMenu.realIndex + 1),
            )
          }
          onCopy={() =>
            runContextMenuAction(() =>
              setClipboard(
                contextMenu.kind === "section"
                  ? { kind: "section", sectionId: contextMenu.sectionId }
                  : {
                      kind: "page",
                      sectionId: contextMenu.sectionId,
                      pageId: contextMenu.pageId,
                    },
              ),
            )
          }
          onPaste={() =>
            runContextMenuAction(() => {
              if (clipboard === undefined || !contextMenuCanPaste) return;
              if (contextMenu.kind === "section" && clipboard.kind === "section") {
                onPasteSection(clipboard.sectionId, contextMenu.realIndex + 1);
              } else if (contextMenu.kind === "page" && clipboard.kind === "page") {
                onPastePage(
                  clipboard.sectionId,
                  clipboard.pageId,
                  contextMenu.sectionId,
                  contextMenu.realIndex + 1,
                );
              }
            })
          }
          onDuplicate={() =>
            runContextMenuAction(() =>
              contextMenu.kind === "section"
                ? onDuplicateSection(contextMenu.sectionId, contextMenu.realIndex + 1)
                : onDuplicatePage(
                    contextMenu.sectionId,
                    contextMenu.pageId,
                    contextMenu.realIndex + 1,
                  ),
            )
          }
          onDelete={() =>
            runContextMenuAction(() =>
              contextMenu.kind === "section"
                ? onDeleteSection(contextMenu.sectionId)
                : onDeletePage(contextMenu.sectionId, contextMenu.pageId),
            )
          }
          onMovePage={(targetSectionId) =>
            runContextMenuAction(() => {
              if (contextMenu.kind === "page") {
                onMovePage(contextMenu.sectionId, contextMenu.pageId, targetSectionId);
              }
            })
          }
        />
      )}
    </>
  );
}

const NavigationContextMenu = (props: {
  readonly menuRef: RefObject<HTMLDivElement | null>;
  readonly target: ContextMenuState;
  readonly style: CSSProperties;
  readonly mutationDisabled: boolean;
  readonly creationDisabled: boolean;
  readonly canPaste: boolean;
  readonly sections: readonly NotebookSection[];
  readonly sectionColor: string | undefined;
  readonly icon: NotebookIcon | undefined;
  /** The item's own archived flag. */
  readonly archived: boolean;
  readonly favorite: boolean;
  readonly favoriteDisabled: boolean;
  /** The page's page ID, shown on its menu action. */
  readonly pageKey: string | undefined;
  readonly onEditPageKey: () => void;
  /** A page whose section is archived stays hidden whatever its own flag says. */
  readonly sectionArchived: boolean;
  readonly itemCount: number;
  readonly onSectionColorChange: (color: string | undefined) => void;
  readonly onIconChange: (icon: string | undefined) => void;
  readonly onArchivedChange: (archived: boolean) => void;
  readonly onFavoriteChange: () => void;
  readonly onMove: (offset: -1 | 1) => void;
  readonly onAdd: () => void;
  readonly onCopy: () => void;
  readonly onPaste: () => void;
  readonly onDuplicate: () => void;
  readonly onDelete: () => void;
  readonly onMovePage: (targetSectionId: string) => void;
}) => {
  const {
    target,
    style,
    mutationDisabled,
    creationDisabled,
    canPaste,
    sections,
    sectionColor,
    icon,
    archived,
    favorite,
    favoriteDisabled,
    pageKey,
    onEditPageKey,
    sectionArchived,
    itemCount,
    onSectionColorChange,
    onIconChange,
    onArchivedChange,
    onFavoriteChange,
    onMove,
    onAdd,
    onCopy,
    onPaste,
    onDuplicate,
    onDelete,
    onMovePage,
  } = props;
  const menuBodyRef = useRef<HTMLDivElement>(null);
  const moveMenuContainerRef = useRef<HTMLDivElement>(null);
  const moveMenuTriggerRef = useRef<HTMLButtonElement>(null);
  const moveMenuElementRef = useRef<HTMLDivElement>(null);
  const moveMenuCloseTimerRef = useRef<number | undefined>(undefined);
  const moveMenuRestoreFocusRef = useRef(false);
  const moveMenuFocusFrameRef = useRef<number | undefined>(undefined);
  const iconOnly = target.kind === "page" && target.iconOnly === true;
  const [view, setView] = useState<"actions" | "icon">(iconOnly ? "icon" : "actions");
  const iconTriggerRef = useRef<HTMLButtonElement>(null);
  const returnToIconTriggerRef = useRef(false);
  // Reopening a closing menu reverses its motion, so start again from the actions.
  useLayoutEffect(() => {
    if (target.phase === "opening") setView(iconOnly ? "icon" : "actions");
  }, [target.phase, iconOnly]);
  useLayoutEffect(() => {
    if (view !== "actions" || !returnToIconTriggerRef.current) return;
    returnToIconTriggerRef.current = false;
    iconTriggerRef.current?.focus({ preventScroll: true });
  }, [view]);
  const [moveMenuPhase, setMoveMenuPhase] = useState<PageMoveMenuPhase>("closed");
  const moveMenuPhaseRef = useRef<PageMoveMenuPhase>("closed");
  const [moveMenuPosition, setMoveMenuPosition] = useState<PageMoveMenuPosition>({
    side: "right",
    left: 0,
    top: 0,
    originX: 0,
    originY: 0,
  });
  moveMenuPhaseRef.current = moveMenuPhase;

  const moveTargets =
    target.kind === "page"
      ? sections.filter((section) => section.manifest.id !== target.sectionId)
      : [];
  const canMovePage = target.kind === "page" && !mutationDisabled && moveTargets.length > 0;

  const clearMoveMenuTimers = useCallback(() => {
    if (moveMenuCloseTimerRef.current !== undefined) {
      window.clearTimeout(moveMenuCloseTimerRef.current);
      moveMenuCloseTimerRef.current = undefined;
    }
    if (moveMenuFocusFrameRef.current !== undefined) {
      window.cancelAnimationFrame(moveMenuFocusFrameRef.current);
      moveMenuFocusFrameRef.current = undefined;
    }
  }, []);

  const captureMoveMenuReversal = useMotionSettle(moveMenuElementRef, moveMenuPhase, (settled) => {
    if (settled === "opening") {
      setMoveMenuPhase((current) => (current === "opening" ? "open" : current));
      return;
    }
    setMoveMenuPhase("closed");
    if (moveMenuRestoreFocusRef.current) {
      moveMenuTriggerRef.current?.focus({ preventScroll: true });
    }
    moveMenuRestoreFocusRef.current = false;
  });

  const closeMoveMenu = useCallback(
    (restoreFocus = false) => {
      const current = moveMenuPhaseRef.current;
      if (current === "closed" || current === "closing") return;
      clearMoveMenuTimers();
      moveMenuRestoreFocusRef.current = restoreFocus;
      captureMoveMenuReversal();
      setMoveMenuPhase("closing");
    },
    [captureMoveMenuReversal, clearMoveMenuTimers],
  );

  const openMoveMenu = useCallback(
    (focusFirst = false) => {
      if (!canMovePage) return;
      clearMoveMenuTimers();
      if (moveMenuPhaseRef.current === "closing") captureMoveMenuReversal();
      setMoveMenuPhase((current) => (current === "open" ? current : "opening"));
      if (focusFirst) {
        moveMenuFocusFrameRef.current = window.requestAnimationFrame(() => {
          moveMenuFocusFrameRef.current = window.requestAnimationFrame(() => {
            moveMenuFocusFrameRef.current = undefined;
            moveMenuElementRef.current
              ?.querySelector<HTMLButtonElement>("button:not(:disabled)")
              ?.focus({ preventScroll: true });
          });
        });
      }
    },
    [canMovePage, captureMoveMenuReversal, clearMoveMenuTimers],
  );

  const cancelMoveMenuClose = useCallback(() => {
    if (moveMenuCloseTimerRef.current !== undefined) {
      window.clearTimeout(moveMenuCloseTimerRef.current);
      moveMenuCloseTimerRef.current = undefined;
    }
  }, []);

  const scheduleMoveMenuClose = useCallback(() => {
    if (moveMenuPhaseRef.current === "closed" || moveMenuPhaseRef.current === "closing") return;
    cancelMoveMenuClose();
    moveMenuCloseTimerRef.current = window.setTimeout(() => {
      moveMenuCloseTimerRef.current = undefined;
      closeMoveMenu();
    }, PAGE_MOVE_MENU_CLOSE_DELAY_MS);
  }, [cancelMoveMenuClose, closeMoveMenu]);

  const measureMoveMenu = useCallback(() => {
    if (moveMenuPhaseRef.current === "closed") return;
    const container = moveMenuContainerRef.current;
    const trigger = moveMenuTriggerRef.current;
    const menu = moveMenuElementRef.current;
    // The submenu is placed against the whole menu so the scrolling menu body cannot clip it.
    const root = menu?.offsetParent ?? null;
    if (container === null || trigger === null || menu === null || root === null) return;
    const containerBounds = container.getBoundingClientRect();
    const triggerBounds = trigger.getBoundingClientRect();
    const rootBounds = root.getBoundingClientRect();
    const menuBounds = { width: menu.offsetWidth, height: menu.offsetHeight };
    const viewportWidth = window.visualViewport?.width ?? window.innerWidth;
    const viewportHeight = window.visualViewport?.height ?? window.innerHeight;
    const margin = 8;
    const gap = 6;
    const right = containerBounds.right + gap;
    const left = containerBounds.left - gap - menuBounds.width;
    const side =
      right + menuBounds.width <= viewportWidth - margin || left < margin ? "right" : "left";
    const menuLeft = side === "right" ? right : left;
    const maximumTop = viewportHeight - margin - menuBounds.height;
    const visibleTop = clamp(containerBounds.top, margin, Math.max(margin, maximumTop));
    const next: PageMoveMenuPosition = {
      side,
      left: menuLeft - rootBounds.left - root.clientLeft,
      top: visibleTop - rootBounds.top - root.clientTop,
      originX: triggerBounds.left + triggerBounds.width / 2 - menuLeft,
      originY: triggerBounds.top + triggerBounds.height / 2 - visibleTop,
    };
    setMoveMenuPosition((current) =>
      current.side === next.side &&
      Math.abs(current.left - next.left) < 0.5 &&
      Math.abs(current.top - next.top) < 0.5 &&
      Math.abs(current.originX - next.originX) < 0.5 &&
      Math.abs(current.originY - next.originY) < 0.5
        ? current
        : next,
    );
  }, []);

  useLayoutEffect(() => {
    measureMoveMenu();
  }, [
    measureMoveMenu,
    moveMenuPhase,
    moveMenuPosition.originX,
    moveMenuPosition.originY,
    moveMenuPosition.side,
    moveMenuPosition.left,
    moveMenuPosition.top,
    sections,
    style.left,
    style.top,
    target.key,
    target.phase,
  ]);

  useEffect(() => {
    if (moveMenuPhase === "closed") return;
    const handleResize = () => measureMoveMenu();
    const body = menuBodyRef.current;
    window.addEventListener("resize", handleResize);
    window.visualViewport?.addEventListener("resize", handleResize);
    body?.addEventListener("scroll", handleResize, { passive: true });
    return () => {
      window.removeEventListener("resize", handleResize);
      window.visualViewport?.removeEventListener("resize", handleResize);
      body?.removeEventListener("scroll", handleResize);
    };
  }, [measureMoveMenu, moveMenuPhase]);

  useEffect(() => {
    if (target.phase === "closing" || !canMovePage) closeMoveMenu();
  }, [canMovePage, closeMoveMenu, target.phase]);

  useEffect(
    () => () => {
      clearMoveMenuTimers();
    },
    [clearMoveMenuTimers],
  );

  const moveMenuStyle = {
    "--page-move-menu-left": `${moveMenuPosition.left}px`,
    "--page-move-menu-top": `${moveMenuPosition.top}px`,
    "--page-move-menu-origin-x": `${moveMenuPosition.originX}px`,
    "--page-move-menu-origin-y": `${moveMenuPosition.originY}px`,
  } as CSSProperties;
  const itemLabel = target.kind === "section" ? "section" : "page";
  return (
    <div
      ref={props.menuRef}
      className="hierarchy-context-menu"
      data-context-menu-phase={target.phase}
      role="menu"
      aria-label={iconOnly ? "Choose page icon" : `${target.title} ${itemLabel} actions`}
      style={style}
      onContextMenu={(event) => event.preventDefault()}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div className="hierarchy-context-menu__heading" aria-hidden="true">
        <span>{target.kind === "section" ? "Section" : "Page"}</span>
        <strong>{target.title}</strong>
      </div>
      <ScrollFrame className="hierarchy-context-menu__body-frame">
        <div ref={menuBodyRef} className="hierarchy-context-menu__body">
          {view === "icon" ? (
            <NotebookIconPicker
              icon={icon}
              disabled={mutationDisabled}
              onChoose={onIconChange}
              onBack={
                iconOnly
                  ? undefined
                  : () => {
                      returnToIconTriggerRef.current = true;
                      setView("actions");
                    }
              }
            />
          ) : (
            <>
              <button
                ref={iconTriggerRef}
                type="button"
                role="menuitem"
                aria-haspopup="true"
                className="hierarchy-context-menu__icon-trigger"
                disabled={mutationDisabled}
                onClick={() => setView("icon")}
              >
                {icon === undefined ? (
                  <NavigationIcon name="icon" />
                ) : (
                  <NotebookIconGlyph icon={icon} className="navigation-icon" />
                )}
                {icon === undefined ? "Choose icon" : `Icon: ${notebookIconLabel(icon)}`}
                <span className="hierarchy-context-menu__submenu-arrow" aria-hidden="true">
                  ›
                </span>
              </button>
              {target.kind === "section" && (
                <div className="hierarchy-context-menu__color-control">
                  <div className="hierarchy-context-menu__color-heading">
                    <label htmlFor={`section-color-${target.sectionId}`}>Section color</label>
                    <span>{sectionColor ?? "Theme"}</span>
                  </div>
                  <input
                    id={`section-color-${target.sectionId}`}
                    type="color"
                    aria-label="Section color"
                    title="Choose section color"
                    value={sectionColor ?? SECTION_COLOR_PICKER_FALLBACK}
                    disabled={mutationDisabled}
                    onChange={(event) => onSectionColorChange(event.currentTarget.value)}
                  />
                  <button
                    type="button"
                    role="menuitem"
                    disabled={mutationDisabled || sectionColor === undefined}
                    onClick={() => onSectionColorChange(undefined)}
                  >
                    <NavigationIcon name="reset" /> Use theme color
                  </button>
                </div>
              )}
              {target.kind === "page" && (
                <div
                  ref={moveMenuContainerRef}
                  className="hierarchy-context-menu__move-page"
                  onPointerEnter={cancelMoveMenuClose}
                  onPointerLeave={scheduleMoveMenuClose}
                  onBlur={(event) => {
                    if (
                      event.relatedTarget instanceof Node &&
                      (moveMenuContainerRef.current?.contains(event.relatedTarget) ||
                        moveMenuElementRef.current?.contains(event.relatedTarget))
                    ) {
                      return;
                    }
                    scheduleMoveMenuClose();
                  }}
                >
                  <button
                    ref={moveMenuTriggerRef}
                    type="button"
                    role="menuitem"
                    aria-label="Move page to section"
                    aria-haspopup="menu"
                    aria-expanded={moveMenuPhase === "opening" || moveMenuPhase === "open"}
                    aria-controls={`page-move-menu-${target.pageId}`}
                    disabled={!canMovePage}
                    onPointerEnter={() => openMoveMenu()}
                    onFocus={() => openMoveMenu()}
                    onClick={(event) => {
                      event.stopPropagation();
                      openMoveMenu();
                    }}
                    onKeyDown={(event) => {
                      if (event.key !== "ArrowRight") return;
                      event.preventDefault();
                      openMoveMenu(true);
                    }}
                  >
                    <NavigationIcon name="move" />
                    Move page to section
                    <span className="hierarchy-context-menu__submenu-arrow" aria-hidden="true">
                      ›
                    </span>
                  </button>
                </div>
              )}
              <button
                type="button"
                role="menuitem"
                disabled={mutationDisabled || target.index <= 0}
                onClick={() => onMove(-1)}
              >
                <NavigationIcon name="up" /> Move {itemLabel} up
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={mutationDisabled || target.index >= itemCount - 1}
                onClick={() => onMove(1)}
              >
                <NavigationIcon name="down" /> Move {itemLabel} down
              </button>
              <button type="button" role="menuitem" disabled={creationDisabled} onClick={onAdd}>
                <NavigationIcon name="add" /> Add {itemLabel} below
              </button>
              <button type="button" role="menuitem" onClick={onCopy}>
                <NavigationIcon name="copy" /> Copy {itemLabel}
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={creationDisabled || !canPaste}
                onClick={onPaste}
              >
                <NavigationIcon name="paste" /> Paste {itemLabel} below
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={mutationDisabled}
                onClick={onDuplicate}
              >
                <NavigationIcon name="copy" /> Duplicate {itemLabel}
              </button>
              {target.kind === "page" && (
                <button
                  type="button"
                  role="menuitem"
                  disabled={favoriteDisabled}
                  onClick={onFavoriteChange}
                >
                  <NavigationIcon name={favorite ? "unfavorite" : "favorite"} />{" "}
                  {favorite ? "Remove from favorites" : "Add to favorites"}
                </button>
              )}
              {target.kind === "page" && (
                <button
                  type="button"
                  role="menuitem"
                  disabled={mutationDisabled}
                  title={pageKey === undefined ? undefined : `Page ID: ${pageKey}`}
                  onClick={onEditPageKey}
                >
                  <NavigationIcon name="pageKey" /> {pageKey === undefined ? "Set" : "Change"} page
                  ID…
                </button>
              )}
              <button
                type="button"
                role="menuitem"
                disabled={mutationDisabled}
                title={
                  sectionArchived && !archived
                    ? "This page stays hidden while its section is archived"
                    : undefined
                }
                onClick={() => onArchivedChange(!archived)}
              >
                <NavigationIcon name={archived ? "unarchive" : "archive"} />{" "}
                {archived ? "Unarchive" : "Archive"} {itemLabel}
              </button>
              <div className="hierarchy-context-menu__separator" role="separator" />
              <button
                type="button"
                role="menuitem"
                className="hierarchy-context-menu__delete"
                disabled={mutationDisabled}
                onClick={onDelete}
              >
                <NavigationIcon name="delete" /> Delete {itemLabel}
              </button>
            </>
          )}
        </div>
      </ScrollFrame>
      {/* Outside the scrolling body, whose fade mask would otherwise clip the submenu. */}
      {target.kind === "page" && moveMenuPhase !== "closed" && (
        <div
          ref={moveMenuElementRef}
          id={`page-move-menu-${target.pageId}`}
          className="hierarchy-context-menu__move-page-submenu"
          data-page-move-menu-phase={moveMenuPhase}
          data-page-move-menu-side={moveMenuPosition.side}
          role="menu"
          aria-label="Move page to section"
          style={moveMenuStyle}
          onPointerEnter={cancelMoveMenuClose}
          onPointerLeave={scheduleMoveMenuClose}
          onBlur={(event) => {
            if (
              event.relatedTarget instanceof Node &&
              (moveMenuContainerRef.current?.contains(event.relatedTarget) ||
                moveMenuElementRef.current?.contains(event.relatedTarget))
            ) {
              return;
            }
            scheduleMoveMenuClose();
          }}
        >
          <ScrollFrame className="hierarchy-context-menu__move-page-frame">
            <div className="hierarchy-context-menu__move-page-list">
              {moveTargets.map((section) => (
                <button
                  key={section.manifest.id}
                  type="button"
                  role="menuitem"
                  data-section-id={section.manifest.id}
                  disabled={mutationDisabled}
                  onClick={() => onMovePage(section.manifest.id)}
                  onKeyDown={(event) => {
                    if (event.key === "ArrowLeft" || event.key === "Escape") {
                      event.preventDefault();
                      event.stopPropagation();
                      closeMoveMenu(true);
                    }
                  }}
                >
                  <NavigationIcon name="right" />
                  {section.manifest.title}
                </button>
              ))}
            </div>
          </ScrollFrame>
        </div>
      )}
    </div>
  );
};

/** Searchable built-in icons, emoji entry and clearing, shown in place of the menu actions. */
function NotebookIconPicker({
  icon,
  disabled,
  onChoose,
  onBack,
}: {
  readonly icon: NotebookIcon | undefined;
  readonly disabled: boolean;
  readonly onChoose: (icon: string | undefined) => void;
  readonly onBack?: (() => void) | undefined;
}) {
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  // Focus before paint: the trigger that opened the picker is gone, and focus must stay inside.
  useLayoutEffect(() => {
    searchRef.current?.focus({ preventScroll: true });
  }, []);
  const trimmed = query.trim();
  const terms = trimmed.toLowerCase().split(/\s+/u).filter(Boolean);
  const matches = BUILT_IN_NOTEBOOK_ICONS.filter((name) => {
    const definition = BUILT_IN_ICON_DEFINITIONS[name];
    const haystack = `${name} ${definition.label} ${definition.keywords}`.toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
  const typedEmoji = isEmojiIcon(trimmed) ? trimmed : undefined;
  const emojiChoices =
    typedEmoji !== undefined ? [typedEmoji] : trimmed === "" ? SUGGESTED_EMOJI_ICONS : [];
  const current = icon === undefined ? undefined : icon.kind === "emoji" ? icon.emoji : icon.name;
  return (
    <div
      className="notebook-icon-picker"
      role="group"
      aria-label="Choose icon"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || onBack === undefined) return;
        // Escape returns to the actions instead of closing the whole menu.
        event.preventDefault();
        event.stopPropagation();
        onBack();
      }}
    >
      {onBack !== undefined && (
        <button type="button" role="menuitem" onClick={onBack}>
          <NavigationIcon name="back" /> Back to actions
        </button>
      )}
      <input
        ref={searchRef}
        className="notebook-icon-picker__search"
        type="search"
        aria-label="Search icons or enter an emoji"
        placeholder="Search icons or enter an emoji"
        value={query}
        disabled={disabled}
        onChange={(event) => setQuery(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          const first = typedEmoji ?? matches[0];
          if (first !== undefined && !disabled) onChoose(first);
        }}
      />
      <ScrollFrame className="notebook-icon-picker__grid-frame">
        <div className="notebook-icon-picker__grid">
          {matches.map((name) => (
            <button
              key={name}
              type="button"
              role="menuitemradio"
              aria-checked={current === name}
              aria-label={BUILT_IN_ICON_DEFINITIONS[name].label}
              title={BUILT_IN_ICON_DEFINITIONS[name].label}
              disabled={disabled}
              onClick={() => onChoose(name)}
            >
              <NotebookIconGlyph icon={{ kind: "built-in", name }} />
            </button>
          ))}
          {emojiChoices.map((emoji) => (
            <button
              key={emoji}
              type="button"
              role="menuitemradio"
              aria-checked={current === emoji}
              aria-label={`Emoji ${emoji}`}
              title={emoji}
              disabled={disabled}
              onClick={() => onChoose(emoji)}
            >
              <NotebookIconGlyph icon={{ kind: "emoji", emoji }} />
            </button>
          ))}
        </div>
      </ScrollFrame>
      {matches.length === 0 && emojiChoices.length === 0 && (
        <p className="notebook-icon-picker__empty">No matching icons. Enter a single emoji.</p>
      )}
      <button
        type="button"
        role="menuitem"
        disabled={disabled || icon === undefined}
        onClick={() => onChoose(undefined)}
      >
        <NavigationIcon name="reset" /> Remove icon
      </button>
    </div>
  );
}

const navigationPaths = {
  reset: "M4 5v6h6M4 11a8 8 0 1 1 2 7",
  move: "M3 12h14m-6-6 6 6-6 6M21 5v14",
  right: "M4 12h16m-6-6 6 6-6 6",
  up: "M12 20V4M6 10l6-6 6 6",
  down: "M12 4v16m-6-6 6 6 6-6",
  add: "M4 12h16M12 4v16",
  copy: "M8 8h12v12H8zM5 16H4V4h12v1",
  paste: "M6 6h3m6 0h3v15H6V6M9 3h6v5H9zM9 12h6M9 16h6",
  delete: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 10v7M14 10v7",
  more: "M12 5v.5M12 12v.5M12 19v.5",
  archive: "M4 5h16v4H4zM5.5 9v10h13V9M10 13h4",
  unarchive: "M4 5h16v4H4zM5.5 9v10h13V9M12 17v-4.5M9.75 14.5 12 12.25l2.25 2.25",
  icon: "M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM9 14.5c1.6 1.6 4.4 1.6 6 0M9.5 10h.01M14.5 10h.01",
  back: "M20 12H4m6-6-6 6 6 6",
  favorite: BUILT_IN_ICON_DEFINITIONS.star.path,
  pageKey: "M10 4 8 20M16 4l-2 16M4.5 9h15M4.5 15h15",
  unfavorite: `${BUILT_IN_ICON_DEFINITIONS.star.path}M4 4l16 16`,
};

function NavigationIcon({ name }: { readonly name: keyof typeof navigationPaths }) {
  return (
    <svg
      className="navigation-icon"
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={navigationPaths[name]} />
    </svg>
  );
}

function BookmarkIcon({ className, style }: { className?: string; style?: CSSProperties }) {
  return (
    <svg
      className={className}
      style={style}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M7.25 3.75h9.5a1.5 1.5 0 0 1 1.5 1.5v15l-6.25-4.25-6.25 4.25v-15a1.5 1.5 0 0 1 1.5-1.5Z"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.6"
      />
    </svg>
  );
}

function contextMenuStyle(menu: ContextMenuState): CSSProperties {
  return {
    left: `${menu.left}px`,
    top: `${menu.top}px`,
    "--context-menu-origin-x": `${menu.originX}px`,
    "--context-menu-origin-y": `${menu.originY}px`,
  } as CSSProperties;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

/** Scrolls a row into view within its own list without moving any outer scroller. */
function revealItem(item: Element | null | undefined): void {
  const list = item?.parentElement;
  if (item === null || item === undefined || list === null || list === undefined) return;
  const listBounds = list.getBoundingClientRect();
  const itemBounds = item.getBoundingClientRect();
  if (itemBounds.top < listBounds.top) {
    list.scrollTop -= listBounds.top - itemBounds.top;
  } else if (itemBounds.bottom > listBounds.bottom) {
    list.scrollTop += Math.min(
      itemBounds.bottom - listBounds.bottom,
      itemBounds.top - listBounds.top,
    );
  }
}

function PlusIcon() {
  return (
    <svg className="navigation-plus-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path
        d="M12 5.5v13M5.5 12h13"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="1.6"
      />
    </svg>
  );
}

function TemplatePageIcon() {
  return (
    <svg className="navigation-plus-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <g
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.6"
      >
        <rect x="5" y="4" width="11" height="13" rx="1.5" strokeDasharray="2.2 1.8" />
        <path d="M9 8.5h9.5a1.5 1.5 0 0 1 1.5 1.5v8.5a1.5 1.5 0 0 1-1.5 1.5H10.5A1.5 1.5 0 0 1 9 18.5zM14.5 12v5M12 14.5h5" />
      </g>
    </svg>
  );
}

function ReorderDropIndicator() {
  return (
    <li className="reorder-drop-indicator" aria-hidden="true">
      <span />
    </li>
  );
}

function isContextMenuTriggerTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("[data-context-menu-trigger]") !== null;
}

function reorderKey(kind: ReorderKind, id: string): string {
  return `${kind}:${id}`;
}

function contextMenuAnchorForEvent(event: ReactMouseEvent<HTMLElement>): {
  readonly x: number;
  readonly y: number;
} {
  if (event.detail !== 0) return { x: event.clientX, y: event.clientY };
  const bounds = event.currentTarget.getBoundingClientRect();
  return { x: bounds.right, y: bounds.bottom };
}

/** The drag state for a pointer position: a slot in its own list or another section. */
function reorderAtPointer(
  current: ReorderDrag,
  list: HTMLOListElement,
  clientX: number,
  clientY: number,
): ReorderDrag {
  const targetSectionId =
    current.kind === "page" ? sectionDropTargetForPointer(clientX, clientY) : undefined;
  const dropIndex =
    targetSectionId === undefined
      ? dropSlotForPointer(list, current.id, clientX, clientY)
      : current.dropIndex;
  return { ...current, active: true, dropIndex, targetSectionId };
}

/** Pixels to scroll a list this frame, faster the deeper the pointer is in its edge band. */
function autoScrollDelta(list: HTMLElement, clientX: number, clientY: number): number {
  const bounds = list.getBoundingClientRect();
  if (
    list.scrollHeight <= list.clientHeight ||
    clientX < bounds.left ||
    clientX > bounds.right ||
    clientY < bounds.top - DRAG_AUTO_SCROLL_OVERSHOOT ||
    clientY > bounds.bottom + DRAG_AUTO_SCROLL_OVERSHOOT
  ) {
    return 0;
  }
  const zone = Math.min(DRAG_AUTO_SCROLL_ZONE, bounds.height / 4);
  const speed = (depth: number) =>
    Math.ceil(DRAG_AUTO_SCROLL_MAX_SPEED * Math.min(1, Math.max(0, depth) / zone) ** 2);
  if (clientY < bounds.top + zone) return -speed(bounds.top + zone - clientY);
  if (clientY > bounds.bottom - zone) return speed(clientY - (bounds.bottom - zone));
  return 0;
}

function dropSlotForPointer(
  list: HTMLOListElement,
  draggedId: string,
  clientX: number,
  clientY: number,
): number {
  const items = Array.from(list.children).filter(
    (child): child is HTMLLIElement =>
      child instanceof HTMLLIElement && child.dataset.reorderId !== undefined,
  );
  const remaining = items.filter((item) => item.dataset.reorderId !== draggedId);
  const computed = window.getComputedStyle(list);
  const horizontal = computed.display === "flex" && computed.flexDirection.startsWith("row");
  const pointer = horizontal ? clientX : clientY;
  for (const [index, item] of remaining.entries()) {
    const rect = item.getBoundingClientRect();
    const midpoint = horizontal ? rect.left + rect.width / 2 : rect.top + rect.height / 2;
    if (pointer < midpoint) return index;
  }
  return remaining.length;
}

function sectionDropTargetForPointer(clientX: number, clientY: number): string | undefined {
  const element = document.elementFromPoint(clientX, clientY);
  const section = element?.closest<HTMLElement>("[data-section-drop-target]");
  return section?.dataset.sectionDropTarget;
}

export function selectSection(
  hierarchy: NotebookHierarchy,
  section: NotebookSection,
  update: (selection: Selection) => void,
  filter: HierarchyFilter = "active",
): void {
  const pageId = listedPages(section, filter)[0]?.id;
  update({ sectionId: section.manifest.id, ...(pageId === undefined ? {} : { pageId }) });
  if (pageId !== undefined)
    navigateToPage(hierarchy.notebook.projectId, section.manifest.id, pageId);
  else history.replaceState(null, "", "#/");
}
