import { useRef, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { inspectPdf, isPdf, parseRanges } from "./pdf-ops";
import { storeOutput, uniqueName, type SavedFile } from "./phase4-ops";
import { loadPdfjs } from "./pdfjs-client";
import { loadBytes, loadPdfBytes } from "./scan-engine";
import type { LibraryFile } from "./phase5-ops";
import {
  OfficeError,
  buildDocx,
  buildXlsx,
  gridsToPdf,
  officeFromLabel,
  readDocx,
  readXlsx,
  tableFromHits,
  textToPdfPages,
  type OfficeToolId,
  type Paper,
  type PaperOrientation,
  type TextHit,
} from "./office-ops";

export { officeFromLabel };
export type { OfficeToolId };

const TITLES: Record<OfficeToolId, string> = {
  "pdf-docx": "PDF → DOCX",
  "pdf-xlsx": "PDF → XLSX",
  "docx-pdf": "DOCX → PDF",
  "xlsx-pdf": "XLSX → PDF",
};

type Ready =
  | { tool: "pdf-docx"; name: string; bytes: Uint8Array; paragraphs: string[]; scanned: boolean }
  | { tool: "pdf-xlsx"; name: string; bytes: Uint8Array; rows: string[][]; tabular: boolean }
  | { tool: "docx-pdf"; name: string; paragraphs: string[]; images: { bytes: Uint8Array; kind: "jpeg" | "png" }[] }
  | { tool: "xlsx-pdf"; name: string; sheets: { name: string; rows: string[][]; uncached: number }[] };

export function OfficeScreen({
  tool,
  existing,
  onClose,
  onSaved,
  onOpen,
}: {
  tool: OfficeToolId;
  existing: LibraryFile[];
  onClose: () => void;
  onSaved: (files: SavedFile[]) => void;
  onOpen: (file: SavedFile) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [ready, setReady] = useState<Ready | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [range, setRange] = useState("");
  const [paper, setPaper] = useState<Paper>("a4");
  const [orientation, setOrientation] = useState<PaperOrientation>("portrait");
  const [fitWidth, setFitWidth] = useState(true);
  const [selected, setSelected] = useState<string[]>([]);
  const [saved, setSaved] = useState<SavedFile | null>(null);
  const [fileName, setFileName] = useState("Document");

  const accept = tool.startsWith("pdf") ? "application/pdf,.pdf" : tool === "docx-pdf" ? ".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" : ".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  const library = existing.filter((file) => file.stored && (tool.startsWith("pdf") ? file.kind === "pdf" : tool === "docx-pdf" ? file.kind === "docx" : file.kind === "xlsx"));

  async function openBytes(bytes: Uint8Array, name: string) {
    setBusy(true);
    setError(null);
    setSaved(null);
    setNotes([]);
    setFileName(name.replace(/\.[^.]+$/, "") || "Document");
    try {
      if (tool === "pdf-docx" || tool === "pdf-xlsx") {
        if (!isPdf(bytes)) throw new OfficeError("This file is not a valid PDF. The original was not changed.");
        const info = await inspectPdf(bytes);
        if (info.encrypted) throw new OfficeError("This PDF is password protected. Unlock it first. The original was not changed.");
        const extracted = await extractPdf(bytes, range, info.pageCount);
        if (!extracted.hits.length) {
          throw new OfficeError("This PDF has no text layer. It looks scanned. Use OCR, or keep the PDF as images. The original was not changed.");
        }
        if (tool === "pdf-docx") {
          const paragraphs = extracted.pages.flatMap((page, index) => [`Page ${index + 1}`, ...page, ""]);
          setReady({ tool, name, bytes, paragraphs, scanned: extracted.short });
          setNotes([
            "Headings, tables, and images are not reconstructed. Text is copied in reading order.",
            extracted.short ? "Very little text was found. A scanned page should go through OCR." : "",
          ].filter(Boolean));
        } else {
          const table = tableFromHits(extracted.hits);
          setReady({ tool, name, bytes, rows: table.rows, tabular: table.tabular });
          setNotes([
            table.tabular
              ? "Aligned text was placed in columns. A PDF does not contain spreadsheet formulas."
              : "No clear table boundaries were found. Each line was saved in one column.",
          ]);
        }
      } else if (tool === "docx-pdf") {
        const docx = readDocx(bytes);
        setReady({ tool, name, paragraphs: docx.paragraphs, images: docx.images });
        setNotes(["Word styles are simplified to paragraphs, table text, and JPEG or PNG pictures. The original is not changed."]);
      } else {
        const sheets = readXlsx(bytes);
        setReady({ tool, name, sheets });
        setSelected(sheets.map((sheet) => sheet.name));
        const uncached = sheets.reduce((sum, sheet) => sum + sheet.uncached, 0);
        setNotes([
          "Formulas are not calculated. Cached display values are printed.",
          uncached ? `${uncached} formula cells had no cached value and were left blank.` : "",
        ].filter(Boolean));
      }
    } catch (cause) {
      setReady(null);
      setError(cause instanceof Error ? cause.message : "This file could not be read.");
    } finally {
      setBusy(false);
    }
  }

  async function convert() {
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      let bytes: Uint8Array;
      let ext = ".pdf";
      let kind: SavedFile["kind"] = "pdf";
      const warnings = [...notes];
      if (ready.tool === "pdf-docx") {
        bytes = buildDocx(ready.paragraphs);
        ext = ".docx";
        kind = "docx";
      } else if (ready.tool === "pdf-xlsx") {
        bytes = buildXlsx(ready.rows);
        ext = ".xlsx";
        kind = "xlsx";
      } else if (ready.tool === "docx-pdf") {
        const made = await textToPdfPages(ready.paragraphs, ready.images, { paper, orientation });
        bytes = made.bytes;
        if (made.skipped) warnings.push("Some characters were replaced. This offline font draws English text.");
      } else {
        const made = await gridsToPdf(ready.sheets, { paper, orientation, fitWidth, selected });
        bytes = made.bytes;
        if (made.skipped) warnings.push("Some characters were replaced. This offline font draws English text.");
        if (made.empty.length) warnings.push(`Empty worksheets skipped: ${made.empty.join(", ")}.`);
        if (made.uncached) warnings.push(`${made.uncached} uncached formulas were left blank.`);
      }
      const stored = await storeOutput(bytes, uniqueName(fileName || ready.name.replace(/\.[^.]+$/, ""), ext, existing.map((file) => file.displayName)), TITLES[tool], kind);
      setSaved(stored);
      setNotes(warnings);
      onSaved([stored]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not convert this file.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="dm-screen">
      <div className="dm-appbar dm-appbar-back">
        <button type="button" className="dm-icon-btn" aria-label="Back" onClick={onClose}>
          <ArrowLeft />
        </button>
        <h1>{TITLES[tool]}</h1>
      </div>
      <p className="dm-note">Offline only. A new file is saved. The original is not changed.</p>
      <input
        ref={inputRef}
        hidden
        type="file"
        accept={accept}
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (!file) return;
          file.arrayBuffer().then((buffer) => void openBytes(new Uint8Array(buffer), file.name));
          event.target.value = "";
        }}
      />
      <button type="button" className="dm-btn dm-btn-ghost" onClick={() => inputRef.current?.click()}>Choose file</button>
      {library.length ? (
        <div className="dm-chip-row">
          {library.slice(0, 6).map((file) => (
            <button
              key={file.id}
              type="button"
              onClick={() => void (file.kind === "pdf" ? loadPdfBytes(file.id) : loadBytes(file.id)).then((bytes) => bytes && openBytes(bytes, file.displayName))}
            >
              {file.displayName}
            </button>
          ))}
        </div>
      ) : null}
      {tool.startsWith("pdf") ? (
        <label className="dm-name">
          Page range
          <input value={range} placeholder="All pages, or 1-3, 5" onChange={(event) => setRange(event.target.value)} />
        </label>
      ) : null}
      {tool.endsWith("pdf") && tool !== "pdf-docx" && tool !== "pdf-xlsx" ? (
        <>
          <div className="dm-chip-row">
            <button type="button" aria-pressed={paper === "a4"} onClick={() => setPaper("a4")}>A4</button>
            <button type="button" aria-pressed={paper === "letter"} onClick={() => setPaper("letter")}>Letter</button>
            <button type="button" aria-pressed={orientation === "portrait"} onClick={() => setOrientation("portrait")}>Portrait</button>
            <button type="button" aria-pressed={orientation === "landscape"} onClick={() => setOrientation("landscape")}>Landscape</button>
          </div>
          {tool === "xlsx-pdf" ? (
            <button type="button" className="dm-btn dm-btn-ghost" aria-pressed={fitWidth} onClick={() => setFitWidth((value) => !value)}>
              {fitWidth ? "Fit to page width" : "Fixed text size"}
            </button>
          ) : null}
        </>
      ) : null}
      {ready?.tool === "xlsx-pdf" ? (
        <div className="dm-chip-row" role="group" aria-label="Worksheets">
          {ready.sheets.map((sheet) => (
            <button
              key={sheet.name}
              type="button"
              aria-pressed={selected.includes(sheet.name)}
              onClick={() => setSelected((current) => current.includes(sheet.name) ? current.filter((item) => item !== sheet.name) : [...current, sheet.name])}
            >
              {sheet.name}
            </button>
          ))}
        </div>
      ) : null}
      {ready ? <p className="dm-note">{summary(ready)}</p> : null}
      {ready ? (
        <label className="dm-name">
          File name
          <input value={fileName} onChange={(event) => setFileName(event.target.value)} />
        </label>
      ) : null}
      {notes.map((note) => <p key={note} className="dm-note">{note}</p>)}
      {error ? <p className="dm-error">{error}</p> : null}
      <button type="button" className="dm-btn" disabled={!ready || busy} onClick={() => void convert()}>Convert</button>
      {saved ? (
        <button type="button" className="dm-btn dm-btn-ghost" onClick={() => onOpen(saved)}>Open {saved.displayName}</button>
      ) : null}
    </section>
  );
}

function summary(ready: Ready): string {
  if (ready.tool === "pdf-docx") return `${ready.paragraphs.filter((line) => line.trim()).length} text lines ready.`;
  if (ready.tool === "pdf-xlsx") return `${ready.rows.length} rows ready.`;
  if (ready.tool === "docx-pdf") return `${ready.paragraphs.length} paragraphs and ${ready.images.length} pictures ready.`;
  return `${ready.sheets.length} worksheets ready.`;
}

async function extractPdf(bytes: Uint8Array, range: string, pageCount: number): Promise<{ hits: TextHit[]; pages: string[][]; short: boolean }> {
  const indexes = range.trim() ? [...new Set(parseRanges(range, pageCount).flat())] : Array.from({ length: pageCount }, (_, index) => index);
  const pdfjs = await loadPdfjs();
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  copy.set(bytes);
  const doc = await pdfjs.getDocument({ data: copy }).promise;
  const hits: TextHit[] = [];
  const pages: string[][] = [];
  try {
    for (const index of indexes) {
      const page = await doc.getPage(index + 1);
      const content = await page.getTextContent();
      const lines: string[] = [];
      content.items.forEach((item) => {
        if (!("str" in item) || !item.str) return;
        const x = item.transform?.[4] ?? 0;
        const y = item.transform?.[5] ?? 0;
        hits.push({ str: item.str, x, y });
        lines.push(item.str);
      });
      pages.push(lines);
      page.cleanup();
    }
  } finally {
    await (doc as { destroy?: () => Promise<void> }).destroy?.();
  }
  const chars = hits.reduce((sum, hit) => sum + hit.str.trim().length, 0);
  return { hits, pages, short: chars < 20 };
}
