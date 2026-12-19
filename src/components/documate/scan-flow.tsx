import { useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { Image as ImageIcon, Plus, Trash2, X, Zap } from "lucide-react";
import {
  blobFromFile,
  captureFrame,
  clearSession,
  fullCorners,
  loadSession,
  openRearCamera,
  pageId,
  pagesToPdf,
  renderPageBlob,
  savePdf,
  saveSession,
  type ScanFilter,
  type ScanPage,
} from "./scan-engine";
import { isLowStorage, readFreeBytes, StorageError } from "./phase5-ops";

type IndexedFile = {
  id: string;
  displayName: string;
  sizeBytes: number;
  sourceOperation: string;
  kind: "pdf" | "image";
  stored?: boolean;
};

const FILTERS: { id: ScanFilter; label: string }[] = [
  { id: "original", label: "Original" },
  { id: "grayscale", label: "Grayscale" },
  { id: "bw", label: "B&W" },
];

export function ScanFlow({
  onClose,
  onSaved,
  existingNames,
  resume = false,
  onLowStorage,
}: {
  onClose: () => void;
  onSaved: (file: IndexedFile) => void;
  existingNames: string[];
  resume?: boolean;
  onLowStorage?: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const galleryRef = useRef<HTMLInputElement>(null);
  const cameraFileRef = useRef<HTMLInputElement>(null);
  const [pages, setPages] = useState<ScanPage[]>([]);
  const [mode, setMode] = useState<"camera" | "pages" | "crop">("camera");
  const [selected, setSelected] = useState(0);
  const [thumbs, setThumbs] = useState<string[]>([]);
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraBlocked, setCameraBlocked] = useState(false);
  const [flashOn, setFlashOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recover, setRecover] = useState<ScanPage[] | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [replaceIndex, setReplaceIndex] = useState<number | null>(null);
  const [fileName, setFileName] = useState(defaultName());
  const streamRef = useRef<MediaStream | null>(null);

  useEffect(() => {
    let cancel = false;
    loadSession()
      .then((saved) => {
        if (cancel) return;
        if (saved.length && resume) {
          setPages(saved);
          setSelected(0);
          setMode("pages");
        } else if (saved.length) setRecover(saved);
        setHydrated(true);
      })
      .catch(() => {
        if (!cancel) setHydrated(true);
      });
    return () => {
      cancel = true;
    };
  }, [resume]);

  useEffect(() => {
    if (mode !== "camera") {
      stopStream(streamRef.current);
      streamRef.current = null;
      return;
    }
    let cancel = false;
    setCameraReady(false);
    openLiveCamera()
      .then(async (stream) => {
        if (cancel) {
          stopStream(stream);
          return;
        }
        await attachStream(stream);
        if (cancel) {
          stopStream(stream);
          return;
        }
        setCameraReady(true);
        setCameraBlocked(false);
      })
      .catch(() => {
        if (!cancel) setCameraReady(false);
      });
    return () => {
      cancel = true;
      stopStream(streamRef.current);
      streamRef.current = null;
    };
  }, [mode]);

  useEffect(() => {
    if (mode === "camera") return;
    let cancel = false;
    const created: string[] = [];
    (async () => {
      const next: string[] = [];
      for (const page of pages) {
        const blob = await renderPageBlob(page, 420);
        if (cancel) return;
        const url = URL.createObjectURL(blob);
        created.push(url);
        next.push(url);
      }
      if (!cancel) setThumbs(next);
    })().catch(() => {
      if (!cancel) setError("A page could not be prepared.");
    });
    return () => {
      cancel = true;
      created.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [pages, mode]);

  useEffect(() => {
    if (!hydrated || recover) return;
    saveSession(pages).catch(() => undefined);
  }, [pages, recover, hydrated]);

  useEffect(() => {
    if (mode === "pages" && pages.length === 0) setMode("camera");
  }, [mode, pages.length]);

  async function addJpeg(jpeg: Blob, index: number | null) {
    const page: ScanPage = { id: pageId(), jpeg, filter: "original", corners: fullCorners() };
    setPages((current) => {
      if (index == null) {
        const next = [...current, page].slice(0, 30);
        setSelected(next.length - 1);
        return next;
      }
      const next = current.slice();
      next[index] = page;
      setSelected(index);
      return next;
    });
    setReplaceIndex(null);
    setMode("pages");
  }

  async function guardSpace(): Promise<boolean> {
    const free = await readFreeBytes();
    if (!isLowStorage(free)) return true;
    onLowStorage?.();
    setError("Not enough free space to complete this operation.");
    return false;
  }

  async function onGallery(list: FileList | null) {
    if (!list?.length) return;
    if (!(await guardSpace())) return;
    setBusy(true);
    setError(null);
    try {
      if (replaceIndex != null) {
        await addJpeg(await blobFromFile(list[0]), replaceIndex);
      } else {
        const incoming: ScanPage[] = [];
        for (const file of Array.from(list)) {
          incoming.push({
            id: pageId(),
            jpeg: await blobFromFile(file),
            filter: "original",
            corners: fullCorners(),
          });
        }
        setPages((current) => {
          const next = [...current, ...incoming].slice(0, 30);
          setSelected(Math.max(0, next.length - incoming.length));
          return next;
        });
        setMode("pages");
      }
    } catch {
      setError("This photo could not be read. Choose a JPG or PNG.");
    } finally {
      setBusy(false);
      if (galleryRef.current) galleryRef.current.value = "";
      if (cameraFileRef.current) cameraFileRef.current.value = "";
    }
  }

  async function attachStream(stream: MediaStream) {
    stopStream(streamRef.current);
    streamRef.current = stream;
    const video = videoRef.current;
    if (!video) throw new Error("Camera preview is not ready.");
    video.muted = true;
    video.defaultMuted = true;
    video.setAttribute("playsinline", "true");
    video.setAttribute("webkit-playsinline", "true");
    video.srcObject = stream;
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error("Camera preview is not ready.")), 4000);
      const done = () => {
        window.clearTimeout(timer);
        resolve();
      };
      if (video.videoWidth > 0) done();
      else video.onloadedmetadata = done;
      video.play().catch(() => undefined);
    });
  }

  function openCamera() {
    const livePossible = window.isSecureContext && Boolean(navigator.mediaDevices?.getUserMedia);
    if (!livePossible || cameraBlocked) {
      cameraFileRef.current?.click();
      return;
    }
    openLiveCamera()
      .then((stream) => attachStream(stream))
      .then(() => {
        setCameraReady(true);
        setCameraBlocked(false);
        setError(null);
      })
      .catch(() => {
        setCameraReady(false);
        setCameraBlocked(true);
        setError("Live preview is blocked here. Tap the shutter again to open the phone camera.");
      });
  }

  async function shutter() {
    if (!cameraReady) {
      openCamera();
      return;
    }
    if (!(await guardSpace())) return;
    setBusy(true);
    setError(null);
    try {
      const video = videoRef.current;
      if (!video) throw new Error("Camera preview is not ready.");
      await addJpeg(await captureFrame(video), replaceIndex);
    } catch {
      setError("Could not capture this frame. Try Gallery.");
    } finally {
      setBusy(false);
    }
  }

  async function toggleFlash() {
    const track = streamRef.current?.getVideoTracks()[0];
    const next = !flashOn;
    try {
      await track?.applyConstraints({ advanced: [{ torch: next }] } as unknown as MediaTrackConstraints);
      setFlashOn(next);
    } catch {
      setError("Flash is not available on this camera.");
    }
  }

  function move(direction: -1 | 1) {
    setPages((current) => {
      const target = selected + direction;
      if (target < 0 || target >= current.length) return current;
      const next = current.slice();
      const [page] = next.splice(selected, 1);
      next.splice(target, 0, page);
      setSelected(target);
      return next;
    });
  }

  async function createPdf() {
    if (!pages.length || busy) return;
    if (!(await guardSpace())) return;
    setBusy(true);
    setError(null);
    try {
      const bytes = await pagesToPdf(pages);
      const name = uniqueName(fileName, existingNames);
      const id = pageId();
      await savePdf(id, bytes);
      await clearSession();
      onSaved({
        id,
        displayName: name,
        sizeBytes: bytes.byteLength,
        sourceOperation: "Scan",
        kind: "pdf",
        stored: true,
      });
    } catch (caught) {
      setError(caught instanceof StorageError ? caught.message : "The PDF could not be saved. Your pages are still here.");
      setBusy(false);
    }
  }

  const active = pages[selected];

  return (
    <section className={mode === "camera" ? "dm-scan" : "dm-pages"}>
      <input
        id="scan-gallery"
        ref={galleryRef}
        className="dm-file-input"
        type="file"
        accept="image/jpeg,image/png,image/webp"
        multiple={replaceIndex == null}
        onChange={(event) => onGallery(event.target.files)}
      />
      <input
        ref={cameraFileRef}
        className="dm-file-input"
        type="file"
        accept="image/jpeg,image/png,image/webp"
        capture="environment"
        onChange={(event) => onGallery(event.target.files)}
      />
      {mode === "camera" ? (
        <>
          <div className="dm-scan-top">
            <button type="button" className="dm-icon-btn" onClick={onClose} aria-label="Close scan">
              <X />
            </button>
            <span className="dm-chip">
              <Zap size={16} /> {flashOn ? "On" : "Auto"}
            </span>
            <button type="button" className="dm-icon-btn" aria-label="Flash" onClick={toggleFlash}>
              <Zap />
            </button>
          </div>
          <div className="dm-finder">
            <video ref={videoRef} className="dm-video" autoPlay playsInline muted />
            <div className="dm-corners" aria-hidden="true" />
            {cameraReady ? null : (
              <button type="button" className="dm-finder-copy" onClick={openCamera}>
                {cameraBlocked ? "Tap to open the phone camera." : "Tap to open the camera."}
              </button>
            )}
          </div>
          {error ? <p className="dm-scan-error">{error}</p> : null}
          <div className="dm-scan-bottom">
            <button type="button" className="dm-round" onClick={() => galleryRef.current?.click()}>
              <ImageIcon />
              Gallery
            </button>
            <button type="button" className="dm-shutter" aria-label="Capture" onClick={shutter} disabled={busy}>
              <span />
            </button>
            <button type="button" className="dm-round" onClick={() => pages.length && setMode("pages")} disabled={!pages.length}>
              <Plus />
              {pages.length ? `${pages.length} pages` : "Pages"}
            </button>
          </div>
        </>
      ) : null}

      {mode === "pages" && active ? (
        <div className="dm-page-manager">
          <div className="dm-appbar dm-appbar-back">
            <button type="button" className="dm-icon-btn" onClick={() => setMode("camera")} aria-label="Back to camera">
              <X />
            </button>
            <h1>Scan Pages</h1>
          </div>
          <div className="dm-thumbs">
            {pages.map((page, index) => (
              <button
                key={page.id}
                type="button"
                className={index === selected ? "dm-thumb dm-thumb-on" : "dm-thumb"}
                onClick={() => setSelected(index)}
              >
                {thumbs[index] ? <img src={thumbs[index]} alt="" /> : <span className="dm-thumb-wait" />}
                <span>{index + 1}</span>
              </button>
            ))}
          </div>
          <div className="dm-preview-card">{thumbs[selected] ? <img src={thumbs[selected]} alt={`Page ${selected + 1}`} /> : null}</div>
          <div className="dm-filters" role="group" aria-label="Filter">
            {FILTERS.map((filter) => (
              <button
                key={filter.id}
                type="button"
                aria-pressed={active.filter === filter.id}
                onClick={() =>
                  setPages((current) =>
                    current.map((page, index) => (index === selected ? { ...page, filter: filter.id } : page)),
                  )
                }
              >
                {filter.label}
              </button>
            ))}
          </div>
          <div className="dm-page-actions">
            <button type="button" onClick={() => move(-1)} disabled={selected === 0} aria-label="Move earlier">
              Earlier
            </button>
            <button type="button" onClick={() => move(1)} disabled={selected === pages.length - 1} aria-label="Move later">
              Later
            </button>
            <button
              type="button"
              onClick={() => {
                setReplaceIndex(selected);
                setMode("camera");
              }}
            >
              Retake
            </button>
            <button
              type="button"
              onClick={() => {
                setReplaceIndex(null);
                setMode("camera");
              }}
            >
              Add
            </button>
            <button
              type="button"
              onClick={() => {
                setPages((current) => current.filter((_, index) => index !== selected));
                setSelected((value) => Math.max(0, value - 1));
              }}
            >
              <Trash2 size={16} /> Delete
            </button>
            <button type="button" onClick={() => setMode("crop")}>
              Crop
            </button>
          </div>
          <label className="dm-name">
            File name
            <input value={fileName} onChange={(event) => setFileName(event.target.value)} />
          </label>
          {error ? <p className="dm-scan-error dm-scan-error-dark">{error}</p> : null}
          <button type="button" className="dm-btn" onClick={createPdf} disabled={busy}>
            {busy ? "Saving..." : "Create PDF"}
          </button>
        </div>
      ) : null}

      {mode === "crop" && active ? (
        <Cropper
          page={active}
          onCancel={() => setMode("pages")}
          onDone={(corners) => {
            setPages((current) => current.map((page, index) => (index === selected ? { ...page, corners } : page)));
            setMode("pages");
          }}
        />
      ) : null}

      {recover ? (
        <div className="dm-sheet" role="presentation">
          <div className="dm-dialog" role="dialog" aria-modal="true" aria-labelledby="dm-recover-title">
            <h2 id="dm-recover-title">Recover unsaved scan?</h2>
            <p>
              {recover.length} page{recover.length === 1 ? "" : "s"} were kept on this device. Nothing was overwritten.
            </p>
            <div className="dm-dialog-actions">
              <button
                type="button"
                className="dm-text-btn"
                onClick={() => {
                  clearSession().catch(() => undefined);
                  setRecover(null);
                }}
              >
                Discard
              </button>
              <button
                type="button"
                className="dm-btn"
                onClick={() => {
                  setPages(recover);
                  setSelected(0);
                  setMode("pages");
                  setRecover(null);
                }}
              >
                Continue
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}

export function PdfSheet({ name, url, onClose }: { name: string; url: string; onClose: () => void }) {
  return (
    <section className="dm-pages">
      <div className="dm-appbar dm-appbar-back">
        <button type="button" className="dm-icon-btn" onClick={onClose} aria-label="Back">
          <X />
        </button>
        <h1>{name}</h1>
      </div>
      <iframe className="dm-pdf-frame" title={name} src={url} />
    </section>
  );
}

function Cropper({
  page,
  onCancel,
  onDone,
}: {
  page: ScanPage;
  onCancel: () => void;
  onDone: (corners: ScanPage["corners"]) => void;
}) {
  const frameRef = useRef<HTMLDivElement>(null);
  const drag = useRef<number | null>(null);
  const [corners, setCorners] = useState(page.corners);
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    const next = URL.createObjectURL(page.jpeg);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [page.jpeg]);

  function pointFromEvent(event: ReactPointerEvent) {
    const rect = frameRef.current?.getBoundingClientRect();
    if (!rect) return null;
    return {
      x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)),
    };
  }

  return (
    <div className="dm-crop">
      <div className="dm-appbar dm-appbar-back">
        <button type="button" className="dm-icon-btn" onClick={onCancel} aria-label="Cancel crop">
          <X />
        </button>
        <h1>Crop</h1>
      </div>
      <p className="dm-crop-help">Drag the four corners around the document.</p>
      <div className="dm-crop-stage">
        <div
          className="dm-crop-frame"
          ref={frameRef}
          onPointerMove={(event) => {
            if (drag.current == null) return;
            const point = pointFromEvent(event);
            if (!point) return;
            const index = drag.current;
            setCorners(
              (current) =>
                current.map((corner, cornerIndex) => (cornerIndex === index ? point : corner)) as ScanPage["corners"],
            );
          }}
          onPointerUp={() => {
            drag.current = null;
          }}
        >
          {url ? <img src={url} alt="Page to crop" /> : null}
          {corners.map((corner, index) => (
            <button
              key={index}
              type="button"
              className="dm-handle"
              style={{ left: `${corner.x * 100}%`, top: `${corner.y * 100}%` }}
              aria-label={`Corner ${index + 1}`}
              onPointerDown={(event) => {
                drag.current = index;
                event.currentTarget.setPointerCapture(event.pointerId);
              }}
            />
          ))}
        </div>
      </div>
      <div className="dm-crop-actions">
        <button type="button" className="dm-text-btn" onClick={() => setCorners(fullCorners())}>
          Reset
        </button>
        <button type="button" className="dm-btn" onClick={() => onDone(corners)}>
          Done
        </button>
      </div>
    </div>
  );
}

async function openLiveCamera(): Promise<MediaStream> {
  return openRearCamera();
}

function stopStream(stream: MediaStream | null) {
  stream?.getTracks().forEach((track) => track.stop());
}

function defaultName(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `Scan_${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}.pdf`;
}

function uniqueName(raw: string, taken: string[]): string {
  const cleaned = raw.trim().replace(/[\\/:*?"<>|]/g, "") || defaultName();
  const withExt = cleaned.toLowerCase().endsWith(".pdf") ? cleaned : `${cleaned}.pdf`;
  const used = new Set(taken.map((name) => name.toLowerCase()));
  if (!used.has(withExt.toLowerCase())) return withExt;
  const stem = withExt.slice(0, -4);
  let count = 2;
  while (used.has(`${stem}_${count}.pdf`.toLowerCase())) count += 1;
  return `${stem}_${count}.pdf`;
}
