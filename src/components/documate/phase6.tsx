import { useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { ArrowLeft } from "lucide-react";
import { inspectPdf, parseRanges, watermarkPdf, type Anchor } from "./pdf-ops";
import { storeOutput, uniqueName } from "./phase4-ops";
import {
  CROP_PRESETS,
  baseEdit,
  canvasBlob,
  clampCrop,
  evenDim,
  filterCss,
  imageToolFromLabel,
  prepareImage,
  presetCrop,
  pushHistory,
  renderEdited,
  resizeLocked,
  type EditState,
  type FilterName,
  type ImageToolId,
} from "./phase6-ops";
import { loadBytes, loadPdfBytes } from "./scan-engine";
import type { LibraryFile } from "./phase5-ops";

export { imageToolFromLabel };
export type { ImageToolId };

const FILTERS: { id: FilterName; label: string }[] = [
  { id: "none", label: "None" },
  { id: "grayscale", label: "Grayscale" },
  { id: "sepia", label: "Sepia" },
  { id: "cool", label: "Cool" },
  { id: "vivid", label: "Vivid" },
];

const COLORS = ["#173D30", "#087B57", "#111111", "#ffffff", "#b91c1c"];
const ANCHORS: Anchor[] = ["tl", "tc", "tr", "ml", "mc", "mr", "bl", "bc", "br"];

const TITLES: Record<ImageToolId, string> = {
  compress: "Compress",
  resize: "Resize",
  crop: "Crop",
  convert: "JPG ↔ PNG",
  editor: "Image Editor",
};

function scaleCanvas(source: HTMLCanvasElement, width: number, height: number, flatten: boolean): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Could not prepare this image.");
  if (flatten) {
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);
  }
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(source, 0, 0, width, height);
  return canvas;
}

function fitFont(context: CanvasRenderingContext2D, text: string, width: number): number {
  let size = 42;
  context.font = `700 ${size}px sans-serif`;
  while (size > 12 && context.measureText(text).width > width * 0.82) {
    size -= 2;
    context.font = `700 ${size}px sans-serif`;
  }
  return size;
}

function paintMark(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  text: string,
  color: string,
  opacity: number,
  angle: number,
  anchor: Anchor,
  tile: boolean,
) {
  const lines = text.split(/\n/).slice(0, 4);
  const size = fitFont(context, lines[0] || " ", width);
  context.save();
  context.globalAlpha = opacity;
  context.fillStyle = color;
  context.font = `700 ${size}px sans-serif`;
  context.textBaseline = "middle";
  context.textAlign = "center";
  const lineHeight = size * 1.2;
  const drawAt = (x: number, y: number) => {
    context.save();
    context.translate(x, y);
    context.rotate((angle * Math.PI) / 180);
    lines.forEach((line, index) => context.fillText(line, 0, (index - (lines.length - 1) / 2) * lineHeight));
    context.restore();
  };
  if (tile) {
    const stepX = Math.max(context.measureText(lines[0] || " ").width + 48, 140);
    const stepY = Math.max(lineHeight * lines.length + 36, 90);
    for (let y = stepY / 2; y < height; y += stepY) {
      for (let x = stepX / 2; x < width; x += stepX) drawAt(x, y);
    }
  } else {
    const col = anchor[1] === "l" ? 0.16 : anchor[1] === "r" ? 0.84 : 0.5;
    const row = anchor[0] === "t" ? 0.16 : anchor[0] === "b" ? 0.84 : 0.5;
    drawAt(width * col, height * row);
  }
  context.restore();
}

export function ImageToolScreen({
  tool,
  seedId,
  existing,
  onClose,
  onSaved,
}: {
  tool: ImageToolId;
  seedId?: string | null;
  existing: LibraryFile[];
  onClose: () => void;
  onSaved: (files: LibraryFile[]) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const sourceRef = useRef<HTMLCanvasElement | null>(null);
  const [format, setFormat] = useState<"jpeg" | "png">("jpeg");
  const [name, setName] = useState("Image");
  const [preview, setPreview] = useState<string | null>(null);
  const [original, setOriginal] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [leave, setLeave] = useState(false);
  const [alphaAsk, setAlphaAsk] = useState(false);
  const [transparent, setTransparent] = useState(false);
  const [quality, setQuality] = useState(92);
  const [before, setBefore] = useState(0);
  const [after, setAfter] = useState<number | null>(null);
  const [size, setSize] = useState({ width: 2, height: 2 });
  const [target, setTarget] = useState({ width: 2, height: 2 });
  const [lock, setLock] = useState(true);
  const [preset, setPreset] = useState("free");
  const [edit, setEdit] = useState<EditState>(baseEdit(2, 2));
  const [undo, setUndo] = useState<EditState[]>([]);
  const [redo, setRedo] = useState<EditState[]>([]);
  const [compare, setCompare] = useState(false);
  const drag = useRef<{ x: number; y: number; crop: EditState["crop"]; mode: "move" | "resize" } | null>(null);

  useEffect(() => {
    if (!seedId) return;
    loadBytes(seedId)
      .then((bytes) => {
        const file = existing.find((item) => item.id === seedId);
        if (bytes) return openBytes(bytes, file?.displayName ?? "Image");
        setError("This saved copy could not be opened. The original file was not changed.");
      })
      .catch(() => setError("This saved copy could not be opened. The original file was not changed."));
    // Only the requested file should load on open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seedId]);

  useEffect(() => {
    return () => {
      if (original) URL.revokeObjectURL(original);
    };
  }, [original]);

  async function openBytes(bytes: Uint8Array, fileName: string) {
    setBusy(true);
    setError(null);
    try {
      const prepared = await prepareImage(bytes);
      sourceRef.current = prepared.canvas;
      setFormat(prepared.format);
      const suffix = tool === "compress" ? "_compressed" : tool === "resize" ? "_resized" : tool === "crop" ? "_cropped" : tool === "convert" ? "_converted" : "_edited";
      setName(`${fileName.replace(/\.[^.]+$/, "") || "Image"}${suffix}`);
      setSize({ width: prepared.canvas.width, height: prepared.canvas.height });
      setTarget({ width: evenDim(prepared.canvas.width), height: evenDim(prepared.canvas.height) });
      const next = baseEdit(prepared.canvas.width, prepared.canvas.height);
      setEdit(next);
      setUndo([]);
      setRedo([]);
      setDirty(false);
      setTransparent(prepared.transparent);
      setBefore(bytes.byteLength);
      setAfter(null);
      setPreview((current) => {
        if (current) URL.revokeObjectURL(current);
        return null;
      });
      setNote(
        [
          prepared.scaled ? "Long side was reduced to 4096 pixels." : "",
          "A new copy is saved. Camera location data is removed. The original is not changed.",
        ]
          .filter(Boolean)
          .join(" "),
      );
      const blob = await canvasBlob(prepared.canvas, prepared.format === "png" ? "png" : "jpeg", 0.92);
      const url = URL.createObjectURL(blob);
      setOriginal((current) => {
        if (current) URL.revokeObjectURL(current);
        return url;
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "This image could not be read.");
    } finally {
      setBusy(false);
    }
  }

  function commitEdit(next: EditState) {
    setUndo((stack) => pushHistory(stack, edit));
    setRedo([]);
    setEdit(next);
    setDirty(true);
  }

  function applyPreset(id: string) {
    const found = CROP_PRESETS.find((item) => item.id === id);
    if (!sourceRef.current || !found) return;
    setPreset(id);
    commitEdit({ ...edit, crop: presetCrop(sourceRef.current.width, sourceRef.current.height, found.ratio) });
  }

  async function save(output: "jpeg" | "png", flatten: boolean) {
    const source = sourceRef.current;
    if (!source) return;
    if (output === "jpeg" && transparent && !alphaAsk && format === "png") {
      setAlphaAsk(true);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      let canvas = source;
      if (tool === "resize") canvas = scaleCanvas(source, target.width, target.height, flatten || output === "jpeg");
      else if (tool === "crop" || tool === "editor") canvas = renderEdited(source, edit, flatten || output === "jpeg");
      else if (output === "jpeg" && format === "png") canvas = scaleCanvas(source, source.width, source.height, true);
      const blob = await canvasBlob(canvas, output, quality / 100);
      setAfter(blob.size);
      const ext = output === "jpeg" ? ".jpg" : ".png";
      const stored = await storeOutput(new Uint8Array(await blob.arrayBuffer()), uniqueName(name, ext, existing.map((file) => file.displayName)), TITLES[tool], "image");
      onSaved([{ ...stored, sourceType: "app_private", status: "active", updatedAt: Date.now() }]);
      setDirty(false);
      setAlphaAsk(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save this image.");
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (tool !== "compress" || !sourceRef.current || format !== "jpeg") return;
    let cancel = false;
    const timer = window.setTimeout(() => {
      canvasBlob(sourceRef.current as HTMLCanvasElement, "jpeg", quality / 100)
        .then((blob) => {
          if (cancel) return;
          const url = URL.createObjectURL(blob);
          setAfter(blob.size);
          setPreview((current) => {
            if (current) URL.revokeObjectURL(current);
            return url;
          });
        })
        .catch(() => undefined);
    }, 200);
    return () => {
      cancel = true;
      window.clearTimeout(timer);
    };
  }, [quality, format, tool, original]);

  function onCropDown(event: ReactPointerEvent<HTMLElement>, mode: "move" | "resize") {
    const stage = (mode === "resize" ? event.currentTarget.parentElement?.parentElement : event.currentTarget.parentElement)?.getBoundingClientRect();
    if (!stage || !sourceRef.current) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      x: ((event.clientX - stage.left) / stage.width) * sourceRef.current.width,
      y: ((event.clientY - stage.top) / stage.height) * sourceRef.current.height,
      crop: edit.crop,
      mode,
    };
  }

  function onCropMove(event: ReactPointerEvent<HTMLDivElement>) {
    if (!drag.current || !sourceRef.current) return;
    const stage = event.currentTarget.getBoundingClientRect();
    const x = ((event.clientX - stage.left) / stage.width) * sourceRef.current.width;
    const y = ((event.clientY - stage.top) / stage.height) * sourceRef.current.height;
    const dx = x - drag.current.x;
    const dy = y - drag.current.y;
    const ratio = CROP_PRESETS.find((item) => item.id === preset)?.ratio;
    let next = { ...drag.current.crop };
    if (drag.current.mode === "move") next = { ...next, x: next.x + dx, y: next.y + dy };
    else {
      next = { ...next, w: Math.max(2, next.w + dx), h: Math.max(2, next.h + dy) };
      if (ratio) next.h = next.w / ratio;
    }
    setEdit({ ...edit, crop: clampCrop(next, sourceRef.current.width, sourceRef.current.height) });
    setDirty(true);
  }

  const crop = sourceRef.current ? edit.crop : null;
  const shown = compare ? original : preview || original;

  return (
    <section className="dm-screen">
      <div className="dm-appbar dm-appbar-back">
        <button type="button" className="dm-icon-btn" aria-label="Back" onClick={() => (dirty ? setLeave(true) : onClose())}>
          <ArrowLeft />
        </button>
        <h1>{TITLES[tool]}</h1>
      </div>
      <input ref={inputRef} hidden type="file" accept="image/jpeg,image/png,.jpg,.jpeg,.png" onChange={(event) => {
        const file = event.target.files?.[0];
        if (!file) return;
        file.arrayBuffer().then((buffer) => void openBytes(new Uint8Array(buffer), file.name));
        event.target.value = "";
      }} />
      <button type="button" className="dm-btn dm-btn-ghost" onClick={() => inputRef.current?.click()}>Choose JPEG or PNG</button>
      {existing.some((file) => file.kind === "image" && file.stored) ? (
        <div className="dm-chip-row">
          {existing.filter((file) => file.kind === "image" && file.stored).slice(0, 6).map((file) => (
            <button key={file.id} type="button" onClick={() => void loadBytes(file.id).then((bytes) => bytes && openBytes(bytes, file.displayName))}>{file.displayName}</button>
          ))}
        </div>
      ) : null}
      {shown ? (
        <div className="dm-stage" onPointerMove={onCropMove} onPointerUp={() => { drag.current = null; }}>
          <img src={shown} alt="" style={tool === "editor" && !compare ? { filter: filterCss(edit.filter, edit.brightness, edit.contrast, edit.saturation), transform: `rotate(${edit.turns * 90}deg) scaleX(${edit.flipH ? -1 : 1}) scaleY(${edit.flipV ? -1 : 1})` } : undefined} />
          {tool === "crop" && crop && sourceRef.current ? (
            <div
              className="dm-crop-box"
              style={{ left: `${(crop.x / sourceRef.current.width) * 100}%`, top: `${(crop.y / sourceRef.current.height) * 100}%`, width: `${(crop.w / sourceRef.current.width) * 100}%`, height: `${(crop.h / sourceRef.current.height) * 100}%` }}
              onPointerDown={(event) => onCropDown(event, "move")}
            >
              <button type="button" className="dm-crop-handle" aria-label="Resize crop" onPointerDown={(event) => { event.stopPropagation(); onCropDown(event, "resize"); }} />
            </div>
          ) : null}
        </div>
      ) : <p className="dm-empty">Choose a JPEG or PNG. HEIC, GIF, RAW, and WebP stay unsupported.</p>}
      {note ? <p className="dm-note">{note}</p> : null}
      {error ? <p className="dm-error">{error}</p> : null}
      {sourceRef.current ? (
        <label className="dm-name">
          File name
          <input value={name} onChange={(event) => setName(event.target.value)} />
        </label>
      ) : null}
      {tool === "compress" && sourceRef.current ? (
        <>
          <label className="dm-name">Quality {quality}%
            <input type="range" min={10} max={100} value={quality} disabled={format !== "jpeg"} onChange={(event) => { setQuality(Number(event.target.value)); setDirty(true); }} />
          </label>
          <p className="dm-note">
            {format === "png"
              ? "PNG stays lossless, so this slider does not shrink it. Use JPG ↔ PNG to make a smaller JPEG."
              : after == null
                ? `Before ${Math.max(1, Math.round(before / 1024))} KB · Checking compressed size…`
                : `Before ${Math.max(1, Math.round(before / 1024))} KB · After ${Math.max(1, Math.round(after / 1024))} KB${after >= before ? ". This copy is not smaller than the original." : ""}`}
          </p>
          <button type="button" className="dm-btn" disabled={busy} onClick={() => void save(format, false)}>Save Copy</button>
        </>
      ) : null}
      {tool === "resize" && sourceRef.current ? (
        <>
          <label className="dm-name">Width
            <input inputMode="numeric" value={target.width} onChange={(event) => { const next = resizeLocked(size.width, size.height, Number(event.target.value) || 2, "w", lock); setTarget(next); setDirty(true); }} />
          </label>
          <label className="dm-name">Height
            <input inputMode="numeric" value={target.height} onChange={(event) => { const next = resizeLocked(size.width, size.height, Number(event.target.value) || 2, "h", lock); setTarget(next); setDirty(true); }} />
          </label>
          <button type="button" className="dm-btn dm-btn-ghost" aria-pressed={lock} onClick={() => setLock((value) => !value)}>{lock ? "Aspect lock on" : "Aspect lock off"}</button>
          <button type="button" className="dm-btn" disabled={busy} onClick={() => void save(format, false)}>Save Copy</button>
        </>
      ) : null}
      {tool === "crop" && sourceRef.current ? (
        <>
          <div className="dm-chip-row">
            {CROP_PRESETS.map((item) => (
              <button key={item.id} type="button" aria-pressed={preset === item.id} onClick={() => applyPreset(item.id)}>{item.label}</button>
            ))}
          </div>
          <button type="button" className="dm-btn" disabled={busy} onClick={() => void save(format, false)}>Save Copy</button>
        </>
      ) : null}
      {tool === "convert" && sourceRef.current ? (
        <>
          <p className="dm-note">Transparent PNG becomes JPEG on a white background.</p>
          <button type="button" className="dm-btn" disabled={busy} onClick={() => void save("jpeg", true)}>Save JPG</button>
          <button type="button" className="dm-btn dm-btn-ghost" disabled={busy} onClick={() => void save("png", false)}>Save PNG</button>
        </>
      ) : null}
      {tool === "editor" && sourceRef.current ? (
        <>
          <label className="dm-name">Brightness {edit.brightness}
            <input type="range" min={-80} max={80} value={edit.brightness} onPointerDown={() => commitEdit(edit)} onChange={(event) => { setEdit({ ...edit, brightness: Number(event.target.value) }); setDirty(true); }} />
          </label>
          <label className="dm-name">Contrast {edit.contrast}
            <input type="range" min={-80} max={80} value={edit.contrast} onPointerDown={() => commitEdit(edit)} onChange={(event) => { setEdit({ ...edit, contrast: Number(event.target.value) }); setDirty(true); }} />
          </label>
          <label className="dm-name">Saturation {edit.saturation}
            <input type="range" min={-80} max={80} value={edit.saturation} onPointerDown={() => commitEdit(edit)} onChange={(event) => { setEdit({ ...edit, saturation: Number(event.target.value) }); setDirty(true); }} />
          </label>
          <div className="dm-chip-row">
            {FILTERS.map((item) => (
              <button key={item.id} type="button" aria-pressed={edit.filter === item.id} onClick={() => commitEdit({ ...edit, filter: item.id })}>{item.label}</button>
            ))}
          </div>
          <div className="dm-chip-row">
            <button type="button" onClick={() => commitEdit({ ...edit, turns: (edit.turns + 1) % 4 })}>Rotate</button>
            <button type="button" onClick={() => commitEdit({ ...edit, flipH: !edit.flipH })}>Flip H</button>
            <button type="button" onClick={() => commitEdit({ ...edit, flipV: !edit.flipV })}>Flip V</button>
            <button type="button" disabled={!undo.length} onClick={() => { const previous = undo[undo.length - 1]; if (!previous) return; setRedo((stack) => pushHistory(stack, edit)); setUndo((stack) => stack.slice(0, -1)); setEdit(previous); }}>Undo</button>
            <button type="button" disabled={!redo.length} onClick={() => { const next = redo[redo.length - 1]; if (!next) return; setUndo((stack) => pushHistory(stack, edit)); setRedo((stack) => stack.slice(0, -1)); setEdit(next); }}>Redo</button>
            <button type="button" onPointerDown={() => setCompare(true)} onPointerUp={() => setCompare(false)} onPointerLeave={() => setCompare(false)}>Hold to compare</button>
          </div>
          <button type="button" className="dm-btn" disabled={busy} onClick={() => void save(format, false)}>Save Copy</button>
        </>
      ) : null}
      {alphaAsk ? (
        <div className="dm-sheet" role="presentation">
          <div className="dm-dialog" role="dialog" aria-modal="true" aria-labelledby="dm-alpha-title">
            <h2 id="dm-alpha-title">Transparent PNG</h2>
            <p>This PNG has transparent areas. JPEG cannot keep them, so they will be filled with white. The original file is not changed.</p>
            <div className="dm-dialog-actions">
              <button type="button" className="dm-text-btn" onClick={() => setAlphaAsk(false)}>Cancel</button>
              <button type="button" className="dm-btn" onClick={() => void save("jpeg", true)}>Save JPG</button>
            </div>
          </div>
        </div>
      ) : null}
      {leave ? (
        <div className="dm-sheet" role="presentation">
          <div className="dm-dialog" role="dialog" aria-modal="true" aria-labelledby="dm-leave-title">
            <h2 id="dm-leave-title">Unsaved changes</h2>
            <p>Save a new copy, discard the edits, or keep working. The original image is not changed.</p>
            <div className="dm-dialog-actions">
              <button type="button" className="dm-text-btn" onClick={() => setLeave(false)}>Continue</button>
              <button type="button" className="dm-text-btn" onClick={onClose}>Discard</button>
              <button type="button" className="dm-btn" onClick={() => { setLeave(false); void save(format, false); }}>Save Copy</button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}

export function WatermarkStudio({
  existing,
  onClose,
  onSaved,
}: {
  existing: LibraryFile[];
  onClose: () => void;
  onSaved: (files: LibraryFile[]) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const imageRef = useRef<HTMLCanvasElement | null>(null);
  const [kind, setKind] = useState<"image" | "pdf" | null>(null);
  const [pdfBytes, setPdfBytes] = useState<Uint8Array | null>(null);
  const [pages, setPages] = useState(0);
  const [name, setName] = useState("Watermark");
  const [preview, setPreview] = useState<string | null>(null);
  const [text, setText] = useState("DocuMate");
  const [color, setColor] = useState("#087B57");
  const [opacity, setOpacity] = useState(40);
  const [angle, setAngle] = useState(-30);
  const [anchor, setAnchor] = useState<Anchor>("mc");
  const [tile, setTile] = useState(false);
  const [range, setRange] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [format, setFormat] = useState<"jpeg" | "png">("jpeg");

  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  useEffect(() => {
    let cancel = false;
    const paint = async () => {
      const canvas = document.createElement("canvas");
      if (kind === "image" && imageRef.current) {
        canvas.width = imageRef.current.width;
        canvas.height = imageRef.current.height;
        const context = canvas.getContext("2d");
        if (!context) return;
        context.drawImage(imageRef.current, 0, 0);
        if (text.trim()) paintMark(context, canvas.width, canvas.height, text.trim().slice(0, 120), color, opacity / 100, tile ? angle || -30 : angle, anchor, tile);
      } else if (kind === "pdf") {
        canvas.width = 360;
        canvas.height = 480;
        const context = canvas.getContext("2d");
        if (!context) return;
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        if (text.trim()) paintMark(context, canvas.width, canvas.height, text.trim().slice(0, 120), color, opacity / 100, tile ? angle || -30 : angle, anchor, tile);
      } else return;
      const blob = await canvasBlob(canvas, "jpeg", 0.8);
      if (cancel) return;
      const url = URL.createObjectURL(blob);
      setPreview((current) => {
        if (current) URL.revokeObjectURL(current);
        return url;
      });
    };
    void paint();
    return () => {
      cancel = true;
    };
  }, [text, color, opacity, angle, anchor, tile, kind]);

  async function openFile(bytes: Uint8Array, fileName: string) {
    setError(null);
    setBusy(true);
    try {
      if (bytes[0] === 0x25 && bytes[1] === 0x50) {
        const info = await inspectPdf(bytes);
        if (info.encrypted) throw new Error("This PDF is password protected. Unlock it first. The original file was not changed.");
        imageRef.current = null;
        setPdfBytes(bytes);
        setPages(info.pageCount);
        setKind("pdf");
        setName(`${fileName.replace(/\.pdf$/i, "") || "Document"}_watermarked`);
        setPreview(null);
        return;
      }
      const prepared = await prepareImage(bytes);
      imageRef.current = prepared.canvas;
      setFormat(prepared.format);
      setPdfBytes(null);
      setKind("image");
      setName(`${fileName.replace(/\.[^.]+$/, "") || "Image"}_watermarked`);
      setKind("image");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "This file could not be opened.");
    } finally {
      setBusy(false);
    }
  }

  function reset() {
    setText("DocuMate");
    setColor("#087B57");
    setOpacity(40);
    setAngle(-30);
    setAnchor("mc");
    setTile(false);
    setRange("");
  }

  async function save() {
    const value = text.trim();
    if (!value) {
      setError("Enter the watermark text.");
      return;
    }
    if (value.length > 120) {
      setError("Watermark text is limited to 120 characters.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (kind === "pdf" && pdfBytes) {
        const indexes = range.trim()
          ? [...new Set(parseRanges(range, pages).flat())]
          : Array.from({ length: pages }, (_, index) => index);
        const bytes = await watermarkPdf(pdfBytes, {
          text: value,
          fontSize: Math.max(14, 36 - Math.floor(value.length / 6)),
          color,
          opacity: opacity / 100,
          angle: tile ? angle || -30 : angle,
          anchor,
          tile,
          indexes,
        });
        const stored = await storeOutput(bytes, uniqueName(name, ".pdf", existing.map((file) => file.displayName)), "Watermark Studio", "pdf");
        onSaved([{ ...stored, sourceType: "app_private", status: "active", updatedAt: Date.now() }]);
        return;
      }
      if (kind === "image" && imageRef.current) {
        const copy = document.createElement("canvas");
        copy.width = imageRef.current.width;
        copy.height = imageRef.current.height;
        const context = copy.getContext("2d");
        if (!context) throw new Error("Could not prepare this image.");
        if (format === "jpeg") {
          context.fillStyle = "#ffffff";
          context.fillRect(0, 0, copy.width, copy.height);
        }
        context.drawImage(imageRef.current, 0, 0);
        paintMark(context, copy.width, copy.height, value, color, opacity / 100, tile ? angle || -30 : angle, anchor, tile);
        const blob = await canvasBlob(copy, format, 0.9);
        const stored = await storeOutput(new Uint8Array(await blob.arrayBuffer()), uniqueName(name, format === "jpeg" ? ".jpg" : ".png", existing.map((file) => file.displayName)), "Watermark Studio", "image");
        onSaved([{ ...stored, sourceType: "app_private", status: "active", updatedAt: Date.now() }]);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save the watermark.");
    } finally {
      setBusy(false);
    }
  }

  const choices = existing.filter((file) => file.stored && (file.kind === "pdf" || file.kind === "image")).slice(0, 8);

  return (
    <section className="dm-screen">
      <div className="dm-appbar dm-appbar-back">
        <button type="button" className="dm-icon-btn" aria-label="Back" onClick={onClose}>
          <ArrowLeft />
        </button>
        <h1>Watermark Studio</h1>
      </div>
      <p className="dm-note">PDF or image. A new copy is saved. The original is not changed.</p>
      <input ref={inputRef} hidden type="file" accept="image/jpeg,image/png,application/pdf,.jpg,.jpeg,.png,.pdf" onChange={(event) => {
        const file = event.target.files?.[0];
        if (!file) return;
        file.arrayBuffer().then((buffer) => void openFile(new Uint8Array(buffer), file.name));
        event.target.value = "";
      }} />
      <button type="button" className="dm-btn dm-btn-ghost" onClick={() => inputRef.current?.click()}>Choose PDF or image</button>
      {choices.length ? (
        <div className="dm-chip-row">
          {choices.map((file) => (
            <button key={file.id} type="button" onClick={() => void (file.kind === "pdf" ? loadPdfBytes(file.id) : loadBytes(file.id)).then((bytes) => bytes && openFile(bytes, file.displayName))}>{file.displayName}</button>
          ))}
        </div>
      ) : null}
      {preview ? <img className="dm-preview-frame" src={preview} alt="Watermark preview" /> : null}
      {kind === "pdf" ? <p className="dm-note">{pages} pages. English letters render in the PDF font. The preview is applied when you save.</p> : null}
      <label className="dm-name">Watermark text
        <textarea className="dm-textin" maxLength={120} value={text} onChange={(event) => setText(event.target.value)} />
      </label>
      <div className="dm-chip-row" role="group" aria-label="Position">
        {ANCHORS.map((item) => (
          <button key={item} type="button" aria-pressed={!tile && anchor === item} onClick={() => { setTile(false); setAnchor(item); }}>{item.toUpperCase()}</button>
        ))}
        <button type="button" aria-pressed={tile} onClick={() => setTile(true)}>Diagonal Tile</button>
      </div>
      <div className="dm-chip-row" role="group" aria-label="Color">
        {COLORS.map((item) => (
          <button key={item} type="button" aria-pressed={color === item} onClick={() => setColor(item)} style={{ background: item, color: item === "#ffffff" ? "#173D30" : "#ffffff" }}>{item === "#ffffff" ? "White" : "Color"}</button>
        ))}
      </div>
      <label className="dm-name">Opacity {opacity}%
        <input type="range" min={10} max={100} value={opacity} onChange={(event) => setOpacity(Number(event.target.value))} />
      </label>
      <label className="dm-name">Rotation {angle}°
        <input type="range" min={-90} max={90} value={angle} onChange={(event) => setAngle(Number(event.target.value))} />
      </label>
      {kind === "pdf" ? (
        <label className="dm-name">Page range
          <input className="dm-name" value={range} placeholder={pages ? `All, or 1-${pages}` : "All pages"} onChange={(event) => setRange(event.target.value)} />
        </label>
      ) : null}
      {kind ? (
        <label className="dm-name">
          File name
          <input value={name} onChange={(event) => setName(event.target.value)} />
        </label>
      ) : null}
      {error ? <p className="dm-error">{error}</p> : null}
      <div className="dm-chip-row">
        <button type="button" onClick={reset}>Reset</button>
        <button type="button" className="dm-btn" disabled={busy || !kind} onClick={() => void save()}>Apply & Save Copy</button>
      </div>
    </section>
  );
}
