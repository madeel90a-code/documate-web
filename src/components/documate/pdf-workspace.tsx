import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Eye, EyeOff } from "lucide-react";
import { loadPdfBytes, pageId, savePdf } from "./scan-engine";
import { StorageError } from "./phase5-ops";
import { compressLabel, compressPdf, type CompressLevel } from "./pdf-compress";
import {
  PdfToolError,
  formatBytes,
  hasSignature,
  inspectPdf,
  isPdf,
  mergePdfs,
  pageAngles,
  parseRanges,
  protectPdf,
  readDetails,
  reorderPdf,
  rotatePdf,
  splitPdf,
  stemOf,
  uniquePdfName,
  unlockPdf,
  watermarkPdf,
  type Anchor,
} from "./pdf-ops";
import { CopyButton, DetailList } from "./pdf-viewer";
import { loadPdfjs } from "./pdfjs-client";

export type LibraryFile = {
  id: string;
  displayName: string;
  sizeBytes: number;
  sourceOperation: string;
  kind: "pdf" | "image" | "zip" | "text" | "docx" | "xlsx";
  stored?: boolean;
};

export type PdfToolId =
  | "merge"
  | "split"
  | "compress"
  | "rotate"
  | "reorder"
  | "watermark"
  | "protect"
  | "unlock"
  | "details"
  | "viewer";

const TITLES: Record<PdfToolId, string> = {
  merge: "Merge",
  split: "Split",
  compress: "Compress",
  rotate: "Rotate Pages",
  reorder: "Reorder Pages",
  watermark: "Watermark",
  protect: "Protect",
  unlock: "Unlock",
  details: "Details/Metadata",
  viewer: "PDF Viewer",
};

export function pdfToolFromLabel(label: string): PdfToolId | null {
  const entry = (Object.entries(TITLES) as [PdfToolId, string][]).find(([, title]) => title === label);
  return entry?.[0] ?? null;
}

const ANCHORS: { id: Anchor; label: string }[] = [
  { id: "tl", label: "Top left" },
  { id: "tc", label: "Top center" },
  { id: "tr", label: "Top right" },
  { id: "ml", label: "Middle left" },
  { id: "mc", label: "Center" },
  { id: "mr", label: "Middle right" },
  { id: "bl", label: "Bottom left" },
  { id: "bc", label: "Bottom center" },
  { id: "br", label: "Bottom right" },
];

const COLORS = ["#063326", "#087B57", "#9B2C2C", "#1E3A5F"];

type Source = {
  key: string;
  name: string;
  bytes: Uint8Array;
  pages: number;
  encrypted: boolean;
  mixed: boolean;
  width: number;
  height: number;
};

function suggestedName(tool: PdfToolId, source?: Source): string {
  if (!source) return tool === "merge" ? "Merged.pdf" : "Document.pdf";
  const stem = stemOf(source.name);
  const named = {
    split: stem,
    compress: `${stem}_compressed`,
    rotate: `${stem}_rotated`,
    reorder: `${stem}_reordered`,
    watermark: `${stem}_watermarked`,
    protect: `${stem}_protected`,
    unlock: `${stem}_unlocked`,
    details: stem,
    viewer: stem,
    merge: "Merged",
  }[tool];
  return `${named}.pdf`;
}

export function PdfWorkspace({
  tool,
  files,
  existingNames,
  onClose,
  onSaved,
  onOpen,
}: {
  tool: PdfToolId;
  files: LibraryFile[];
  existingNames: string[];
  onClose: () => void;
  onSaved: (files: LibraryFile[]) => void;
  onOpen: (file: LibraryFile) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [sources, setSources] = useState<Source[]>([]);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [success, setSuccess] = useState<LibraryFile[] | null>(null);
  const [fileName, setFileName] = useState(suggestedName(tool));
  const [splitMode, setSplitMode] = useState<"ranges" | "selected" | "every">("ranges");
  const [rangeText, setRangeText] = useState("");
  const [pickedPages, setPickedPages] = useState<number[]>([]);
  const [level, setLevel] = useState<CompressLevel>("medium");
  const [confirmGrow, setConfirmGrow] = useState<Uint8Array | null>(null);
  const [angles, setAngles] = useState<number[]>([]);
  const [originalAngles, setOriginalAngles] = useState<number[]>([]);
  const [selectedPages, setSelectedPages] = useState<number[]>([]);
  const [order, setOrder] = useState<number[]>([]);
  const [thumbs, setThumbs] = useState<string[]>([]);
  const [markText, setMarkText] = useState("CONFIDENTIAL");
  const [markColor, setMarkColor] = useState("#063326");
  const [fontSize, setFontSize] = useState(28);
  const [opacity, setOpacity] = useState(35);
  const [angle, setAngle] = useState(0);
  const [anchor, setAnchor] = useState<Anchor>("mc");
  const [tile, setTile] = useState(false);
  const [allPages, setAllPages] = useState(true);
  const [markRange, setMarkRange] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [details, setDetails] = useState<Awaited<ReturnType<typeof readDetails>> | null>(null);
  const drag = useRef<number | null>(null);
  const single = sources[0] ?? null;
  const stored = files.filter((file) => file.kind === "pdf" && file.stored);

  useEffect(() => {
    const source = sources.length === 1 ? sources[0] : null;
    setFileName(suggestedName(tool, source ?? undefined));
    if (!source || source.encrypted || (tool !== "rotate" && tool !== "reorder" && tool !== "split")) {
      setThumbs([]);
      if (!source || source.encrypted) {
        setAngles([]);
        setOriginalAngles([]);
        setOrder([]);
      }
      return;
    }
    let cancel = false;
    const created: string[] = [];
    (async () => {
      if (tool === "rotate") {
        const next = await pageAngles(source.bytes);
        if (!cancel) {
          setAngles(next);
          setOriginalAngles(next);
          setSelectedPages(next.map((_, index) => index));
        }
      }
      if (tool === "reorder" || tool === "split") {
        if (!cancel) setOrder(Array.from({ length: source.pages }, (_, index) => index));
      }
      const pdfjs = await loadPdfjs();
      const task = pdfjs.getDocument({ data: source.bytes.slice(0), verbosity: 0 });
      const pdf = await task.promise;
      const urls: string[] = [];
      for (let number = 1; number <= pdf.numPages; number += 1) {
        if (cancel) break;
        const page = await pdf.getPage(number);
        const viewport = page.getViewport({ scale: 0.18 });
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(viewport.width));
        canvas.height = Math.max(1, Math.round(viewport.height));
        const context = canvas.getContext("2d");
        if (!context) continue;
        await page.render({ canvasContext: context, canvas, viewport }).promise;
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.72));
        if (!blob) continue;
        const url = URL.createObjectURL(blob);
        created.push(url);
        urls.push(url);
      }
      await task.destroy();
      if (!cancel) setThumbs(urls);
    })().catch((caught) => {
      if (!cancel) setError(caught instanceof PdfToolError ? caught.message : "This PDF could not be prepared.");
    });
    return () => {
      cancel = true;
      created.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [sources, tool]);

  useEffect(() => {
    if (tool !== "watermark" || !single || single.encrypted) {
      setNote(null);
      return;
    }
    setNote(
      hasSignature(single.bytes)
        ? "This PDF contains a digital signature. A watermark creates a new file and can invalidate that signature."
        : null,
    );
  }, [single, tool]);

  async function addFiles(list: FileList | null) {
    if (!list?.length) return;
    setError(null);
    const incoming: Source[] = [];
    for (const file of Array.from(list)) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (!isPdf(bytes)) {
        setError("This file is not a valid PDF. The original was not changed.");
        continue;
      }
      const info = await inspectPdf(bytes).catch((caught: unknown) => {
        setError(caught instanceof PdfToolError ? caught.message : "This file is not a valid PDF. The original was not changed.");
        return null;
      });
      if (!info) continue;
      incoming.push({
        key: `upload:${file.name}:${file.size}:${incoming.length}:${sources.length}`,
        name: file.name,
        bytes,
        pages: info.pageCount,
        encrypted: info.encrypted,
        mixed: info.mixedSizes,
        width: info.width,
        height: info.height,
      });
    }
    setSources((current) => (tool === "merge" ? [...current, ...incoming] : incoming.slice(0, 1)));
    setSuccess(null);
    setDetails(null);
    if (inputRef.current) inputRef.current.value = "";
  }

  async function addStored(file: LibraryFile) {
    setError(null);
    const bytes = await loadPdfBytes(file.id);
    if (!bytes) {
      setError("This copy is only an index entry. Choose a saved scan or a PDF from this device.");
      return;
    }
    const info = await inspectPdf(bytes);
    const source: Source = {
      key: file.id,
      name: file.displayName,
      bytes,
      pages: info.pageCount,
      encrypted: info.encrypted,
      mixed: info.mixedSizes,
      width: info.width,
      height: info.height,
    };
    setSources((current) => (tool === "merge" ? [...current, source] : [source]));
    setSuccess(null);
    setDetails(null);
  }

  async function commit(outputs: { name: string; bytes: Uint8Array; operation: string }[]) {
    const taken = [...existingNames];
    const created: LibraryFile[] = [];
    for (const output of outputs) {
      if (!isPdf(output.bytes) || output.bytes.byteLength < 5) {
        throw new PdfToolError("The new PDF could not be verified. Nothing was saved.");
      }
      const displayName = uniquePdfName(output.name, taken);
      taken.push(displayName);
      const id = pageId();
      await savePdf(id, output.bytes);
      created.push({
        id,
        displayName,
        sizeBytes: output.bytes.byteLength,
        sourceOperation: output.operation,
        kind: "pdf",
        stored: true,
      });
    }
    onSaved(created);
    setSuccess(created);
  }

  async function run(task: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      await task();
    } catch (caught) {
      setError(
        caught instanceof PdfToolError || caught instanceof StorageError
          ? caught.message
          : "The PDF could not be saved. The original was not changed.",
      );
    } finally {
      setBusy(false);
      setStatus(null);
    }
  }

  function requirePlain(): Source {
    if (!single) throw new PdfToolError("Choose a PDF first.");
    if (single.encrypted) {
      throw new PdfToolError("This PDF is password protected. Unlock it first. The original file was not changed.");
    }
    return single;
  }

  function named(fallback: string): string {
    return fileName.trim() || fallback;
  }

  function moveSource(index: number, direction: -1 | 1) {
    setSources((current) => {
      const target = index + direction;
      if (target < 0 || target >= current.length) return current;
      const next = current.slice();
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item);
      return next;
    });
  }

  const duplicateKeys = sources.filter((source, index) => sources.findIndex((item) => item.key === source.key) !== index);
  const mixedSizes = new Set(sources.map((source) => (source.mixed ? "mixed" : `${Math.round(source.width)}x${Math.round(source.height)}`))).size > 1;

  return (
    <section className="dm-work">
      <div className="dm-appbar dm-appbar-back">
        <button type="button" className="dm-icon-btn" onClick={onClose} aria-label="Back">
          <ArrowLeft />
        </button>
        <h1>{TITLES[tool]}</h1>
      </div>
      <div className="dm-work-body">
        <input
          id="pdf-tool-file"
          ref={inputRef}
          className="dm-file-input"
          type="file"
          accept="application/pdf,.pdf"
          multiple={tool === "merge"}
          onChange={(event) => void addFiles(event.target.files)}
        />
        <button type="button" className="dm-btn dm-btn-ghost" onClick={() => inputRef.current?.click()}>
          {tool === "merge" ? "Add PDFs" : "Choose PDF"}
        </button>
        {stored.length ? (
          <div className="dm-chip-row">
            {stored.map((file) => (
              <button key={file.id} type="button" onClick={() => void addStored(file)}>
                {file.displayName}
              </button>
            ))}
          </div>
        ) : (
          <p className="dm-note">Saved scans appear here. Sample names are index entries only.</p>
        )}
        {sources.map((source, index) => (
          <div key={`${source.key}-${index}`} className="dm-source">
            <strong>{source.name}</strong>
            <small>
              {source.encrypted ? "Password protected" : `${source.pages} page${source.pages === 1 ? "" : "s"}`}
              {duplicateKeys.some((item) => item.key === source.key) ? " · Duplicate" : ""}
            </small>
            <button type="button" onClick={() => setSources((current) => current.filter((_, item) => item !== index))}>
              Remove
            </button>
            {tool === "merge" ? (
              <span className="dm-source-move">
                <button type="button" disabled={index === 0} onClick={() => moveSource(index, -1)} aria-label="Move earlier">
                  Earlier
                </button>
                <button type="button" disabled={index === sources.length - 1} onClick={() => moveSource(index, 1)} aria-label="Move later">
                  Later
                </button>
              </span>
            ) : null}
          </div>
        ))}
        {tool === "merge" && mixedSizes ? (
          <p className="dm-banner">These PDFs use different page sizes. They will be merged as they are. The original files are not changed.</p>
        ) : null}
        {note ? <p className="dm-banner">{note}</p> : null}
        {error ? <p className="dm-scan-error dm-scan-error-dark">{error}</p> : null}
        {status ? <p className="dm-note">{status}</p> : null}
        {success ? (
          <div className="dm-success">
            <h2>Saved</h2>
            {success.map((file) => (
              <p key={file.id}>
                {file.displayName}
                <small>{formatBytes(file.sizeBytes)} · original unchanged</small>
              </p>
            ))}
            <div className="dm-dialog-actions">
              {success.length === 1 ? (
                <button type="button" className="dm-btn" onClick={() => onOpen(success[0])}>
                  Open
                </button>
              ) : null}
              <button type="button" className="dm-text-btn" onClick={onClose}>
                Done
              </button>
            </div>
          </div>
        ) : null}
        {tool !== "details" && tool !== "viewer" ? (
          <label className="dm-name">
            File name
            <input value={fileName} onChange={(event) => setFileName(event.target.value)} />
          </label>
        ) : null}

        {tool === "merge" ? (
          <button
            type="button"
            className="dm-btn"
            disabled={busy || sources.length < 2}
            onClick={() =>
              void run(async () => {
                if (sources.some((source) => source.encrypted)) {
                  throw new PdfToolError("A selected PDF is password protected. Unlock it first. Nothing was merged.");
                }
                setStatus("Merging…");
                const bytes = await mergePdfs(sources.map((source) => source.bytes));
                await commit([{ name: named("Merged.pdf"), bytes, operation: "Merge" }]);
              })
            }
          >
            {busy ? "Merging…" : "Merge PDF"}
          </button>
        ) : null}

        {tool === "split" && single && !single.encrypted ? (
          <SplitPanel
            mode={splitMode}
            onMode={setSplitMode}
            rangeText={rangeText}
            onRange={setRangeText}
            pages={single.pages}
            picked={pickedPages}
            onPicked={setPickedPages}
            thumbs={thumbs}
          />
        ) : null}
        {tool === "split" ? (
          <button
            type="button"
            className="dm-btn"
            disabled={busy || !single}
            onClick={() =>
              void run(async () => {
                const source = requirePlain();
                const groups = splitGroups(splitMode, source.pages, rangeText, pickedPages);
                setStatus("Splitting…");
                const outputs = await splitPdf(source.bytes, groups);
                const stem = stemOf(named(`${stemOf(source.name)}.pdf`));
                await commit(
                  outputs.map((bytes, index) => ({
                    name: outputs.length === 1 ? `${stem}.pdf` : `${stem}_part${index + 1}.pdf`,
                    bytes,
                    operation: "Split",
                  })),
                );
              })
            }
          >
            {busy ? "Splitting…" : "Split & Save All"}
          </button>
        ) : null}

        {tool === "compress" && single ? (
          <div className="dm-choice-list" role="group" aria-label="Compression">
            {(["low", "medium", "high"] as const).map((item) => (
              <button key={item} type="button" className="dm-choice" aria-pressed={level === item} onClick={() => setLevel(item)}>
                {compressLabel(item)}
              </button>
            ))}
          </div>
        ) : null}
        {tool === "compress" ? (
          <button
            type="button"
            className="dm-btn"
            disabled={busy || !single}
            onClick={() =>
              void run(async () => {
                const source = requirePlain();
                const result = await compressPdf(source.bytes, level, (done, total) => setStatus(`Page ${done} of ${total}`));
                if (result.grew) {
                  setConfirmGrow(result.bytes);
                  return;
                }
                await commit([{ name: named(`${stemOf(source.name)}_compressed.pdf`), bytes: result.bytes, operation: "Compress" }]);
              })
            }
          >
            {busy ? "Compressing…" : "Save copy"}
          </button>
        ) : null}

        {tool === "rotate" && single && !single.encrypted ? (
          <RotatePanel
            thumbs={thumbs}
            angles={angles}
            original={originalAngles}
            selected={selectedPages}
            onToggle={(index) =>
              setSelectedPages((current) => (current.includes(index) ? current.filter((item) => item !== index) : [...current, index]))
            }
            onSelectAll={() => setSelectedPages(angles.map((_, index) => index))}
            onClear={() => setSelectedPages([])}
            onTurn={(delta) => {
              if (!selectedPages.length) {
                setError("Select at least one page.");
                return;
              }
              setError(null);
              setAngles((current) => current.map((value, index) => (selectedPages.includes(index) ? (value + delta + 360) % 360 : value)));
            }}
            onReset={() => setAngles(originalAngles.slice())}
          />
        ) : null}
        {tool === "rotate" ? (
          <button
            type="button"
            className="dm-btn"
            disabled={busy || !single}
            onClick={() =>
              void run(async () => {
                const source = requirePlain();
                if (angles.every((value, index) => value === originalAngles[index])) {
                  throw new PdfToolError("Turn at least one page before saving.");
                }
                const bytes = await rotatePdf(source.bytes, angles);
                await commit([{ name: named(`${stemOf(source.name)}_rotated.pdf`), bytes, operation: "Rotate" }]);
              })
            }
          >
            {busy ? "Saving…" : "Save rotated copy"}
          </button>
        ) : null}

        {tool === "reorder" && single && !single.encrypted ? (
          <ReorderPanel order={order} thumbs={thumbs} drag={drag} onOrder={setOrder} onDelete={(index) => {
            if (order.length < 2) {
              setError("Minimum 1 page required.");
              return;
            }
            setError(null);
            setOrder((current) => current.filter((_, item) => item !== index));
          }} />
        ) : null}
        {tool === "reorder" ? (
          <button
            type="button"
            className="dm-btn"
            disabled={busy || !single}
            onClick={() =>
              void run(async () => {
                const source = requirePlain();
                const bytes = await reorderPdf(source.bytes, order);
                await commit([{ name: named(`${stemOf(source.name)}_reordered.pdf`), bytes, operation: "Reorder" }]);
              })
            }
          >
            {busy ? "Saving…" : "Save order"}
          </button>
        ) : null}

        {tool === "watermark" && single ? (
          <WatermarkFields
            text={markText}
            onText={setMarkText}
            fontSize={fontSize}
            onFontSize={setFontSize}
            opacity={opacity}
            onOpacity={setOpacity}
            angle={angle}
            onAngle={setAngle}
            anchor={anchor}
            onAnchor={setAnchor}
            tile={tile}
            onTile={setTile}
            color={markColor}
            onColor={setMarkColor}
            allPages={allPages}
            onAllPages={setAllPages}
            rangeText={markRange}
            onRange={setMarkRange}
          />
        ) : null}
        {tool === "watermark" ? (
          <button
            type="button"
            className="dm-btn"
            disabled={busy || !single}
            onClick={() =>
              void run(async () => {
                const source = requirePlain();
                const indexes = allPages
                  ? Array.from({ length: source.pages }, (_, index) => index)
                  : parseRanges(markRange, source.pages).flat();
                const bytes = await watermarkPdf(source.bytes, {
                  text: markText,
                  fontSize,
                  color: markColor,
                  opacity: opacity / 100,
                  angle: tile ? angle || 35 : angle,
                  anchor,
                  tile,
                  indexes,
                });
                await commit([{ name: named(`${stemOf(source.name)}_watermarked.pdf`), bytes, operation: "Watermark" }]);
              })
            }
          >
            {busy ? "Saving…" : "Save watermarked copy"}
          </button>
        ) : null}

        {tool === "protect" || tool === "unlock" || (tool === "details" && single?.encrypted) ? (
          <SecretFields
            unlock={tool !== "protect"}
            password={password}
            confirm={confirm}
            show={showSecret}
            onPassword={setPassword}
            onConfirm={setConfirm}
            onShow={setShowSecret}
          />
        ) : null}
        {tool === "protect" ? (
          <button
            type="button"
            className="dm-btn"
            disabled={busy || !single}
            onClick={() =>
              void run(async () => {
                const source = requirePlain();
                if (password.length < 4) throw new PdfToolError("Password must be at least 4 characters.");
                if (password !== confirm) throw new PdfToolError("Password and confirmation do not match.");
                const secret = password;
                setPassword("");
                setConfirm("");
                const bytes = await protectPdf(source.bytes, secret);
                await commit([{ name: named(`${stemOf(source.name)}_protected.pdf`), bytes, operation: "Protect" }]);
              })
            }
          >
            {busy ? "Protecting…" : "Protect & Save"}
          </button>
        ) : null}
        {tool === "unlock" ? (
          <button
            type="button"
            className="dm-btn"
            disabled={busy || !single}
            onClick={() =>
              void run(async () => {
                if (!single) throw new PdfToolError("Choose a PDF first.");
                const secret = password;
                setPassword("");
                const bytes = await unlockPdf(single.bytes, secret);
                await commit([{ name: named(`${stemOf(single.name)}_unlocked.pdf`), bytes, operation: "Unlock" }]);
              })
            }
          >
            {busy ? "Unlocking…" : "Unlock & Save"}
          </button>
        ) : null}

        {tool === "details" && details ? <DetailList rows={details} /> : null}
        {tool === "details" && details ? <CopyButton rows={details} /> : null}
        {tool === "details" ? (
          <button
            type="button"
            className="dm-btn"
            disabled={busy || !single}
            onClick={() =>
              void run(async () => {
                if (!single) throw new PdfToolError("Choose a PDF first.");
                const secret = password;
                setPassword("");
                setDetails(await readDetails(single.bytes, single.name, single.encrypted ? secret : undefined));
              })
            }
          >
            {single?.encrypted ? "Open details" : "Show details"}
          </button>
        ) : null}
        {tool === "viewer" ? (
          <button
            type="button"
            className="dm-btn"
            disabled={!single}
            onClick={() => {
              if (!single) return;
              const saved = stored.find((file) => file.id === single.key);
              if (saved) {
                onOpen(saved);
                return;
              }
              void run(async () => {
                await commit([{ name: named(single.name), bytes: single.bytes, operation: "Import" }]);
              });
            }}
          >
            Open PDF
          </button>
        ) : null}
      </div>
      {confirmGrow ? (
        <div className="dm-sheet" role="presentation">
          <div className="dm-dialog" role="dialog" aria-modal="true" aria-labelledby="dm-grow-title">
            <h2 id="dm-grow-title">File is not smaller</h2>
            <p>
              The compressed copy is {formatBytes(confirmGrow.byteLength)}, which is not smaller than the original. Save it anyway? The
              original stays unchanged.
            </p>
            <div className="dm-dialog-actions">
              <button type="button" className="dm-text-btn" onClick={() => setConfirmGrow(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="dm-btn"
                onClick={() =>
                  void run(async () => {
                    const bytes = confirmGrow;
                    setConfirmGrow(null);
                    const source = requirePlain();
                    await commit([{ name: named(`${stemOf(source.name)}_compressed.pdf`), bytes, operation: "Compress" }]);
                  })
                }
              >
                Save anyway
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}

function splitGroups(mode: "ranges" | "selected" | "every", pages: number, rangeText: string, picked: number[]): number[][] {
  if (mode === "every") return Array.from({ length: pages }, (_, index) => [index]);
  if (mode === "selected") {
    const indexes = [...picked].sort((a, b) => a - b);
    if (!indexes.length) throw new PdfToolError("Select at least one page.");
    return indexes.map((index) => [index]);
  }
  return parseRanges(rangeText, pages);
}

function SplitPanel({
  mode,
  onMode,
  rangeText,
  onRange,
  pages,
  picked,
  onPicked,
  thumbs,
}: {
  mode: "ranges" | "selected" | "every";
  onMode: (mode: "ranges" | "selected" | "every") => void;
  rangeText: string;
  onRange: (value: string) => void;
  pages: number;
  picked: number[];
  onPicked: (pages: number[]) => void;
  thumbs: string[];
}) {
  return (
    <div className="dm-block">
      <div className="dm-seg" role="group" aria-label="Split mode">
        {(
          [
            ["ranges", "Ranges"],
            ["selected", "Selected"],
            ["every", "Every page"],
          ] as const
        ).map(([id, label]) => (
          <button key={id} type="button" aria-pressed={mode === id} onClick={() => onMode(id)}>
            {label}
          </button>
        ))}
      </div>
      {mode === "ranges" ? (
        <label className="dm-name">
          Page ranges
          <input value={rangeText} placeholder="1-3, 5, 3-5" onChange={(event) => onRange(event.target.value)} />
        </label>
      ) : null}
      {mode === "selected" ? (
        <div className="dm-thumbs">
          {Array.from({ length: pages }, (_, index) => (
            <button
              key={index}
              type="button"
              className={picked.includes(index) ? "dm-thumb dm-thumb-on" : "dm-thumb"}
              aria-pressed={picked.includes(index)}
              onClick={() => onPicked(picked.includes(index) ? picked.filter((item) => item !== index) : [...picked, index])}
            >
              {thumbs[index] ? <img src={thumbs[index]} alt="" /> : <span className="dm-thumb-wait" />}
              <span>{index + 1}</span>
            </button>
          ))}
        </div>
      ) : null}
      {mode === "every" ? <p className="dm-note">Each page is saved as its own new PDF. The original is not changed.</p> : null}
    </div>
  );
}

function RotatePanel({
  thumbs,
  angles,
  original,
  selected,
  onToggle,
  onSelectAll,
  onClear,
  onTurn,
  onReset,
}: {
  thumbs: string[];
  angles: number[];
  original: number[];
  selected: number[];
  onToggle: (index: number) => void;
  onSelectAll: () => void;
  onClear: () => void;
  onTurn: (delta: number) => void;
  onReset: () => void;
}) {
  return (
    <div className="dm-block">
      <div className="dm-thumbs">
        {angles.map((value, index) => (
          <button
            key={index}
            type="button"
            className={selected.includes(index) ? "dm-thumb dm-thumb-on" : "dm-thumb"}
            aria-pressed={selected.includes(index)}
            onClick={() => onToggle(index)}
          >
            {thumbs[index] ? (
              <img src={thumbs[index]} alt="" style={{ transform: `rotate(${(value - original[index] + 360) % 360}deg)` }} />
            ) : (
              <span className="dm-thumb-wait" />
            )}
            <span>{index + 1}</span>
          </button>
        ))}
      </div>
      <div className="dm-page-actions">
        <button type="button" onClick={onSelectAll}>Select all</button>
        <button type="button" onClick={onClear}>Clear</button>
        <button type="button" onClick={() => onTurn(90)} aria-label="Rotate selected pages 90 degrees clockwise">
          90° CW
        </button>
        <button type="button" onClick={() => onTurn(270)} aria-label="Rotate selected pages 90 degrees counterclockwise">
          90° CCW
        </button>
        <button type="button" onClick={() => onTurn(180)}>180°</button>
        <button type="button" onClick={onReset}>Reset</button>
      </div>
    </div>
  );
}

function ReorderPanel({
  order,
  thumbs,
  drag,
  onOrder,
  onDelete,
}: {
  order: number[];
  thumbs: string[];
  drag: { current: number | null };
  onOrder: (order: number[]) => void;
  onDelete: (index: number) => void;
}) {
  function move(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (target < 0 || target >= order.length) return;
    const next = order.slice();
    const [item] = next.splice(index, 1);
    next.splice(target, 0, item);
    onOrder(next);
  }
  return (
    <div className="dm-thumbs">
      {order.map((page, index) => (
        <div
          key={`${page}-${index}`}
          className="dm-thumb dm-thumb-on"
          draggable
          onDragStart={() => {
            drag.current = index;
          }}
          onDragOver={(event) => event.preventDefault()}
          onDrop={() => {
            const from = drag.current;
            drag.current = null;
            if (from == null || from === index) return;
            const next = order.slice();
            const [item] = next.splice(from, 1);
            next.splice(index, 0, item);
            onOrder(next);
          }}
        >
          {thumbs[page] ? <img src={thumbs[page]} alt="" /> : <span className="dm-thumb-wait" />}
          <span>{page + 1}</span>
          <span className="dm-thumb-actions">
            <button type="button" onClick={() => move(index, -1)} aria-label="Move earlier">
              Earlier
            </button>
            <button type="button" onClick={() => move(index, 1)} aria-label="Move later">
              Later
            </button>
            <button type="button" onClick={() => onDelete(index)} aria-label={`Delete page ${page + 1}`}>
              Delete
            </button>
          </span>
        </div>
      ))}
    </div>
  );
}

function WatermarkFields(props: {
  text: string;
  onText: (value: string) => void;
  fontSize: number;
  onFontSize: (value: number) => void;
  opacity: number;
  onOpacity: (value: number) => void;
  angle: number;
  onAngle: (value: number) => void;
  anchor: Anchor;
  onAnchor: (value: Anchor) => void;
  tile: boolean;
  onTile: (value: boolean) => void;
  color: string;
  onColor: (value: string) => void;
  allPages: boolean;
  onAllPages: (value: boolean) => void;
  rangeText: string;
  onRange: (value: string) => void;
}) {
  return (
    <div className="dm-block">
      <label className="dm-name">
        Watermark text
        <input value={props.text} maxLength={120} onChange={(event) => props.onText(event.target.value)} />
      </label>
      <label className="dm-name">
        Font size
        <input type="number" min={8} max={96} value={props.fontSize} onChange={(event) => props.onFontSize(Number(event.target.value) || 28)} />
      </label>
      <label className="dm-name">
        Opacity {props.opacity}%
        <input type="range" min={10} max={100} value={props.opacity} onChange={(event) => props.onOpacity(Number(event.target.value))} />
      </label>
      <label className="dm-name">
        Angle
        <input type="number" min={-90} max={90} value={props.angle} onChange={(event) => props.onAngle(Number(event.target.value) || 0)} />
      </label>
      <div className="dm-grid9" role="group" aria-label="Position">
        {ANCHORS.map((item) => (
          <button key={item.id} type="button" aria-pressed={props.anchor === item.id} aria-label={item.label} onClick={() => props.onAnchor(item.id)} />
        ))}
      </div>
      <div className="dm-swatches" role="group" aria-label="Color">
        {COLORS.map((item) => (
          <button
            key={item}
            type="button"
            className="dm-swatch"
            style={{ background: item }}
            aria-label={item}
            aria-pressed={props.color === item}
            onClick={() => props.onColor(item)}
          />
        ))}
      </div>
      <button type="button" className="dm-choice" aria-pressed={props.tile} onClick={() => props.onTile(!props.tile)}>
        Diagonal tile
      </button>
      <div className="dm-seg" role="group" aria-label="Pages">
        <button type="button" aria-pressed={props.allPages} onClick={() => props.onAllPages(true)}>
          All pages
        </button>
        <button type="button" aria-pressed={!props.allPages} onClick={() => props.onAllPages(false)}>
          Custom range
        </button>
      </div>
      {props.allPages ? null : (
        <label className="dm-name">
          Pages
          <input value={props.rangeText} placeholder="1-2, 4" onChange={(event) => props.onRange(event.target.value)} />
        </label>
      )}
    </div>
  );
}

function SecretFields({
  unlock,
  password,
  confirm,
  show,
  onPassword,
  onConfirm,
  onShow,
}: {
  unlock: boolean;
  password: string;
  confirm: string;
  show: boolean;
  onPassword: (value: string) => void;
  onConfirm: (value: string) => void;
  onShow: (value: boolean) => void;
}) {
  return (
    <div className="dm-block">
      <label className="dm-name">
        {unlock ? "Current password" : "Password"}
        <span className="dm-secret">
          <input type={show ? "text" : "password"} autoComplete="off" value={password} onChange={(event) => onPassword(event.target.value)} />
          <button type="button" onClick={() => onShow(!show)} aria-label={show ? "Hide password" : "Show password"}>
            {show ? <EyeOff size={18} /> : <Eye size={18} />}
          </button>
        </span>
      </label>
      {unlock ? null : (
        <label className="dm-name">
          Confirm password
          <input type={show ? "text" : "password"} autoComplete="off" value={confirm} onChange={(event) => onConfirm(event.target.value)} />
        </label>
      )}
      {unlock ? (
        <p className="dm-note">Wrong passwords can be tried again. There is no bypass, and the original file is not changed.</p>
      ) : (
        <p className="dm-note">At least 4 characters. AES-256. The password is not stored.</p>
      )}
    </div>
  );
}
