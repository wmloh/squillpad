import { useEffect, useId, useRef, useState, type DragEvent, type FormEvent } from "react";
import {
  MAX_PDF_BYTES,
  MAX_PDF_MARGIN_PERCENT,
  parsePdfPageRange,
  pdfPageLayout,
  pdfPaperTheme,
  type PdfColorMode,
  type PdfPageLayoutInput,
} from "@squillpad/core-model";
import { Dropdown } from "@squillpad/ui";

import { errorMessage } from "./host-api";
import { openPdf, type PdfDocument } from "./pdf-document";
import { PdfPage } from "./PdfPaper";
import { useModalDialog } from "./useModalDialog";

/** A chosen PDF and how to lay it out as a new page. */
export interface PdfPageRequest extends PdfPageLayoutInput {
  readonly file: Blob;
  readonly title: string;
  readonly pages: string;
  readonly colorMode: PdfColorMode;
}

export const PDF_COLOR_OPTIONS: readonly {
  readonly value: PdfColorMode;
  readonly label: string;
}[] = [
  { value: "original", label: "Original colors" },
  { value: "inverted", label: "Inverted" },
  { value: "inverted-hue", label: "Inverted, keep hues" },
];

const DEFAULT_MARGIN_PERCENT = "25";
const PREVIEW_SIZE = { width: 352, height: 208 };

interface ChosenPdf {
  readonly file: File;
  readonly document: PdfDocument;
}

interface MeasuredPages {
  readonly document: PdfDocument;
  readonly range: string;
  readonly first: number;
  readonly width: number;
  readonly height: number;
}

export function PdfPageDialog({
  open,
  disabled,
  onCancel,
  onCreate,
}: {
  readonly open: boolean;
  readonly disabled: boolean;
  readonly onCancel: () => void;
  /** Uploads the file and creates its page; a rejection keeps the dialog open with the reason. */
  readonly onCreate: (request: PdfPageRequest) => Promise<void>;
}) {
  const id = useId();
  const chooseRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [chosen, setChosen] = useState<ChosenPdf>();
  const [opening, setOpening] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [title, setTitle] = useState("");
  const [range, setRange] = useState("");
  const [left, setLeft] = useState(DEFAULT_MARGIN_PERCENT);
  const [right, setRight] = useState(DEFAULT_MARGIN_PERCENT);
  const [colorMode, setColorMode] = useState<PdfColorMode>("original");
  const [measured, setMeasured] = useState<MeasuredPages>();
  /** Identifies the latest chosen file, so a slower earlier one cannot replace it. */
  const choiceRef = useRef(0);
  const modal = useModalDialog({
    open,
    busy: uploading,
    onDismiss: onCancel,
    dismissOnBackdrop: true,
    initialFocusRef: chooseRef,
  });

  const document = chosen?.document;
  useEffect(() => () => document?.close(), [document]);
  useEffect(() => {
    if (modal.visible) return;
    choiceRef.current += 1;
    setChosen(undefined);
    setMeasured(undefined);
    setOpening(false);
    setFailure(undefined);
    setLeft(DEFAULT_MARGIN_PERCENT);
    setRight(DEFAULT_MARGIN_PERCENT);
    setColorMode("original");
  }, [modal.visible]);

  let rangeProblem: string | undefined;
  let pages: readonly number[] = [];
  if (document !== undefined) {
    try {
      pages = parsePdfPageRange(range, document.pageCount);
    } catch (error) {
      rangeProblem = errorMessage(error);
    }
  }
  const pagesRef = useRef(pages);
  pagesRef.current = pages;
  const rangeValid = pages.length > 0;
  // The largest chosen page sets the size every sheet shares.
  useEffect(() => {
    const selected = pagesRef.current;
    if (document === undefined || !rangeValid) return;
    let current = true;
    void Promise.all(selected.map((page) => document.pageSize(page))).then(
      (sizes) => {
        if (!current) return;
        setMeasured({
          document,
          range,
          first: selected[0]!,
          width: Math.max(...sizes.map((size) => size.width)),
          height: Math.max(...sizes.map((size) => size.height)),
        });
      },
      (error: unknown) => {
        if (current) setFailure(errorMessage(error));
      },
    );
    return () => {
      current = false;
    };
  }, [document, range, rangeValid]);

  if (!modal.visible) return null;

  const marginLeftPercent = readPercent(left);
  const marginRightPercent = readPercent(right);
  const marginProblem =
    marginLeftPercent === undefined || marginRightPercent === undefined
      ? `Enter margins from 0 to ${MAX_PDF_MARGIN_PERCENT}%.`
      : undefined;
  const ready = measured?.document === document && measured?.range === range && rangeValid;
  const input: PdfPageLayoutInput | undefined =
    measured === undefined || measured.document !== document
      ? undefined
      : {
          contentWidth: measured.width,
          contentHeight: measured.height,
          marginLeftPercent: marginLeftPercent ?? 0,
          marginRightPercent: marginRightPercent ?? 0,
        };

  const choose = async (file: File | undefined) => {
    if (file === undefined || uploading) return;
    const choice = (choiceRef.current += 1);
    setFailure(undefined);
    setChosen(undefined);
    setMeasured(undefined);
    if (file.size > MAX_PDF_BYTES) {
      setFailure(`Choose a PDF of at most ${MAX_PDF_BYTES / (1024 * 1024)} MiB.`);
      return;
    }
    setOpening(true);
    try {
      const opened = await openPdf(file);
      if (choice !== choiceRef.current) {
        opened.close();
        return;
      }
      setChosen({ file, document: opened });
      setTitle(file.name.replace(/\.pdf$/iu, ""));
      setRange(opened.pageCount === 1 ? "1" : `1-${opened.pageCount}`);
    } catch (error) {
      if (choice === choiceRef.current) setFailure(errorMessage(error));
    } finally {
      if (choice === choiceRef.current) setOpening(false);
    }
  };
  const drop = (event: DragEvent) => {
    event.preventDefault();
    void choose(event.dataTransfer.files[0]);
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (chosen === undefined || input === undefined || !ready || marginProblem !== undefined)
      return;
    if (disabled || uploading) return;
    setUploading(true);
    setFailure(undefined);
    try {
      await onCreate({ ...input, file: chosen.file, title, pages: range, colorMode });
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setUploading(false);
    }
  };
  const problem = failure ?? rangeProblem ?? marginProblem;

  return (
    <dialog
      ref={modal.dialogRef}
      className="confirmation-dialog pdf-page-dialog"
      data-confirmation-phase={modal.phase}
      aria-labelledby={`${id}-heading`}
      aria-busy={uploading || opening}
      style={modal.originStyle}
      {...modal.dialogProps}
      onDragOver={(event) => event.preventDefault()}
      onDrop={drop}
    >
      <form className="confirmation-dialog__body" onSubmit={(event) => void submit(event)}>
        <h2 id={`${id}-heading`}>New page from PDF</h2>
        <input
          ref={inputRef}
          type="file"
          accept="application/pdf,.pdf"
          hidden
          aria-label="PDF file"
          onChange={(event) => {
            void choose(event.target.files?.[0]);
            // Lets the same file be chosen again after a failure.
            event.target.value = "";
          }}
        />
        <button
          ref={chooseRef}
          type="button"
          className="pdf-page-dialog__file"
          disabled={uploading}
          onClick={() => inputRef.current?.click()}
        >
          <strong>
            {opening ? "Reading PDF…" : (chosen?.file.name ?? "Choose a PDF or drop it here")}
          </strong>
          <span>
            {chosen === undefined
              ? `Up to ${MAX_PDF_BYTES / (1024 * 1024)} MiB`
              : `${chosen.document.pageCount} ${chosen.document.pageCount === 1 ? "page" : "pages"} · Choose another`}
          </span>
        </button>
        {chosen !== undefined && (
          <fieldset className="pdf-page-dialog__options" disabled={uploading}>
            <label className="template-dialog__field pdf-page-dialog__wide">
              Page title
              <input value={title} onChange={(event) => setTitle(event.target.value)} />
            </label>
            <label className="template-dialog__field">
              PDF pages
              <input
                value={range}
                placeholder="1-5, 8"
                aria-invalid={rangeProblem !== undefined}
                aria-describedby={`${id}-status`}
                onChange={(event) => setRange(event.target.value)}
              />
            </label>
            <div className="template-dialog__field">
              <label htmlFor={`${id}-colors`}>Colors</label>
              <Dropdown
                id={`${id}-colors`}
                value={colorMode}
                options={PDF_COLOR_OPTIONS}
                disabled={uploading}
                onChange={setColorMode}
              />
            </div>
            <MarginField label="Left margin (% of PDF width)" value={left} onChange={setLeft} />
            <MarginField label="Right margin (% of PDF width)" value={right} onChange={setRight} />
            {input !== undefined && measured !== undefined && (
              <PdfPreview
                document={measured.document}
                page={measured.first}
                input={input}
                colorMode={colorMode}
              />
            )}
          </fieldset>
        )}
        <p
          id={`${id}-status`}
          className={problem === undefined ? "page-key-dialog__hint" : "template-dialog__error"}
          role={problem === undefined ? undefined : "alert"}
        >
          {problem ??
            (uploading
              ? "Uploading…"
              : "Margins cannot be changed after the page is created. Colors can.")}
        </p>
        <div className="confirmation-dialog__actions">
          <button type="button" disabled={uploading} onClick={onCancel}>
            Cancel
          </button>
          <button
            type="submit"
            className="template-dialog__primary"
            disabled={disabled || uploading || !ready || problem !== undefined}
          >
            Create page
          </button>
        </div>
      </form>
    </dialog>
  );
}

function MarginField({
  label,
  value,
  onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  return (
    <label className="template-dialog__field">
      {label}
      <input
        type="number"
        min={0}
        max={MAX_PDF_MARGIN_PERCENT}
        step="any"
        value={value}
        aria-invalid={readPercent(value) === undefined}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

function PdfPreview({
  document,
  page,
  input,
  colorMode,
}: {
  readonly document: PdfDocument;
  readonly page: number;
  readonly input: PdfPageLayoutInput;
  readonly colorMode: PdfColorMode;
}) {
  const { canvasSize, marginLeft, contentWidth } = pdfPageLayout(input);
  const zoom = Math.min(
    PREVIEW_SIZE.width / canvasSize.width,
    PREVIEW_SIZE.height / canvasSize.height,
  );
  return (
    <div className="pdf-page-dialog__preview" style={{ height: PREVIEW_SIZE.height }}>
      <div
        className="pdf-sheet"
        data-theme={pdfPaperTheme(colorMode)}
        role="group"
        aria-label="Page preview"
        style={{ width: canvasSize.width * zoom, height: canvasSize.height * zoom }}
      >
        <PdfPage
          document={document}
          page={page}
          colorMode={colorMode}
          area={{ x: marginLeft, width: contentWidth, height: canvasSize.height }}
          zoom={zoom}
        />
      </div>
    </div>
  );
}

/** Reads a margin, or undefined when it is blank or out of range. */
function readPercent(value: string): number | undefined {
  const percent = value.trim() === "" ? Number.NaN : Number(value);
  return percent >= 0 && percent <= MAX_PDF_MARGIN_PERCENT ? percent : undefined;
}

export function PdfPageGlyph() {
  return (
    <svg
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M9 1.8H4.2a1.2 1.2 0 0 0-1.2 1.2v10a1.2 1.2 0 0 0 1.2 1.2h7.6A1.2 1.2 0 0 0 13 13V5.8z" />
      <path d="M9 1.8v4h4M8 11.8V8M6.3 9.6 8 7.9l1.7 1.7" />
    </svg>
  );
}
