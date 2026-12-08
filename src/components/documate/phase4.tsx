import { useEffect, useRef, useState } from "react";
import { ArrowLeft } from "lucide-react";
import QRCode from "qrcode";
import { loadPdfjs } from "./pdfjs-client";
import { saveBytes, savePdf } from "./scan-engine";
import {
  createZip,
  extractZip,
  hasUrduScript,
  imagesToPdf,
  kindFromName,
  loadDrafts,
  loadNotes,
  markOcrModel,
  noteTitle,
  ocrModelReady,
  parseQr,
  readUtf8File,
  saveDrafts,
  saveNotes,
  sniffImage,
  storeOutput,
  textToPdf,
  uniqueName,
  type Note,
  type OcrLang,
  type PageOrientation,
  type PageSizeName,
  type QrPayload,
  type SavedFile,
} from "./phase4-ops";

export type Phase4Id = "image-pdf" | "text-pdf" | "qr" | "zip" | "notes" | "ocr";

export function phase4FromLabel(label: string): Phase4Id | null {
  if (label === "Image → PDF") return "image-pdf";
  if (label === "Text → PDF") return "text-pdf";
  if (label === "QR Scanner") return "qr";
  if (label === "Safe ZIP") return "zip";
  if (label === "Notes") return "notes";
  if (label === "OCR") return "ocr";
  return null;
}

type LibraryFile = {
  id: string;
  displayName: string;
  sizeBytes: number;
  sourceOperation: string;
  kind: SavedFile["kind"];
  stored?: boolean;
};

const TITLES: Record<Phase4Id, string> = {
  "image-pdf": "Image → PDF",
  "text-pdf": "Text → PDF",
  qr: "QR Scanner",
  zip: "Safe ZIP",
  notes: "Notes",
  ocr: "OCR",
};

export function Phase4Screen({
  tool,
  existing,
  noteId,
  onClose,
  onSaved,
  onOpen,
  onNotes,
}: {
  tool: Phase4Id;
  existing: LibraryFile[];
  noteId?: string | null;
  onClose: () => void;
  onSaved: (files: SavedFile[], replaced?: LibraryFile[]) => void;
  onOpen: (file: SavedFile) => void;
  onNotes: (notes: Note[]) => void;
}) {
  return (
    <section className="dm-work">
      <div className="dm-appbar dm-appbar-back">
        <button type="button" className="dm-icon-btn" onClick={onClose} aria-label="Back">
          <ArrowLeft />
        </button>
        <h1>{TITLES[tool]}</h1>
      </div>
      {tool === "image-pdf" ? <ImagePdf existing={existing} onSaved={onSaved} onOpen={onOpen} /> : null}
      {tool === "text-pdf" ? <TextPdf existing={existing} onSaved={onSaved} onOpen={onOpen} /> : null}
      {tool === "qr" ? <QrTool existing={existing} onSaved={onSaved} /> : null}
      {tool === "zip" ? <ZipTool existing={existing} onSaved={onSaved} /> : null}
      {tool === "notes" ? <NotesTool noteId={noteId} onNotes={onNotes} /> : null}
      {tool === "ocr" ? <OcrTool existing={existing} onSaved={onSaved} /> : null}
    </section>
  );
}

function namesOf(existing: LibraryFile[]): string[] {
  return existing.map((file) => file.displayName);
}

function ImagePdf({
  existing,
  onSaved,
  onOpen,
}: {
  existing: LibraryFile[];
  onSaved: (files: SavedFile[]) => void;
  onOpen: (file: SavedFile) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [pages, setPages] = useState<{ name: string; bytes: Uint8Array }[]>([]);
  const [size, setSize] = useState<PageSizeName>("a4");
  const [orientation, setOrientation] = useState<PageOrientation>("portrait");
  const [margin, setMargin] = useState(18);
  const [fileName, setFileName] = useState("Images.pdf");
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<SavedFile | null>(null);

  useEffect(() => () => {
    if (preview) URL.revokeObjectURL(preview);
  }, [preview]);

  async function addFiles(list: FileList | null) {
    if (!list) return;
    const next = [...pages];
    let rejected = false;
    for (const file of Array.from(list)) {
      if (next.length >= 30) break;
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (!sniffImage(bytes)) {
        rejected = true;
        continue;
      }
      next.push({ name: file.name, bytes });
    }
    setPages(next);
    setSaved(null);
    setError(rejected ? "Only JPEG and PNG images were kept. The original files were not changed." : null);
  }

  function move(index: number, step: number) {
    const target = index + step;
    if (target < 0 || target >= pages.length) return;
    const next = [...pages];
    const [item] = next.splice(index, 1);
    next.splice(target, 0, item);
    setPages(next);
  }

  async function build() {
    setBusy(true);
    setError(null);
    try {
      const bytes = await imagesToPdf(
        pages.map((page) => page.bytes),
        { size, orientation, margin },
      );
      if (preview) URL.revokeObjectURL(preview);
      const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
      copy.set(bytes);
      const url = URL.createObjectURL(new Blob([copy], { type: "application/pdf" }));
      setPreview(url);
      const name = uniqueName(fileName, ".pdf", namesOf(existing));
      const stored = await storeOutput(bytes, name, "Image → PDF", "pdf");
      setSaved(stored);
      onSaved([stored]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not create the PDF.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="dm-work-body">
      <input ref={inputRef} type="file" accept="image/jpeg,image/png,.jpg,.jpeg,.png" multiple hidden onChange={(event) => void addFiles(event.target.files)} />
      <button type="button" className="dm-btn dm-btn-ghost" onClick={() => inputRef.current?.click()}>
        Add JPEG or PNG
      </button>
      {pages.map((page, index) => (
        <div key={`${page.name}-${index}`} className="dm-file">
          <span>
            <strong>{page.name}</strong>
            <small>Page {index + 1}</small>
          </span>
          <span className="dm-page-actions">
            <button type="button" onClick={() => move(index, -1)} disabled={index === 0}>Up</button>
            <button type="button" onClick={() => move(index, 1)} disabled={index === pages.length - 1}>Down</button>
          </span>
        </div>
      ))}
      <div className="dm-chip-row">
        <button type="button" aria-pressed={size === "a4"} onClick={() => setSize("a4")}>A4</button>
        <button type="button" aria-pressed={size === "letter"} onClick={() => setSize("letter")}>Letter</button>
        <button type="button" aria-pressed={orientation === "portrait"} onClick={() => setOrientation("portrait")}>Portrait</button>
        <button type="button" aria-pressed={orientation === "landscape"} onClick={() => setOrientation("landscape")}>Landscape</button>
        <button type="button" aria-pressed={margin === 18} onClick={() => setMargin(18)}>Narrow margin</button>
        <button type="button" aria-pressed={margin === 36} onClick={() => setMargin(36)}>Wide margin</button>
      </div>
      <label className="dm-name">
        File name
        <input value={fileName} onChange={(event) => setFileName(event.target.value)} />
      </label>
      {error ? <p className="dm-error">{error}</p> : null}
      {preview ? <iframe className="dm-preview-frame" title="PDF preview" src={preview} /> : null}
      <button type="button" className="dm-btn" disabled={busy || pages.length === 0} onClick={() => void build()}>
        {busy ? "Working…" : "Save PDF"}
      </button>
      {saved ? (
        <button type="button" className="dm-btn dm-btn-ghost" onClick={() => onOpen(saved)}>
          Open {saved.displayName}
        </button>
      ) : null}
      <p className="dm-note">A new PDF is saved. The photos you picked are not changed.</p>
    </div>
  );
}

function TextPdf({
  existing,
  onSaved,
  onOpen,
}: {
  existing: LibraryFile[];
  onSaved: (files: SavedFile[]) => void;
  onOpen: (file: SavedFile) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState("");
  const [size, setSize] = useState<PageSizeName>("a4");
  const [orientation, setOrientation] = useState<PageOrientation>("portrait");
  const [fontSize, setFontSize] = useState(12);
  const [spacing, setSpacing] = useState(1.15);
  const [fileName, setFileName] = useState("Text.pdf");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<SavedFile | null>(null);

  async function addText(file: File | undefined) {
    if (!file) return;
    try {
      setValue(readUtf8File(new Uint8Array(await file.arrayBuffer())));
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "This file is not plain UTF-8 text.");
    }
  }

  async function build() {
    setBusy(true);
    setError(null);
    try {
      const bytes = await textToPdf(value, { size, orientation, fontSize, spacing });
      const name = uniqueName(fileName, ".pdf", namesOf(existing));
      const stored = await storeOutput(bytes, name, "Text → PDF", "pdf");
      setSaved(stored);
      onSaved([stored]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not create the PDF.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="dm-work-body">
      <input ref={inputRef} hidden type="file" accept=".txt,text/plain" onChange={(event) => void addText(event.target.files?.[0])} />
      <button type="button" className="dm-btn dm-btn-ghost" onClick={() => inputRef.current?.click()}>
        Import UTF-8 text
      </button>
      <textarea
        className="dm-textin"
        dir={hasUrduScript(value) ? "rtl" : "ltr"}
        value={value}
        placeholder="Type or paste text"
        onChange={(event) => setValue(event.target.value)}
      />
      <div className="dm-chip-row">
        <button type="button" aria-pressed={size === "a4"} onClick={() => setSize("a4")}>A4</button>
        <button type="button" aria-pressed={size === "letter"} onClick={() => setSize("letter")}>Letter</button>
        <button type="button" aria-pressed={orientation === "portrait"} onClick={() => setOrientation("portrait")}>Portrait</button>
        <button type="button" aria-pressed={orientation === "landscape"} onClick={() => setOrientation("landscape")}>Landscape</button>
        <button type="button" aria-pressed={spacing === 1} onClick={() => setSpacing(1)}>Tight</button>
        <button type="button" aria-pressed={spacing === 1.15} onClick={() => setSpacing(1.15)}>Normal</button>
        <button type="button" aria-pressed={spacing === 1.5} onClick={() => setSpacing(1.5)}>Loose</button>
      </div>
      <label className="dm-name">
        Font size {fontSize} pt
        <input type="range" min={10} max={16} value={fontSize} onChange={(event) => setFontSize(Number(event.target.value))} />
      </label>
      <label className="dm-name">
        File name
        <input value={fileName} onChange={(event) => setFileName(event.target.value)} />
      </label>
      {hasUrduScript(value) ? (
        <p className="dm-note">Urdu is drawn so the letters join. The source text is not changed.</p>
      ) : null}
      {error ? <p className="dm-error">{error}</p> : null}
      <button type="button" className="dm-btn" disabled={busy} onClick={() => void build()}>
        {busy ? "Working…" : "Save PDF"}
      </button>
      {saved ? (
        <button type="button" className="dm-btn dm-btn-ghost" onClick={() => onOpen(saved)}>
          Open {saved.displayName}
        </button>
      ) : null}
    </div>
  );
}

function QrTool({ existing, onSaved }: { existing: LibraryFile[]; onSaved: (files: SavedFile[]) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const imageRef = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<"scan" | "make">("scan");
  const [session, setSession] = useState(0);
  const [payload, setPayload] = useState<QrPayload | null>(null);
  const [confirmUrl, setConfirmUrl] = useState<string | null>(null);
  const [torchOn, setTorchOn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [genMode, setGenMode] = useState<"text" | "url">("text");
  const [genValue, setGenValue] = useState("");
  const [png, setPng] = useState<string | null>(null);
  const [fileName, setFileName] = useState("QR.png");

  useEffect(() => {
    if (mode !== "scan") return;
    let stop = false;
    let stream: MediaStream | null = null;
    const Detector = window.BarcodeDetector;
    if (!Detector) {
      setError("This browser cannot scan from the camera. Pick a QR image instead. Generate still works offline.");
      return;
    }
    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        if (stop || !videoRef.current) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
        const detector = new Detector({ formats: ["qr_code"] });
        const tick = async () => {
          if (stop || !videoRef.current) return;
          try {
            const found = await detector.detect(videoRef.current);
            const raw = found[0]?.rawValue;
            if (raw) {
              stop = true;
              stream?.getTracks().forEach((track) => track.stop());
              setPayload(parseQr(raw));
              setError(null);
              return;
            }
          } catch {
            /* keep looking */
          }
          if (!stop) requestAnimationFrame(() => void tick());
        };
        void tick();
      } catch {
        if (!stop) setError("Camera permission is needed to scan. You can still pick a QR image.");
      }
    })();
    return () => {
      stop = true;
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, [mode, session]);

  async function toggleTorch() {
    const track = (videoRef.current?.srcObject as MediaStream | null)?.getVideoTracks()[0];
    if (!track) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({ advanced: [{ torch: next } as MediaTrackConstraintSet] });
      setTorchOn(next);
    } catch {
      setError("This camera has no torch.");
    }
  }

  async function fromImage(file: File | undefined) {
    if (!file || !window.BarcodeDetector) {
      setError("This browser cannot read a QR image.");
      return;
    }
    const bitmap = await createImageBitmap(file);
    try {
      const found = await new window.BarcodeDetector({ formats: ["qr_code"] }).detect(bitmap);
      const raw = found[0]?.rawValue;
      if (!raw) {
        setError("No QR code was found in that image.");
        return;
      }
      setPayload(parseQr(raw));
      setError(null);
    } finally {
      bitmap.close();
    }
  }

  async function generate() {
    const value = genValue.trim();
    if (value.length < 1 || value.length > 1000) {
      setError("Use 1 to 1,000 characters.");
      return;
    }
    if (genMode === "url") {
      try {
        const url = new URL(value);
        if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("bad");
      } catch {
        setError("A URL code needs http or https.");
        return;
      }
    }
    const dataUrl = await QRCode.toDataURL(value, {
      width: 1024,
      margin: 4,
      errorCorrectionLevel: "M",
      color: { dark: "#000000", light: "#ffffff" },
    });
    setPng(dataUrl);
    setError(null);
    const bytes = new Uint8Array(await (await fetch(dataUrl)).arrayBuffer());
    const name = uniqueName(fileName, ".png", namesOf(existing));
    onSaved([await storeOutput(bytes, name, "QR Generator", "image")]);
  }

  function copy(text: string) {
    void navigator.clipboard.writeText(text);
  }

  return (
    <div className="dm-work-body">
      <div className="dm-chip-row">
        <button type="button" aria-pressed={mode === "scan"} onClick={() => setMode("scan")}>Scan</button>
        <button type="button" aria-pressed={mode === "make"} onClick={() => setMode("make")}>Generate</button>
      </div>
      {mode === "scan" ? (
        <>
          <video ref={videoRef} className="dm-cam" playsInline muted />
          <div className="dm-page-actions">
            <button type="button" onClick={() => void toggleTorch()}>Torch</button>
            <button type="button" onClick={() => imageRef.current?.click()}>QR image</button>
            <button
              type="button"
              onClick={() => {
                setPayload(null);
                setSession((value) => value + 1);
              }}
            >
              Scan again
            </button>
          </div>
          <input ref={imageRef} hidden type="file" accept="image/*" onChange={(event) => void fromImage(event.target.files?.[0])} />
          {payload?.kind === "url" ? (
            <div className="dm-file">
              <span>
                <strong>Web link</strong>
                <small>{payload.href}</small>
              </span>
              <button type="button" onClick={() => setConfirmUrl(payload.href)}>Open</button>
            </div>
          ) : null}
          {payload?.kind === "wifi" ? (
            <div className="dm-file">
              <span>
                <strong>{payload.ssid || "Wi-Fi"}</strong>
                <small>
                  {payload.encryption} · {payload.password || "No password"}
                </small>
              </span>
              <button type="button" onClick={() => copy(`${payload.ssid}\n${payload.password}`)}>Copy</button>
            </div>
          ) : null}
          {payload?.kind === "wifi" ? <p className="dm-note">Wi-Fi details stay on screen. DocuMate will not connect.</p> : null}
          {payload?.kind === "vcard"
            ? payload.fields.map((field) => (
                <div key={`${field.label}-${field.value}`} className="dm-file">
                  <span>
                    <strong>{field.label}</strong>
                    <small>{field.value}</small>
                  </span>
                  <button type="button" onClick={() => copy(field.value)}>Copy</button>
                </div>
              ))
            : null}
          {payload?.kind === "text" ? (
            <div className="dm-file">
              <span>
                <strong>Text</strong>
                <small>{payload.text}</small>
              </span>
              <button type="button" onClick={() => copy(payload.text)}>Copy</button>
            </div>
          ) : null}
        </>
      ) : (
        <>
          <div className="dm-chip-row">
            <button type="button" aria-pressed={genMode === "text"} onClick={() => setGenMode("text")}>Plain text</button>
            <button type="button" aria-pressed={genMode === "url"} onClick={() => setGenMode("url")}>URL</button>
          </div>
          <textarea className="dm-textin" value={genValue} maxLength={1000} onChange={(event) => setGenValue(event.target.value)} />
          <label className="dm-name">
            File name
            <input value={fileName} onChange={(event) => setFileName(event.target.value)} />
          </label>
          <button type="button" className="dm-btn" onClick={() => void generate()}>
            Save 1024 PNG
          </button>
          {png ? <img className="dm-qr-preview" src={png} alt="Generated QR code" /> : null}
        </>
      )}
      {error ? <p className="dm-error">{error}</p> : null}
      {confirmUrl ? (
        <div className="dm-sheet" role="presentation">
          <div className="dm-dialog" role="dialog" aria-modal="true">
            <h2>Open this link?</h2>
            <p>DocuMate does not open web links by itself. Continue only if you trust {confirmUrl}.</p>
            <div className="dm-dialog-actions">
              <button type="button" className="dm-text-btn" onClick={() => setConfirmUrl(null)}>
                Cancel
              </button>
              <button type="button" className="dm-text-btn" onClick={() => copy(confirmUrl)}>
                Copy URL
              </button>
              <button
                type="button"
                className="dm-btn"
                onClick={() => {
                  window.open(confirmUrl, "_blank", "noopener,noreferrer");
                  setConfirmUrl(null);
                }}
              >
                Open
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function ZipTool({
  existing,
  onSaved,
}: {
  existing: LibraryFile[];
  onSaved: (files: SavedFile[], replaced?: LibraryFile[]) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const zipRef = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<"create" | "extract">("create");
  const [skipHidden, setSkipHidden] = useState(true);
  const [picked, setPicked] = useState<File[]>([]);
  const [fileName, setFileName] = useState("Archive.zip");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [clash, setClash] = useState<{ name: string; bytes: Uint8Array }[] | null>(null);

  async function create() {
    setBusy(true);
    setError(null);
    try {
      const files = await Promise.all(
        picked.map(async (file) => ({
          path: file.webkitRelativePath || file.name,
          bytes: new Uint8Array(await file.arrayBuffer()),
        })),
      );
      const bytes = createZip(files, skipHidden);
      const name = uniqueName(fileName, ".zip", namesOf(existing));
      onSaved([await storeOutput(bytes, name, "Safe ZIP", "zip")]);
      setNotice(`Saved ${name}. The files you picked were not changed.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not create the ZIP.");
    } finally {
      setBusy(false);
    }
  }

  async function openArchive(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const extracted = extractZip(new Uint8Array(await file.arrayBuffer()));
      if (!extracted.length) throw new Error("Nothing safe was left to extract.");
      const taken = new Set(namesOf(existing).map((name) => name.toLowerCase()));
      if (extracted.some((entry) => taken.has(entry.name.toLowerCase()))) setClash(extracted);
      else await commit(extracted, "rename");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not open that ZIP.");
    } finally {
      setBusy(false);
    }
  }

  async function commit(entries: { name: string; bytes: Uint8Array }[], choice: "rename" | "skip" | "replace") {
    try {
      const created: SavedFile[] = [];
      const replaced: LibraryFile[] = [];
      const taken = namesOf(existing);
      for (const entry of entries) {
        const match = existing.find((file) => file.displayName.toLowerCase() === entry.name.toLowerCase());
        if (match && choice === "skip") continue;
        if (match?.stored && choice === "replace") {
          if (match.kind === "pdf" || entry.name.toLowerCase().endsWith(".pdf")) await savePdf(match.id, entry.bytes);
          else await saveBytes(match.id, entry.bytes);
          replaced.push({ ...match, sizeBytes: entry.bytes.byteLength, stored: true });
          continue;
        }
        const name = uniqueName(entry.name, "", taken);
        taken.push(name);
        const kind = kindFromName(name);
        created.push(await storeOutput(entry.bytes, name, "Safe ZIP", kind));
      }
      onSaved(created, replaced);
      setClash(null);
      setNotice("Extracted copies were saved here. Nothing was written outside DocuMate.");
    } catch (cause) {
      setClash(null);
      setError(cause instanceof Error ? cause.message : "Could not save the extracted files.");
    }
  }

  return (
    <div className="dm-work-body">
      <div className="dm-chip-row">
        <button type="button" aria-pressed={mode === "create"} onClick={() => setMode("create")}>Create</button>
        <button type="button" aria-pressed={mode === "extract"} onClick={() => setMode("extract")}>Extract</button>
      </div>
      {mode === "create" ? (
        <>
          <input
            ref={inputRef}
            hidden
            type="file"
            multiple
            onChange={(event) => setPicked(Array.from(event.target.files ?? []))}
          />
          <button type="button" className="dm-btn dm-btn-ghost" onClick={() => inputRef.current?.click()}>
            Choose files
          </button>
          {picked.map((file) => (
            <p key={file.webkitRelativePath || file.name} className="dm-note">
              {file.webkitRelativePath || file.name}
            </p>
          ))}
          <button type="button" aria-pressed={skipHidden} onClick={() => setSkipHidden((value) => !value)}>
            {skipHidden ? "Hidden files skipped" : "Hidden files included"}
          </button>
          <label className="dm-name">
            File name
            <input value={fileName} onChange={(event) => setFileName(event.target.value)} />
          </label>
          <button type="button" className="dm-btn" disabled={busy || picked.length === 0} onClick={() => void create()}>
            Save ZIP
          </button>
        </>
      ) : (
        <>
          <input ref={zipRef} hidden type="file" accept=".zip,application/zip" onChange={(event) => void openArchive(event.target.files?.[0])} />
          <button type="button" className="dm-btn" disabled={busy} onClick={() => zipRef.current?.click()}>
            Choose ZIP
          </button>
          <p className="dm-note">Password ZIPs, unsafe paths, and archives that expand too far are blocked.</p>
        </>
      )}
      {error ? <p className="dm-error">{error}</p> : null}
      {notice ? <p className="dm-note">{notice}</p> : null}
      {clash ? (
        <div className="dm-sheet" role="presentation">
          <div className="dm-dialog" role="dialog" aria-modal="true">
            <h2>Some names already exist</h2>
            <p>Rename keeps both. Replace updates the saved copy. Skip leaves the existing file.</p>
            <div className="dm-dialog-actions">
              <button type="button" className="dm-text-btn" onClick={() => setClash(null)}>Cancel</button>
              <button type="button" className="dm-btn dm-btn-ghost" onClick={() => void commit(clash, "skip")}>Skip</button>
              <button type="button" className="dm-btn dm-btn-ghost" onClick={() => void commit(clash, "replace")}>Replace</button>
              <button type="button" className="dm-btn" onClick={() => void commit(clash, "rename")}>Rename</button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function NotesTool({ noteId, onNotes }: { noteId?: string | null; onNotes: (notes: Note[]) => void }) {
  const [notes, setNotes] = useState<Note[]>(() => loadNotes());
  const [drafts, setDrafts] = useState(() => loadDrafts());
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<"updated" | "created" | "title">("updated");
  const [active, setActive] = useState<string | null>(noteId ?? null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [restore, setRestore] = useState(false);

  useEffect(() => {
    onNotes(notes);
  }, [notes, onNotes]);

  useEffect(() => {
    if (!active) return;
    const note = notes.find((item) => item.id === active);
    const draft = drafts.find((item) => item.noteId === active);
    setTitle(note?.title && note.title !== "Untitled Note" ? note.title : "");
    setBody(note?.body ?? "");
    setRestore(Boolean(draft && note && draft.savedAt > note.updatedAt && draft.body !== note.body));
    // Reload only when the open note changes. Draft writes must not wipe the field.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  function persist(next: Note[]) {
    setNotes(next);
    saveNotes(next);
  }

  function openNew() {
    const id = crypto.randomUUID();
    const now = Date.now();
    const note: Note = { id, title: "", body: "", createdAt: now, updatedAt: now };
    persist([note, ...notes]);
    setActive(id);
  }

  function saveActive() {
    if (!active) return;
    if (body.length > 100000) return;
    const now = Date.now();
    const next = notes.map((note) =>
      note.id === active ? { ...note, title: noteTitle(title, body), body, updatedAt: now } : note,
    );
    persist(next);
    const remaining = drafts.filter((draft) => draft.noteId !== active);
    setDrafts(remaining);
    saveDrafts(remaining);
    setRestore(false);
  }

  function onBody(value: string) {
    if (value.length > 100000) return;
    setBody(value);
    if (!active) return;
    const next = drafts.filter((draft) => draft.noteId !== active);
    next.push({ noteId: active, title, body: value, savedAt: Date.now() });
    setDrafts(next);
    saveDrafts(next);
  }

  const needle = query.trim().toLowerCase();
  const visible = notes
    .filter((note) => !needle || note.title.toLowerCase().includes(needle) || note.body.toLowerCase().includes(needle))
    .sort((a, b) => {
      if (sort === "title") return a.title.localeCompare(b.title);
      if (sort === "created") return b.createdAt - a.createdAt;
      return b.updatedAt - a.updatedAt;
    });
  const currentDraft = drafts.find((draft) => draft.noteId === active);

  return (
    <div className="dm-work-body">
      {active ? (
        <>
          <button type="button" className="dm-text-btn" onClick={() => setActive(null)}>
            All notes
          </button>
          {restore && currentDraft ? (
            <button
              type="button"
              className="dm-btn dm-btn-ghost"
              onClick={() => {
                setTitle(currentDraft.title);
                setBody(currentDraft.body);
                setRestore(false);
              }}
            >
              Restore draft
            </button>
          ) : null}
          <label className="dm-name">
            Title
            <input value={title} onChange={(event) => setTitle(event.target.value)} />
          </label>
          <textarea className="dm-textin" dir={hasUrduScript(body) ? "rtl" : "ltr"} value={body} onChange={(event) => onBody(event.target.value)} />
          <button type="button" className="dm-btn" onClick={saveActive}>
            Save note
          </button>
          <button
            type="button"
            className="dm-text-btn"
            onClick={() => {
              persist(notes.filter((note) => note.id !== active));
              setActive(null);
            }}
          >
            Delete note
          </button>
        </>
      ) : (
        <>
          <input className="dm-name" value={query} placeholder="Search notes" onChange={(event) => setQuery(event.target.value)} />
          <div className="dm-chip-row">
            <button type="button" aria-pressed={sort === "updated"} onClick={() => setSort("updated")}>Updated</button>
            <button type="button" aria-pressed={sort === "created"} onClick={() => setSort("created")}>Created</button>
            <button type="button" aria-pressed={sort === "title"} onClick={() => setSort("title")}>Title</button>
          </div>
          <button type="button" className="dm-btn" onClick={openNew}>
            New note
          </button>
          {visible.length === 0 ? <p className="dm-empty">No notes yet.</p> : null}
          {visible.map((note) => (
            <button key={note.id} type="button" className="dm-file" onClick={() => setActive(note.id)}>
              <span>
                <strong>{note.title || "Untitled Note"}</strong>
                <small>{note.body.slice(0, 80) || "Empty note"}</small>
              </span>
            </button>
          ))}
        </>
      )}
    </div>
  );
}

function OcrTool({ existing, onSaved }: { existing: LibraryFile[]; onSaved: (files: SavedFile[]) => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [lang, setLang] = useState<OcrLang>("eng");
  const [consent, setConsent] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fileName, setFileName] = useState("OCR.txt");
  const pending = useRef<File | null>(null);

  function choose(file: File | undefined) {
    if (!file) return;
    pending.current = file;
    if (!ocrModelReady(lang)) {
      setConsent(true);
      return;
    }
    void run(file);
  }

  async function pagesOf(file: File): Promise<HTMLCanvasElement[]> {
    if (file.type.startsWith("image/") || sniffImage(new Uint8Array(await file.slice(0, 16).arrayBuffer()))) {
      const bitmap = await createImageBitmap(file);
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
      bitmap.close();
      return [canvas];
    }
    const pdfjs = await loadPdfjs();
    const data = new Uint8Array(await file.arrayBuffer());
    const task = pdfjs.getDocument({ data });
    const doc = await task.promise;
    const count = Math.min(doc.numPages, 20);
    const canvases: HTMLCanvasElement[] = [];
    for (let number = 1; number <= count; number += 1) {
      const page = await doc.getPage(number);
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: Math.min(2, 1400 / base.width) });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const context = canvas.getContext("2d");
      if (!context) continue;
      await page.render({ canvasContext: context, canvas, viewport }).promise;
      canvases.push(canvas);
      page.cleanup();
    }
    await doc.cleanup();
    if (doc.numPages > 20) setStatus("Only the first 20 pages were read.");
    return canvases;
  }

  async function run(file: File) {
    setBusy(true);
    setError(null);
    setStatus(lang === "urd" ? "Preparing Urdu recognition…" : "Preparing English recognition…");
    try {
      const { createWorker } = await import("tesseract.js");
      const worker = await createWorker(lang, 1, {
        logger: (message) => {
          if (message.status) setStatus(message.status);
        },
      });
      markOcrModel(lang);
      const canvases = await pagesOf(file);
      const parts: string[] = [];
      for (const canvas of canvases) {
        const result = await worker.recognize(canvas);
        parts.push(result.data.text.trim());
      }
      await worker.terminate();
      setText(parts.filter(Boolean).join("\n\n"));
      setStatus(null);
    } catch {
      setError("The recognition model is not on this device yet. Connect once so it can download. The document is not uploaded.");
    } finally {
      setBusy(false);
    }
  }

  async function saveText() {
    const bytes = new TextEncoder().encode(text);
    const name = uniqueName(fileName, ".txt", namesOf(existing));
    onSaved([await storeOutput(bytes, name, lang === "urd" ? "Urdu OCR" : "English OCR", "text")]);
    setStatus(`Saved ${name}. The original was not changed.`);
  }

  const modelLabel = lang === "urd" ? "Urdu model is about 15 MB" : "English model is about 4 MB";

  return (
    <div className="dm-work-body">
      <div className="dm-chip-row" role="group" aria-label="OCR language">
        <button type="button" aria-pressed={lang === "eng"} onClick={() => setLang("eng")}>English</button>
        <button type="button" aria-pressed={lang === "urd"} onClick={() => setLang("urd")}>Urdu</button>
      </div>
      <input
        ref={inputRef}
        hidden
        type="file"
        accept="image/jpeg,image/png,application/pdf,.pdf"
        onChange={(event) => choose(event.target.files?.[0])}
      />
      <button type="button" className="dm-btn" disabled={busy} onClick={() => inputRef.current?.click()}>
        {busy ? "Reading…" : "Choose image or PDF"}
      </button>
      <p className="dm-note">Check the text before saving. Nastaliq Urdu is often imperfect. Only English and Urdu are included.</p>
      {status ? <p className="dm-note">{status}</p> : null}
      {error ? <p className="dm-error">{error}</p> : null}
      <textarea
        className="dm-ocr-text"
        dir={lang === "urd" ? "rtl" : "ltr"}
        lang={lang === "urd" ? "ur" : "en"}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <label className="dm-name">
        File name
        <input value={fileName} onChange={(event) => setFileName(event.target.value)} />
      </label>
      <div className="dm-page-actions">
        <button type="button" onClick={() => void navigator.clipboard.writeText(text)} disabled={!text}>Copy</button>
        <button
          type="button"
          disabled={!text}
          onClick={() => {
            if (navigator.share) void navigator.share({ text });
            else void navigator.clipboard.writeText(text);
          }}
        >
          Share
        </button>
        <button type="button" onClick={() => void saveText()} disabled={!text}>Save TXT</button>
      </div>
      {consent ? (
        <div className="dm-sheet" role="presentation">
          <div className="dm-dialog" role="dialog" aria-modal="true">
            <h2>Download recognition model?</h2>
            <p>
              {modelLabel}. It is saved on this device and used offline after that. Your document is not uploaded. No other language is downloaded.
            </p>
            <div className="dm-dialog-actions">
              <button type="button" className="dm-text-btn" onClick={() => setConsent(false)}>
                Not now
              </button>
              <button
                type="button"
                className="dm-btn"
                onClick={() => {
                  setConsent(false);
                  const file = pending.current;
                  if (file) void run(file);
                }}
              >
                Download
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

type BarcodeHit = { rawValue?: string };
type BarcodeDetectorCtor = new (options: { formats: string[] }) => {
  detect: (source: CanvasImageSource) => Promise<BarcodeHit[]>;
};

declare global {
  interface Window {
    BarcodeDetector?: BarcodeDetectorCtor;
  }
}
