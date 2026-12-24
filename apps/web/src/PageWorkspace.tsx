import { useContext, useMemo, type RefObject } from "react";

import type {
  CanvasElement,
  CanvasLayer,
  MarkdownBoxAppearance,
  MarkdownColorStyleLibrary,
  NotebookSection,
  PageManifest,
  PdfColorMode,
  ProfileDrawingPalettes,
  DiagramConnectorPreferences,
} from "@squillpad/core-model";
import { readNotebookIcon, readPageKey } from "@squillpad/core-model";
import {
  CanvasFileMenu,
  Dropdown,
  type CanvasSession,
  type CanvasTemplateServices,
  type CanvasStampServices,
  type CanvasView,
  MarkdownSearchControl,
  SpatialCanvas,
  type CanvasElementsChange,
  type DiagramEditTarget,
  type DiagramCanvasState,
  type DiagramEditingReservation,
  type CanvasExportRegionMode,
  type CanvasOperationFailure,
  type DrawingPreferences,
  type GeometryPreview,
  type MarkdownSearchResult,
  type LaserPointer,
  type PictureInPictureCapture,
  type SpatialCanvasHandle,
  type RestorableImageAsset,
} from "@squillpad/ui";

import { diagramModuleLibrary } from "./diagram-module-api";
import { diagramLibraryPreferences } from "./diagram-library-preferences";
import { diagramDraftStore } from "./diagram-drafts";
import { EditableTitle } from "./AppChrome";
import { PageHeadingIconMenuContext } from "./AppNavigation";
import type { PageData } from "./app-types";
import { isPageHidden } from "./hierarchy-visibility";
import { BUILT_IN_ICON_DEFINITIONS, NotebookIconGlyph } from "./notebook-icons";
import { PDF_COLOR_OPTIONS } from "./PdfPageDialog";
import { usePdfPaper } from "./PdfPaper";
import { PictureInPictureOverlay, type PictureInPictureView } from "./PictureInPictureOverlay";

export interface PageWorkspaceProps {
  readonly diagramScope: string;
  readonly diagramProfileUsername: string | undefined;
  readonly mutatePageDiagrams: (
    pageId: string,
    before: DiagramCanvasState,
    after: DiagramCanvasState,
  ) => Promise<readonly CanvasElement[]>;
  readonly diagramLibraryRevision: number;
  readonly diagramConnectorPreferences: DiagramConnectorPreferences;
  readonly onDiagramConnectorPreferencesChange: (preferences: DiagramConnectorPreferences) => void;
  readonly openPageDiagramReservation: (
    pageId: string,
    target: DiagramEditTarget,
    onStatus: (status: string) => void,
  ) => DiagramEditingReservation;
  readonly selectedSection: NotebookSection | undefined;
  readonly selectedPage: PageManifest | undefined;
  readonly selectedPageData: PageData | undefined;
  readonly pages: Readonly<Record<string, PageData>>;
  readonly pictureInPictures: readonly PictureInPictureView[];
  readonly session: CanvasSession;
  readonly pageReady: boolean;
  /** The page is not stored in this browser and the host cannot be reached. */
  readonly pageUnavailable?: boolean;
  readonly mutationDisabled: boolean;
  readonly busy: boolean;
  readonly clientReadOnly: boolean;
  readonly pageFavorite: boolean;
  readonly favoriteDisabled: boolean;
  readonly onToggleFavorite: () => void;
  readonly pageBackground: "blank" | "ruled" | "grid";
  readonly theme: "light" | "dark";
  readonly canvasFullscreen: boolean;
  readonly canvasToolbarHeight: number;
  readonly exportRegionMode: CanvasExportRegionMode;
  readonly canvasSelectionCount: number;
  readonly laserPointerDecaySeconds: number;
  readonly keyboardPanSpeedMultiplier: number;
  readonly drawingPreferences: DrawingPreferences;
  readonly palmRejection: boolean;
  readonly profileDrawingPalettes: ProfileDrawingPalettes;
  readonly markdownSearchQuery: string;
  readonly markdownSearchActiveIndex: number;
  /** Ordered matches shared by the page and canvas search controls, highlighting and navigation. */
  readonly markdownSearch: MarkdownSearchResult;
  readonly markdownSearchInputRef: RefObject<HTMLInputElement | null>;
  readonly markdownBoxAppearance: MarkdownBoxAppearance;
  readonly markdownColorStyles: MarkdownColorStyleLibrary;
  readonly geometryPreviews: readonly GeometryPreview[];
  readonly laserPointers: readonly LaserPointer[];
  readonly canvasRef: RefObject<SpatialCanvasHandle | null>;
  /** A view to restore when the selected page's canvas mounts, after it was suspended. */
  readonly initialCanvasView?: CanvasView | undefined;
  readonly fileMenuRef: RefObject<HTMLDetailsElement | null>;
  readonly onPageTitleCommit: (title: string) => void;
  readonly onPdfColorModeChange: (mode: PdfColorMode) => void;
  /** Lets a new slot show another slot's PDF page; resolves to whether the host accepted it. */
  readonly onDuplicatePdfSheet: (slotId: string, newSlotId: string) => Promise<boolean>;
  /** The current manifest of any page, for picture-in-picture views of other pages. */
  readonly findPageManifest: (pageId: string) => PageManifest | undefined;
  readonly onMarkdownSearchQueryChange: (query: string) => void;
  readonly onMarkdownSearchActiveIndexChange: (index: number) => void;
  readonly onMoveMarkdownSearch: (direction: number) => void;
  readonly onExportRegionModeChange: (mode: CanvasExportRegionMode) => void;
  readonly onFullscreenChange: (fullscreen: boolean) => void;
  readonly onSelectionChange: (selectedCount: number) => void;
  readonly onPictureInPictureCapture: (capture: PictureInPictureCapture) => void;
  readonly onPictureInPictureActivate: (id: string) => void;
  readonly onPictureInPictureChange: (id: string, patch: Partial<PictureInPictureView>) => void;
  readonly onPictureInPictureClose: (id: string) => void;
  readonly onDrawingPreferencesChange: (preferences: DrawingPreferences) => void;
  readonly onProfileDrawingPalettesChange: (palettes: ProfileDrawingPalettes) => void;
  readonly onMarkdownColorStylesChange: (library: MarkdownColorStyleLibrary) => void;
  readonly onMarkdownEditingChange: (editing: boolean) => void;
  readonly onGeometryPreviewChange: (preview: GeometryPreview | undefined) => void;
  readonly onLaserPointerChange: (pointers: readonly LaserPointer[]) => void;
  readonly onElementsChange: (
    elements: readonly CanvasElement[],
    layers?: readonly CanvasLayer[],
    change?: CanvasElementsChange,
    pageSlots?: readonly string[],
  ) => void;
  readonly onMarkdownSourceChange: (elementId: string, source: string) => void;
  readonly onMarkdownCommit: (elementId: string, source: string) => void;
  readonly loadImageAsset: (asset: string) => Promise<Blob>;
  readonly saveImageAsset: (blob: Blob) => Promise<string>;
  readonly restoreImageAssets: (assets: readonly RestorableImageAsset[]) => Promise<void>;
  readonly loadPictureInPictureImageAsset: (
    sectionId: string,
    pageId: string,
    asset: string,
  ) => Promise<Blob>;
  readonly onOperationError: (failure: CanvasOperationFailure) => void;
  /** Shared template picker and saver used by the canvas commands. */
  readonly templates: CanvasTemplateServices;
  readonly stamps: CanvasStampServices;
  readonly onSavePageAsTemplate: () => void;
}

export function PageWorkspace({
  diagramScope,
  diagramProfileUsername,
  mutatePageDiagrams,
  diagramLibraryRevision,
  diagramConnectorPreferences,
  onDiagramConnectorPreferencesChange,
  openPageDiagramReservation,
  selectedSection,
  selectedPage,
  selectedPageData,
  pages,
  pictureInPictures,
  session,
  pageReady,
  pageUnavailable = false,
  mutationDisabled,
  busy,
  clientReadOnly,
  pageFavorite,
  favoriteDisabled,
  onToggleFavorite,
  pageBackground,
  theme,
  canvasFullscreen,
  canvasToolbarHeight,
  exportRegionMode,
  canvasSelectionCount,
  laserPointerDecaySeconds,
  keyboardPanSpeedMultiplier,
  drawingPreferences,
  palmRejection,
  profileDrawingPalettes,
  markdownSearchQuery,
  markdownSearchActiveIndex,
  markdownSearch,
  markdownSearchInputRef,
  markdownBoxAppearance,
  markdownColorStyles,
  geometryPreviews,
  laserPointers,
  canvasRef,
  initialCanvasView,
  fileMenuRef,
  onPageTitleCommit,
  onMarkdownSearchQueryChange,
  onMarkdownSearchActiveIndexChange,
  onMoveMarkdownSearch,
  onExportRegionModeChange,
  onFullscreenChange,
  onSelectionChange,
  onPictureInPictureCapture,
  onPictureInPictureActivate,
  onPictureInPictureChange,
  onPictureInPictureClose,
  onDrawingPreferencesChange,
  onProfileDrawingPalettesChange,
  onMarkdownColorStylesChange,
  onMarkdownEditingChange,
  onGeometryPreviewChange,
  onLaserPointerChange,
  onElementsChange,
  onMarkdownSourceChange,
  onMarkdownCommit,
  loadImageAsset,
  saveImageAsset,
  restoreImageAssets,
  loadPictureInPictureImageAsset,
  onOperationError,
  onPdfColorModeChange,
  onDuplicatePdfSheet,
  findPageManifest,
  templates,
  stamps,
  onSavePageAsTemplate,
}: PageWorkspaceProps) {
  const drafts = useMemo(() => diagramDraftStore(diagramScope), [diagramScope]);
  const diagramPageId = selectedPage?.id;
  const libraryPreferences = useMemo(
    () => diagramLibraryPreferences(diagramScope, diagramProfileUsername),
    [diagramScope, diagramProfileUsername],
  );
  const diagramServices = useMemo(
    () => ({
      scope: diagramScope,
      drafts,
      libraryPreferences,
      allowOfflineDrafts: true,
      library: diagramModuleLibrary(diagramLibraryRevision),
      ...(diagramPageId
        ? {
            mutateCanvas: (before: DiagramCanvasState, after: DiagramCanvasState) =>
              mutatePageDiagrams(diagramPageId, before, after),
            openReservation: (target: DiagramEditTarget, onStatus: (status: string) => void) =>
              openPageDiagramReservation(diagramPageId, target, onStatus),
          }
        : {}),
    }),
    [
      diagramScope,
      drafts,
      libraryPreferences,
      diagramLibraryRevision,
      diagramPageId,
      openPageDiagramReservation,
      mutatePageDiagrams,
    ],
  );
  const diagrams = useMemo(
    () => ({
      ...diagramServices,
      connectorPreferences: diagramConnectorPreferences,
      onConnectorPreferencesChange: onDiagramConnectorPreferencesChange,
    }),
    [diagramServices, diagramConnectorPreferences, onDiagramConnectorPreferencesChange],
  );
  const paper = usePdfPaper(selectedPage, selectedPageData?.pageSlots, loadImageAsset);
  const iconMenu = useContext(PageHeadingIconMenuContext);
  const pageIcon = selectedPage === undefined ? undefined : readNotebookIcon(selectedPage.metadata);
  const pageKey = selectedPage === undefined ? undefined : readPageKey(selectedPage.metadata);
  const pageArchived =
    selectedSection !== undefined &&
    selectedPage !== undefined &&
    isPageHidden(selectedSection, selectedPage);
  return (
    <section className="page-workspace" aria-label="Active page">
      {selectedSection !== undefined && selectedPage !== undefined ? (
        <>
          <div className="page-heading">
            {pageIcon !== undefined && (
              <button
                key={selectedPage.id}
                className="page-heading__icon-button"
                type="button"
                aria-label="Change page icon"
                title="Change page icon"
                aria-haspopup="menu"
                aria-expanded={iconMenu?.expanded ?? false}
                disabled={mutationDisabled || iconMenu === null}
                onClick={iconMenu?.onClick}
              >
                <NotebookIconGlyph icon={pageIcon} className="page-heading__icon" />
              </button>
            )}
            {pageArchived && (
              <span className="page-heading__archived" title="Hidden from normal navigation">
                Archived
              </span>
            )}
            <EditableTitle
              ariaLabel="Page title"
              showFullTitle
              value={selectedPage.title}
              disabled={mutationDisabled}
              onCommit={onPageTitleCommit}
            />
            {pageKey !== undefined && (
              <span className="page-heading__page-key" title="Page ID">
                #{pageKey}
              </span>
            )}
            <button
              className="page-favorite-toggle"
              type="button"
              aria-pressed={pageFavorite}
              aria-label="Favorite page"
              title={pageFavorite ? "Remove from favorites" : "Add to favorites"}
              disabled={favoriteDisabled}
              onClick={onToggleFavorite}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                <path
                  d={BUILT_IN_ICON_DEFINITIONS.star.path}
                  stroke="currentColor"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="1.6"
                />
              </svg>
            </button>
            <MarkdownSearchControl
              className="page-markdown-search"
              inputRef={markdownSearchInputRef}
              query={markdownSearchQuery}
              matchCount={markdownSearch.matches.length}
              activeMatchIndex={markdownSearchActiveIndex}
              onQueryChange={(query) => {
                onMarkdownSearchQueryChange(query);
                onMarkdownSearchActiveIndexChange(0);
              }}
              onMove={onMoveMarkdownSearch}
            />
            {selectedPage.pdf !== undefined && (
              <Dropdown
                className="page-heading__pdf-colors"
                ariaLabel="PDF colors"
                title="PDF colors, shown to everyone"
                value={selectedPage.pdf.colorMode}
                options={PDF_COLOR_OPTIONS}
                disabled={mutationDisabled}
                onChange={onPdfColorModeChange}
              />
            )}
            <CanvasFileMenu
              detailsRef={fileMenuRef}
              disabled={busy || selectedPageData === undefined || !pageReady}
              importDisabled={clientReadOnly}
              exportRegionMode={exportRegionMode}
              selectionAvailable={canvasSelectionCount > 0}
              onImportMarkdown={() => canvasRef.current?.openMarkdownImport()}
              onExportMarkdown={() => canvasRef.current?.exportMarkdownPage()}
              onExportRegionModeChange={onExportRegionModeChange}
              onExportSvg={() => canvasRef.current?.exportSvg()}
              onExportPng={() => canvasRef.current?.exportPng()}
              onExportPdf={
                selectedPage.canvasFlow === "pages"
                  ? () => canvasRef.current?.exportPdf()
                  : undefined
              }
              onSaveAsTemplate={clientReadOnly ? undefined : onSavePageAsTemplate}
            />
          </div>
          {selectedPageData === undefined || !pageReady ? (
            <div className="canvas-placeholder">
              <p>
                {pageUnavailable
                  ? "This page has not been opened in this browser, so it is unavailable until the host can be reached."
                  : "Preparing synchronized page…"}
              </p>
            </div>
          ) : (
            <SpatialCanvas
              ref={canvasRef}
              fullscreen={canvasFullscreen}
              session={session}
              pageId={selectedPage.id}
              {...(initialCanvasView === undefined ? {} : { initialView: initialCanvasView })}
              {...(selectedPage.canvasSize === undefined
                ? {}
                : { pageSize: selectedPage.canvasSize })}
              {...(selectedPage.canvasFlow === undefined
                ? {}
                : { pageFlow: selectedPage.canvasFlow })}
              pageSlots={selectedPageData.pageSlots}
              paper={paper}
              onDuplicatePaperSheet={onDuplicatePdfSheet}
              pageBackground={pageBackground}
              theme={theme}
              toolbarHeight={canvasToolbarHeight}
              exportRegionMode={exportRegionMode}
              onExportRegionModeChange={onExportRegionModeChange}
              laserPointerDecaySeconds={laserPointerDecaySeconds}
              keyboardPanSpeedMultiplier={keyboardPanSpeedMultiplier}
              drawingPreferences={drawingPreferences}
              onDrawingPreferencesChange={onDrawingPreferencesChange}
              palmRejection={palmRejection}
              profileDrawingPalettes={profileDrawingPalettes}
              onProfileDrawingPalettesChange={onProfileDrawingPalettesChange}
              markdownSearchQuery={markdownSearchQuery}
              markdownSearchActiveIndex={markdownSearchActiveIndex}
              markdownSearchResult={markdownSearch}
              markdownSearchInputRef={markdownSearchInputRef}
              onMarkdownSearchQueryChange={(query) => {
                onMarkdownSearchQueryChange(query);
                onMarkdownSearchActiveIndexChange(0);
              }}
              onMarkdownSearchActiveIndexChange={onMarkdownSearchActiveIndexChange}
              markdownBoxAppearance={markdownBoxAppearance}
              markdownColorStyles={markdownColorStyles}
              onMarkdownColorStylesChange={onMarkdownColorStylesChange}
              onMarkdownEditingChange={onMarkdownEditingChange}
              readOnly={clientReadOnly}
              allowLaserPointer={clientReadOnly}
              onFullscreenChange={onFullscreenChange}
              onSelectionChange={onSelectionChange}
              templates={templates}
              stamps={stamps}
              diagrams={diagrams}
              onPictureInPictureCapture={onPictureInPictureCapture}
              elements={selectedPageData.canvas}
              layers={selectedPageData.layers}
              markdownSources={selectedPageData.markdown}
              loadImageAsset={loadImageAsset}
              saveImageAsset={saveImageAsset}
              restoreImageAssets={restoreImageAssets}
              remoteGeometryPreviews={geometryPreviews}
              remoteLaserPointers={laserPointers}
              onGeometryPreviewChange={onGeometryPreviewChange}
              onLaserPointerChange={onLaserPointerChange}
              onElementsChange={onElementsChange}
              onMarkdownSourceChange={onMarkdownSourceChange}
              onMarkdownCommit={onMarkdownCommit}
              onOperationError={onOperationError}
            />
          )}
          <PictureInPictureOverlay
            views={pictureInPictures}
            pages={pages}
            findPageManifest={findPageManifest}
            pageBackground={pageBackground}
            theme={theme}
            markdownBoxAppearance={markdownBoxAppearance}
            markdownColorStyles={markdownColorStyles}
            onActivate={onPictureInPictureActivate}
            onChange={onPictureInPictureChange}
            onClose={onPictureInPictureClose}
            loadImageAsset={loadPictureInPictureImageAsset}
          />
        </>
      ) : (
        <div className="canvas-placeholder">
          <p>Create a page to begin.</p>
        </div>
      )}
    </section>
  );
}
