import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Download, Printer, RotateCw, Search, X } from "lucide-react";
import { loadPdfBytes } from "./scan-engine";
import { loadPdfjs } from "./pdfjs-client";
import { readDetails, type DetailRow } from "./pdf-ops";

type PdfProxy = {
  numPages: number;
  getPage: (n: number) => Promise<{
    getViewport: (params: { scale: number; rotation?: number }) => { width: number; height: number };
    getTextContent: () => Promise<{ items: Array<{ str?: string; transform?: number[]; width?: number; height?: number }> }>;
    render: (params: {
      canvasContext: CanvasRenderingContext2D;
      canvas: HTMLCanvasElement;
      viewport: { width: number; height: number };
    }) => { promise: Promise<void> };
  }>;
  getOutline: () => Promise<Array<{ title: string; dest: unknown; items?: unknown[] }> | null>;
  getDestination: (dest: string) => Promise<unknown[] | null>;
  getPageIndex: (ref: unknown) => Promise<number>;
  destroy: () => Promise<void>;
};

type PageHit = { str: string; left: string; bottom: string; width: string; height: string };

export function PdfViewer({ id, name, onClose }: { id: string; name: string; onClose: () => void }) {
  const stageRef = useRef<HTMLDivElement>(null);
  const bytesRef = useRef<Uint8Array | null>(null);
  const textRef = useRef<PageHit[][]>([]);
  const [pdf, setPdf] = useState<PdfProxy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [needPassword, setNeedPassword] = useState(false);
  const [password, setPassword] = useState("");
  const [accepted, setAccepted] = useState("");
  const [badPassword, setBadPassword] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [current, setCurrent] = useState(1);
  const [jumpOpen, setJumpOpen] = useState(false);
  const [jumpValue, setJumpValue] = useState("1");
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [matchNote, setMatchNote] = useState<string | null>(null);
  const [menu, setMenu] = useState(false);
  const [details, setDetails] = useState<DetailRow[] | null>(null);
  const [outline, setOutline] = useState<Array<{ title: string; page: number }>>([]);
  const [contentsOpen, setContentsOpen] = useState(false);
  const [drawn, setDrawn] = useState(0);

  useEffect(() => {
    let cancel = false;
    let task: { destroy: () => Promise<void> } | null = null;
    setPdf(null);
    setError(null);
    setDrawn(0);
    (async () => {
      const bytes = await loadPdfBytes(id);
      if (cancel) return;
      if (!bytes) {
        setError("This copy is only an index entry. A saved PDF opens here, and the original is never changed.");
        return;
      }
      bytesRef.current = bytes;
      const pdfjs = await loadPdfjs();
      const loading = pdfjs.getDocument({
        data: bytes.slice(0),
        password: accepted || undefined,
        verbosity: 0,
      });
      task = loading;
      try {
        const opened = (await loading.promise) as unknown as PdfProxy;
        if (cancel) {
          await opened.destroy();
          return;
        }
        setNeedPassword(false);
        setBadPassword(false);
        setPdf(opened);
        const marks = await opened.getOutline();
        const next: Array<{ title: string; page: number }> = [];
        for (const item of marks ?? []) {
          try {
            const dest = typeof item.dest === "string" ? await opened.getDestination(item.dest) : (item.dest as unknown[] | null);
            const ref = Array.isArray(dest) ? dest[0] : null;
            if (!ref) continue;
            const page = (await opened.getPageIndex(ref)) + 1;
            next.push({ title: item.title || "Untitled", page });
          } catch {
            /* skip unresolved bookmarks */
          }
        }
        if (!cancel) setOutline(next);
      } catch (caught) {
        if (cancel) return;
        const code = (caught as { code?: number; name?: string }).code;
        const kind = (caught as { name?: string }).name;
        if (kind === "PasswordException") {
          setNeedPassword(true);
          setBadPassword(code === pdfjs.PasswordResponses.INCORRECT_PASSWORD);
          return;
        }
        setError("This PDF could not be opened. The original file was not changed.");
      }
    })().catch(() => {
      if (!cancel) setError("This PDF could not be opened. The original file was not changed.");
    });
    return () => {
      cancel = true;
      void task?.destroy();
    };
  }, [id, accepted]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!pdf || !stage) return;
    let cancel = false;
    (async () => {
      stage.replaceChildren();
      let textCount = 0;
      const collected: PageHit[][] = [];
      const width = Math.max(280, stage.clientWidth - 24);
      for (let number = 1; number <= pdf.numPages; number += 1) {
        if (cancel) return;
        const page = await pdf.getPage(number);
        const base = page.getViewport({ scale: 1, rotation });
        const cssWidth = width * zoom;
        const renderScale = (cssWidth / base.width) * Math.min(window.devicePixelRatio || 1, 2);
        const viewport = page.getViewport({ scale: renderScale, rotation });
        const wrap = document.createElement("div");
        wrap.className = "dm-pdf-page";
        wrap.dataset.page = String(number);
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(viewport.width));
        canvas.height = Math.max(1, Math.round(viewport.height));
        canvas.style.width = `${cssWidth}px`;
        canvas.style.height = `${(cssWidth * viewport.height) / viewport.width}px`;
        const context = canvas.getContext("2d");
        if (!context) continue;
        await page.render({ canvasContext: context, canvas, viewport }).promise;
        wrap.appendChild(canvas);
        const text = await page.getTextContent();
        const hits: PageHit[] = [];
        for (const item of text.items) {
          if (!item.str) continue;
          textCount += item.str.trim().length;
          const x = item.transform?.[4] ?? 0;
          const y = item.transform?.[5] ?? 0;
          const itemWidth = item.width ?? 24;
          const itemHeight = item.height ?? 10;
          hits.push({
            str: item.str,
            left: `${(x / base.width) * 100}%`,
            bottom: `${(y / base.height) * 100}%`,
            width: `${(itemWidth / base.width) * 100}%`,
            height: `${(Math.max(itemHeight, 8) / base.height) * 100}%`,
          });
        }
        collected.push(hits);
        const label = document.createElement("span");
        label.className = "dm-pdf-num";
        label.textContent = String(number);
        wrap.appendChild(label);
        stage.appendChild(wrap);
      }
      if (!cancel) {
        textRef.current = collected;
        setDrawn((value) => value + 1);
        if (textCount < 2) setMatchNote(null);
      }
    })().catch(() => {
      if (!cancel) setError("This page could not be drawn. The original file was not changed.");
    });
    return () => {
      cancel = true;
    };
  }, [pdf, zoom, rotation]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !pdf) return;
    stage.querySelectorAll(".dm-hit").forEach((node) => node.remove());
    const needle = query.trim().toLowerCase();
    if (!needle) {
      setMatchNote(null);
      return;
    }
    let matches = 0;
    let textCount = 0;
    const wraps = stage.querySelectorAll<HTMLElement>("[data-page]");
    wraps.forEach((wrap, index) => {
      for (const item of textRef.current[index] ?? []) {
        if (!item.str.trim()) continue;
        textCount += item.str.trim().length;
        if (!item.str.toLowerCase().includes(needle)) continue;
        matches += 1;
        const mark = document.createElement("span");
        mark.className = "dm-hit";
        mark.style.left = item.left;
        mark.style.bottom = item.bottom;
        mark.style.width = item.width;
        mark.style.height = item.height;
        wrap.appendChild(mark);
      }
    });
    if (textCount < 2) setMatchNote("This PDF has no text layer. Search works on real text, not on a scanned picture.");
    else setMatchNote(matches ? `${matches} match${matches === 1 ? "" : "es"}` : "No matches.");
  }, [pdf, query, drawn]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !pdf) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
        const page = Number((visible?.target as HTMLElement | undefined)?.dataset.page);
        if (page) setCurrent(page);
      },
      { root: stage, threshold: 0.4 },
    );
    stage.querySelectorAll("[data-page]").forEach((node) => observer.observe(node));
    return () => observer.disconnect();
  }, [pdf, zoom, rotation, query, drawn]);

  function goTo(page: number) {
    const total = pdf?.numPages ?? 1;
    const next = Math.min(total, Math.max(1, page));
    stageRef.current?.querySelector(`[data-page="${next}"]`)?.scrollIntoView({ block: "start" });
    setCurrent(next);
    setJumpOpen(false);
  }

  function download() {
    const bytes = bytesRef.current;
    if (!bytes) return;
    const url = URL.createObjectURL(new Blob([bytes.slice()], { type: "application/pdf" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.click();
    URL.revokeObjectURL(url);
  }

  async function sharePdf() {
    const bytes = bytesRef.current;
    if (!bytes) return;
    const file = new File([bytes.slice()], name, { type: "application/pdf" });
    if (navigator.share && navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file] });
      return;
    }
    download();
  }

  function printPdf() {
    const bytes = bytesRef.current;
    if (!bytes) return;
    const url = URL.createObjectURL(new Blob([bytes.slice()], { type: "application/pdf" }));
    const frame = document.createElement("iframe");
    frame.className = "dm-print-frame";
    frame.src = url;
    document.body.appendChild(frame);
    frame.onload = () => {
      frame.contentWindow?.print();
      window.setTimeout(() => {
        frame.remove();
        URL.revokeObjectURL(url);
      }, 1000);
    };
  }

  return (
    <section className="dm-viewer">
      <div className="dm-appbar dm-appbar-back">
        <button type="button" className="dm-icon-btn" onClick={onClose} aria-label="Back">
          <ArrowLeft />
        </button>
        <h1>{name}</h1>
        <button type="button" className="dm-icon-btn" aria-label="Search text" onClick={() => setSearchOpen((open) => !open)}>
          <Search />
        </button>
        <button type="button" className="dm-icon-btn" aria-label="Viewer menu" onClick={() => setMenu(true)}>
          <span className="dm-kebab" aria-hidden="true" />
        </button>
      </div>
      {searchOpen ? (
        <label className="dm-name">
          Search text
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Find in this PDF" />
        </label>
      ) : null}
      {matchNote ? <p className="dm-banner">{matchNote}</p> : null}
      {searchOpen && !query.trim() ? (
        <p className="dm-banner">Search reads the text layer. A scanned picture has no text to find.</p>
      ) : null}
      <button type="button" className="dm-page-chip" onClick={() => { setJumpValue(String(current)); setJumpOpen(true); }}>
        {current} / {pdf?.numPages ?? "…"}
      </button>
      {error ? <p className="dm-scan-error dm-scan-error-dark">{error}</p> : null}
      {needPassword ? (
        <form
          className="dm-work-body"
          onSubmit={(event) => {
            event.preventDefault();
            if (!password.trim()) return;
            setAccepted(password);
            setPassword("");
          }}
        >
          <h2>Password required</h2>
          <p className="dm-banner">This PDF is encrypted. The original file will not be changed.</p>
          {badPassword ? <p className="dm-scan-error dm-scan-error-dark">The password entered is incorrect. Please try again.</p> : null}
          <label className="dm-name">
            Password
            <input type="password" value={password} autoComplete="off" onChange={(event) => setPassword(event.target.value)} />
          </label>
          <button type="submit" className="dm-btn">Open</button>
        </form>
      ) : (
        <div className="dm-viewer-scroll" ref={stageRef} />
      )}
      <div className="dm-viewer-tools">
        <button type="button" onClick={() => setZoom((value) => Math.max(1, Number((value - 0.25).toFixed(2))))} aria-label="Zoom out">
          −
        </button>
        <span>{Math.round(zoom * 100)}%</span>
        <button type="button" onClick={() => setZoom((value) => Math.min(5, Number((value + 0.25).toFixed(2))))} aria-label="Zoom in">
          +
        </button>
        <button type="button" onClick={() => setRotation((value) => (value + 90) % 360)} aria-label="Rotate view 90 degrees">
          <RotateCw size={18} />
        </button>
      </div>
      {jumpOpen ? (
        <div className="dm-sheet" role="presentation" onClick={() => setJumpOpen(false)}>
          <div className="dm-dialog" role="dialog" aria-modal="true" aria-labelledby="dm-jump-title" onClick={(event) => event.stopPropagation()}>
            <h2 id="dm-jump-title">Jump to page</h2>
            <label className="dm-name">
              Page number
              <input inputMode="numeric" value={jumpValue} onChange={(event) => setJumpValue(event.target.value.replace(/\D/g, ""))} />
            </label>
            <div className="dm-dialog-actions">
              <button type="button" className="dm-text-btn" onClick={() => setJumpOpen(false)}>Cancel</button>
              <button type="button" className="dm-btn" onClick={() => goTo(Number(jumpValue) || 1)}>Go</button>
            </div>
          </div>
        </div>
      ) : null}
      {menu ? (
        <div className="dm-sheet" role="presentation" onClick={() => setMenu(false)}>
          <div className="dm-dialog" role="dialog" aria-modal="true" aria-labelledby="dm-view-menu" onClick={(event) => event.stopPropagation()}>
            <h2 id="dm-view-menu">PDF</h2>
            <div className="dm-menu-list">
              <button type="button" onClick={() => { setMenu(false); void readDetails(bytesRef.current ?? new Uint8Array(), name, accepted || undefined).then(setDetails).catch((caught) => setError(caught instanceof Error ? caught.message : "Details are unavailable.")); }}>
                Details
              </button>
              {outline.length ? (
                <button type="button" onClick={() => { setMenu(false); setContentsOpen(true); }}>Contents</button>
              ) : null}
              <button type="button" onClick={() => { setMenu(false); printPdf(); }}><Printer size={16} /> Print</button>
              <button type="button" onClick={() => { setMenu(false); void sharePdf(); }}><Download size={16} /> Share</button>
              <button type="button" onClick={() => { setMenu(false); download(); }}><Download size={16} /> Export</button>
            </div>
            <button type="button" className="dm-text-btn" onClick={() => setMenu(false)}>Close</button>
          </div>
        </div>
      ) : null}
      {details ? (
        <div className="dm-sheet" role="presentation" onClick={() => setDetails(null)}>
          <div className="dm-dialog dm-dialog-tall" role="dialog" aria-modal="true" aria-labelledby="dm-detail-title" onClick={(event) => event.stopPropagation()}>
            <h2 id="dm-detail-title">Details</h2>
            <DetailList rows={details} />
            <div className="dm-dialog-actions">
              <button type="button" className="dm-text-btn" onClick={() => setDetails(null)}><X size={16} /> Close</button>
              <CopyButton rows={details} />
            </div>
          </div>
        </div>
      ) : null}
      {contentsOpen ? (
        <div className="dm-sheet" role="presentation" onClick={() => setContentsOpen(false)}>
          <div className="dm-dialog" role="dialog" aria-modal="true" aria-labelledby="dm-contents-title" onClick={(event) => event.stopPropagation()}>
            <h2 id="dm-contents-title">Contents</h2>
            <div className="dm-menu-list">
              {outline.map((item) => (
                <button key={`${item.title}-${item.page}`} type="button" onClick={() => { setContentsOpen(false); goTo(item.page); }}>
                  {item.title}
                  <small>Page {item.page}</small>
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}

export function DetailList({ rows }: { rows: DetailRow[] }) {
  return (
    <dl className="dm-meta">
      {rows.map((row) => (
        <div key={row.label}>
          <dt>{row.label}</dt>
          <dd>{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function CopyButton({ rows }: { rows: DetailRow[] }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="dm-btn"
      onClick={() => {
        const text = rows.map((row) => `${row.label}: ${row.value}`).join("\n");
        const area = document.createElement("textarea");
        area.value = text;
        document.body.appendChild(area);
        area.select();
        document.execCommand("copy");
        area.remove();
        setCopied(true);
      }}
    >
      {copied ? "Copied" : "Copy all info"}
    </button>
  );
}
