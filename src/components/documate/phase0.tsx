import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Eraser,
  Grid3x3,
  Home,
  Monitor,
  Moon,
  ScanLine,
  Search,
  Settings,
  Sun,
} from "lucide-react";
import type { PdfToolId } from "./pdf-workspace";
import type { Phase4Id } from "./phase4";
import type { Note, SavedFile } from "./phase4-ops";
import type { OfficeToolId } from "./office-ops";
import type { ImageToolId } from "./phase6-ops";
import {
  FILES_BACKUP_KEY,
  FILES_KEY,
  formatBytes,
  isLowStorage,
  parseLibrary,
  readFreeBytes,
  type FileSort,
  type LibraryFile,
} from "./phase5-ops";

const ScanFlow = lazy(() => import("./scan-flow").then((mod) => ({ default: mod.ScanFlow })));
const PdfWorkspace = lazy(() => import("./pdf-workspace").then((mod) => ({ default: mod.PdfWorkspace })));
const PdfViewer = lazy(() => import("./pdf-viewer").then((mod) => ({ default: mod.PdfViewer })));
const Phase4Screen = lazy(() => import("./phase4").then((mod) => ({ default: mod.Phase4Screen })));
const FileManager = lazy(() => import("./phase5").then((mod) => ({ default: mod.FileManager })));
const OfficeScreen = lazy(() => import("./office").then((mod) => ({ default: mod.OfficeScreen })));
const ImageToolScreen = lazy(() => import("./phase6").then((mod) => ({ default: mod.ImageToolScreen })));
const WatermarkStudio = lazy(() => import("./phase6").then((mod) => ({ default: mod.WatermarkStudio })));

type ThemeMode = "light" | "dark" | "system";
type Stage = "splash" | "onboarding" | "shell";
type Tab = "home" | "scan" | "tools" | "settings";
type StackName = "pdf" | "image" | "converters" | "more" | "files";
type IndexedFile = LibraryFile;

function pdfToolFromLabel(label: string): PdfToolId | null {
  const titles: Record<PdfToolId, string> = {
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
  const entry = (Object.entries(titles) as [PdfToolId, string][]).find(([, title]) => title === label);
  return entry?.[0] ?? null;
}

function phase4FromLabel(label: string): Phase4Id | null {
  if (label === "Image → PDF") return "image-pdf";
  if (label === "Text → PDF") return "text-pdf";
  if (label === "QR Scanner") return "qr";
  if (label === "Safe ZIP") return "zip";
  if (label === "Notes") return "notes";
  if (label === "OCR") return "ocr";
  return null;
}

function imageToolFromLabel(label: string): ImageToolId | null {
  if (label === "Compress") return "compress";
  if (label === "Resize") return "resize";
  if (label === "Crop") return "crop";
  if (label === "JPG ↔ PNG") return "convert";
  if (label === "Image Editor") return "editor";
  return null;
}

function officeFromLabel(label: string): OfficeToolId | null {
  if (label === "PDF → DOCX") return "pdf-docx";
  if (label === "PDF → XLSX") return "pdf-xlsx";
  if (label === "DOCX → PDF") return "docx-pdf";
  if (label === "XLSX → PDF") return "xlsx-pdf";
  return null;
}

function loadNotes(): Note[] {
  try {
    const parsed = JSON.parse(localStorage.getItem("documate.notes") || "[]") as Note[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

type ToolItem = {
  label: string;
  icon: string;
  enabled?: boolean;
  badge?: string;
};

const ONBOARD_KEY = "documate.onboardingComplete";
const THEME_KEY = "documate.themeMode";
const SORT_KEY = "documate.fileSort";
const NOTIFY_KEY = "documate.notifications";
const STARTER_IDS = new Set(["proposal", "invoice", "idcard", "contract"]);

const SEED_FILES: IndexedFile[] = [
  {
    id: "proposal",
    displayName: "Project_Proposal.pdf",
    sizeBytes: 1,
    sourceOperation: "Scan",
    kind: "pdf",
    sourceType: "app_private",
    status: "active",
    updatedAt: 1_700_000_004_000,
  },
  {
    id: "invoice",
    displayName: "Invoice_1042.pdf",
    sizeBytes: 1,
    sourceOperation: "Import",
    kind: "pdf",
    sourceType: "imported",
    status: "active",
    updatedAt: 1_700_000_003_000,
  },
  {
    id: "idcard",
    displayName: "Scan_ID_Card.jpg",
    sizeBytes: 1,
    sourceOperation: "Scan",
    kind: "image",
    sourceType: "app_private",
    status: "active",
    updatedAt: 1_700_000_002_000,
  },
  {
    id: "contract",
    displayName: "Contract_Draft.pdf",
    sizeBytes: 1,
    sourceOperation: "Import",
    kind: "pdf",
    sourceType: "imported",
    status: "active",
    updatedAt: 1_700_000_001_000,
  },
];

const ONBOARDING = [
  {
    title: "100% Offline & Private",
    body: "Your files are safe on your device.",
    art: "shield" as const,
  },
  {
    title: "Scan, Edit & Organize",
    body: "Manage your documents effortlessly.",
    art: "printer" as const,
  },
  {
    title: "Fast Local Conversions",
    body: "Convert and share without internet.",
    art: "convert" as const,
  },
];

const PDF_TOOLS: ToolItem[] = [
  { label: "Merge", icon: "merge" },
  { label: "Split", icon: "split" },
  { label: "Compress", icon: "compress" },
  { label: "Rotate Pages", icon: "rotate" },
  { label: "Reorder Pages", icon: "reorder" },
  { label: "Watermark", icon: "watermark" },
  { label: "Protect", icon: "protect" },
  { label: "Unlock", icon: "unlock" },
  { label: "Details/Metadata", icon: "details" },
  { label: "PDF Viewer", icon: "viewer" },
];

const IMAGE_TOOLS: ToolItem[] = [
  { label: "Compress", icon: "compress" },
  { label: "Resize", icon: "resize" },
  { label: "Crop", icon: "crop" },
  { label: "JPG ↔ PNG", icon: "swap" },
  { label: "Image Editor", icon: "editor" },
];

const CONVERTERS: ToolItem[] = [
  { label: "Image → PDF", icon: "imgpdf" },
  { label: "Text → PDF", icon: "textpdf" },
  { label: "PDF → DOCX", icon: "pdf" },
  { label: "PDF → XLSX", icon: "sheet" },
  { label: "DOCX → PDF", icon: "textpdf" },
  { label: "XLSX → PDF", icon: "sheet" },
];

const MORE_TOOLS: ToolItem[] = [
  { label: "File Manager", icon: "folder" },
  { label: "Notes", icon: "notes" },
  { label: "QR Scanner", icon: "qr" },
  { label: "Safe ZIP", icon: "zip" },
  { label: "OCR", icon: "ocr" },
  { label: "Watermark", icon: "watermark" },
];

function formatKb(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function fileIcon(kind: IndexedFile["kind"]): string {
  if (kind === "pdf") return "pdf";
  if (kind === "docx" || kind === "xlsx") return "textpdf";
  if (kind === "zip") return "zip";
  if (kind === "text") return "notes";
  return "image";
}

function keepLibrary(file: SavedFile): IndexedFile {
  return { ...file, sourceType: "app_private", status: "active", updatedAt: Date.now() };
}

async function starterPdf(title: string, lines: string[]): Promise<Uint8Array> {
  const { PDFDocument, StandardFonts } = await import("@cantoo/pdf-lib");
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  page.drawText(title, { x: 48, y: 780, size: 22, font });
  lines.forEach((line, index) => page.drawText(line, { x: 48, y: 730 - index * 24, size: 13, font }));
  return new Uint8Array(await doc.save());
}

async function starterJpeg(): Promise<Uint8Array> {
  const canvas = document.createElement("canvas");
  canvas.width = 900;
  canvas.height = 560;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Could not prepare the sample scan.");
  context.fillStyle = "#d9f5e8";
  context.fillRect(0, 0, 900, 560);
  context.fillStyle = "#ffffff";
  context.fillRect(70, 50, 760, 460);
  context.strokeStyle = "#087b57";
  context.lineWidth = 6;
  context.strokeRect(70, 50, 760, 460);
  context.fillStyle = "#173d30";
  context.font = "700 36px sans-serif";
  context.fillText("Sample ID card", 110, 140);
  context.font = "22px sans-serif";
  context.fillText("This scan is stored on this device.", 110, 190);
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((value) => (value ? resolve(value) : reject(new Error("Could not prepare the sample scan."))), "image/jpeg", 0.86);
  });
  return new Uint8Array(await blob.arrayBuffer());
}

async function starterBytes(id: string): Promise<Uint8Array> {
  if (id === "idcard") return starterJpeg();
  if (id === "invoice") return starterPdf("Invoice 1042", ["Amount due: 120", "Status: paid", "This file stays on this device."]);
  if (id === "contract") return starterPdf("Contract draft", ["This copy stays on this device.", "Nothing is uploaded.", "The original file is never overwritten."]);
  return starterPdf("Project proposal", ["DocuMate keeps this document on the device.", "Open and share stay offline.", "The original file is never overwritten."]);
}

async function attachStarterFiles(list: IndexedFile[]): Promise<IndexedFile[] | null> {
  const { loadBytes, loadPdfBytes, saveBytes, savePdf } = await import("./scan-engine");
  let changed = false;
  const next: IndexedFile[] = [];
  for (const file of list) {
    if (!STARTER_IDS.has(file.id)) {
      next.push(file);
      continue;
    }
    const saved = file.kind === "image" ? await loadBytes(file.id) : await loadPdfBytes(file.id);
    if (saved) {
      if (file.stored && file.sizeBytes === saved.byteLength) next.push(file);
      else {
        changed = true;
        next.push({ ...file, stored: true, sizeBytes: saved.byteLength, status: "active" });
      }
      continue;
    }
    const bytes = await starterBytes(file.id);
    if (file.kind === "image") await saveBytes(file.id, bytes);
    else await savePdf(file.id, bytes);
    changed = true;
    next.push({ ...file, stored: true, sizeBytes: bytes.byteLength, status: "active" });
  }
  return changed ? next : null;
}

function Ico({ name, small = false }: { name: string; small?: boolean }) {
  return <img className={small ? "dm-ico dm-ico-sm" : "dm-ico"} src={`/icons/${name}.webp`} alt="" width={small ? 44 : 64} height={small ? 44 : 64} decoding="async" loading={small ? "lazy" : "eager"} />;
}

function Mark({ small = false }: { small?: boolean }) {
  return <img className={small ? "dm-logo dm-logo-sm" : "dm-logo"} src="/icons/logo.webp" alt="" width={small ? 44 : 168} height={small ? 44 : 168} decoding="async" />;
}

function SearchField({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
}) {
  return (
    <label className="dm-search">
      <Search size={18} />
      <input value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} type="search" aria-label={placeholder} />
    </label>
  );
}

export function Phase0App() {
  const [stage, setStage] = useState<Stage>("splash");
  const [page, setPage] = useState(0);
  const [tab, setTab] = useState<Tab>("home");
  const [stack, setStack] = useState<StackName[]>([]);
  const [query, setQuery] = useState("");
  const [toolQuery, setToolQuery] = useState("");
  const [themeMode, setThemeMode] = useState<ThemeMode>("light");
  const [systemDark, setSystemDark] = useState(false);
  const [files, setFiles] = useState<IndexedFile[]>(SEED_FILES);
  const [dialog, setDialog] = useState<{ title: string; body: string } | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [viewer, setViewer] = useState<{ name: string; id: string } | null>(null);
  const [pdfTool, setPdfTool] = useState<PdfToolId | null>(null);
  const [phase4, setPhase4] = useState<Phase4Id | null>(null);
  const [imageTool, setImageTool] = useState<ImageToolId | null>(null);
  const [imageSeed, setImageSeed] = useState<string | null>(null);
  const [watermark, setWatermark] = useState(false);
  const [office, setOffice] = useState<OfficeToolId | null>(null);
  const [noteId, setNoteId] = useState<string | null>(null);
  const [notes, setNotes] = useState<Note[]>([]);
  const [fileSort, setFileSort] = useState<FileSort>("name");
  const [notify, setNotify] = useState(false);
  const [scanPages, setScanPages] = useState(0);
  const [resumeScan, setResumeScan] = useState(false);
  const [lowStorage, setLowStorage] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [freeLabel, setFreeLabel] = useState("Storage is checked on this device.");
  const [cameraLabel, setCameraLabel] = useState("Camera asks only when you scan.");

  useEffect(() => {
    let initial = SEED_FILES;
    try {
      const mode = localStorage.getItem(THEME_KEY);
      if (mode === "light" || mode === "dark" || mode === "system") setThemeMode(mode);
      const sort = localStorage.getItem(SORT_KEY);
      if (sort === "name" || sort === "date" || sort === "size") setFileSort(sort);
      const savedNotify = localStorage.getItem(NOTIFY_KEY) === "1";
      const alertsAllowed = typeof Notification !== "undefined" && Notification.permission === "granted";
      setNotify(savedNotify && alertsAllowed);
      if (savedNotify && !alertsAllowed) localStorage.removeItem(NOTIFY_KEY);
      const raw = localStorage.getItem(FILES_KEY);
      const backup = localStorage.getItem(FILES_BACKUP_KEY);
      if (!raw) {
        localStorage.setItem(FILES_KEY, JSON.stringify(SEED_FILES));
        localStorage.setItem(FILES_BACKUP_KEY, JSON.stringify(SEED_FILES));
      } else {
        const parsed = parseLibrary(raw);
        if (parsed) {
          initial = parsed;
          setFiles(parsed);
        } else {
          const restored = parseLibrary(backup);
          initial = restored ?? SEED_FILES;
          localStorage.setItem(FILES_KEY, JSON.stringify(initial));
          setFiles(initial);
          setDialog({
            title: "Index recovered",
            body: restored
              ? "The document index was damaged. The last backup was restored. Notes were not changed."
              : "The document index was damaged. The starter index was restored. Notes were not changed.",
          });
        }
      }
      setNotes(loadNotes());
    } catch {
      setDialog({
        title: "Index recovered",
        body: "Saved preferences could not be read. Documents and notes were left untouched.",
      });
    }
    let cancel = false;
    const later = window.setTimeout(() => {
      if (cancel) return;
      attachStarterFiles(initial)
        .then((next) => {
          if (cancel || !next) return;
          setFiles(next);
          const current = localStorage.getItem(FILES_KEY);
          if (current && parseLibrary(current)) localStorage.setItem(FILES_BACKUP_KEY, current);
          localStorage.setItem(FILES_KEY, JSON.stringify(next));
        })
        .catch(() => undefined);
      import("./scan-engine")
        .then((mod) => {
          mod.purgeTemps().catch(() => undefined);
          return mod.loadSession();
        })
        .then((pages) => {
          if (!cancel && pages) setScanPages(pages.length);
        })
        .catch(() => {
          if (!cancel) setScanPages(0);
        });
      readFreeBytes()
        .then((free) => {
          if (cancel || free == null) return;
          setFreeLabel(
            isLowStorage(free) ? "Less than 20 MB free. Free space before a large save." : `${formatBytes(free)} free in this browser.`,
          );
        })
        .catch(() => undefined);
      void import("./scan-flow");
    }, 600);
    const done = localStorage.getItem(ONBOARD_KEY) === "1";
    if (done) setStage("shell");
    const timer = done ? 0 : window.setTimeout(() => setStage("onboarding"), 240);
    return () => {
      cancel = true;
      window.clearTimeout(later);
      if (timer) window.clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => setSystemDark(media.matches);
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 2400);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const resolved = themeMode === "system" ? (systemDark ? "dark" : "light") : themeMode;
  const top = stack[stack.length - 1] ?? null;
  const showNav = stage === "shell" && tab !== "scan" && top === null && !viewer && !pdfTool && !phase4 && !imageTool && !watermark && !office;

  const visibleFiles = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const matched = needle ? files.filter((file) => file.displayName.toLowerCase().includes(needle)) : files;
    const noteHits = needle
      ? notes.filter((note) => note.title.toLowerCase().includes(needle) || note.body.toLowerCase().includes(needle)).slice(0, 5)
      : [];
    return { files: matched.slice(0, 10), noteHits };
  }, [files, notes, query]);

  function finishOnboarding() {
    localStorage.setItem(ONBOARD_KEY, "1");
    setStage("shell");
    setTab("home");
  }

  function openStack(name: StackName) {
    setToolQuery("");
    setStack((current) => [...current, name]);
  }

  function chooseTheme(mode: ThemeMode) {
    setThemeMode(mode);
    localStorage.setItem(THEME_KEY, mode);
  }

  function remember(next: IndexedFile[]) {
    setFiles(next);
    try {
      const current = localStorage.getItem(FILES_KEY);
      if (current && parseLibrary(current)) localStorage.setItem(FILES_BACKUP_KEY, current);
      localStorage.setItem(FILES_KEY, JSON.stringify(next));
    } catch {
      setDialog({
        title: "Could not update the index",
        body: "The files already saved were not deleted. Notes were not changed.",
      });
    }
  }

  function resetPrefs() {
    setThemeMode("light");
    localStorage.setItem(THEME_KEY, "light");
    setFileSort("name");
    localStorage.removeItem(SORT_KEY);
    setNotify(false);
    localStorage.removeItem(NOTIFY_KEY);
    setConfirmReset(false);
    setToast("Preferences reset. Documents, notes, and onboarding were kept.");
  }

  async function toggleNotify() {
    if (notify) {
      setNotify(false);
      localStorage.removeItem(NOTIFY_KEY);
      return;
    }
    if (!("Notification" in window)) {
      setDialog({
        title: "Notifications",
        body: "This browser cannot show alerts. On iPhone, add DocuMate to the Home Screen, then turn notifications on here. Nothing is uploaded.",
      });
      return;
    }
    const result = await Notification.requestPermission();
    if (result !== "granted") {
      setNotify(false);
      localStorage.removeItem(NOTIFY_KEY);
      setDialog({
        title: "Notifications",
        body:
          result === "denied"
            ? "Notifications are blocked for this site. Allow them in the browser site settings, then turn this on again. Nothing is uploaded."
            : "DocuMate will not send alerts until you allow notifications. Nothing is uploaded.",
      });
      return;
    }
    setNotify(true);
    localStorage.setItem(NOTIFY_KEY, "1");
  }

  async function checkCamera() {
    try {
      const status = await navigator.permissions.query({ name: "camera" as PermissionName });
      setCameraLabel(
        status.state === "granted" ? "Camera allowed" : status.state === "denied" ? "Camera blocked in the browser" : "Camera will ask when you scan",
      );
      if (status.state === "denied") {
        setDialog({
          title: "Camera blocked",
          body: "Allow the camera for this site in the browser settings, then open Scan again. Gallery import still works without the camera.",
        });
      }
    } catch {
      setCameraLabel("Camera will ask when you scan");
    }
  }

  async function openFile(file: IndexedFile) {
    if (file.stored && file.kind === "pdf") {
      setViewer({ name: file.displayName, id: file.id });
      return;
    }
    if (file.stored && file.kind === "image") {
      setImageSeed(file.id);
      setImageTool("editor");
      return;
    }
    if (file.stored) {
      const { loadBytes } = await import("./scan-engine");
      const bytes = await loadBytes(file.id);
      if (!bytes) {
        setDialog({
          title: file.displayName,
          body: "This saved copy could not be opened. The original file was not changed.",
        });
        return;
      }
      const type =
        file.kind === "zip"
          ? "application/zip"
          : file.kind === "text"
            ? "text/plain"
            : file.kind === "docx"
              ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
              : file.kind === "xlsx"
                ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                : "image/png";
      const url = URL.createObjectURL(new Blob([bytes], { type }));
      const link = document.createElement("a");
      link.href = url;
      link.download = file.displayName;
      link.click();
      URL.revokeObjectURL(url);
      return;
    }
    setDialog({
      title: file.displayName,
      body: `${formatKb(file.sizeBytes)} · ${file.sourceOperation}. This copy is only an index entry. A saved scan opens its own PDF, and the source is never overwritten.`,
    });
  }

  function openTool(label: string) {
    if (label === "File Manager") {
      openStack("files");
      return;
    }
    const pdfToolId = top === "pdf" ? pdfToolFromLabel(label) : null;
    if (pdfToolId) {
      setPdfTool(pdfToolId);
      return;
    }
    const phase4Id = phase4FromLabel(label);
    if (phase4Id) {
      setNoteId(null);
      setPhase4(phase4Id);
      return;
    }
    const imageId = top === "image" ? imageToolFromLabel(label) : null;
    if (imageId) {
      setImageSeed(null);
      setImageTool(imageId);
      return;
    }
    if (label === "Watermark" && top === "more") {
      setWatermark(true);
      return;
    }
    const officeId = top === "converters" ? officeFromLabel(label) : null;
    if (officeId) {
      setOffice(officeId);
      return;
    }
    setDialog({
      title: label,
      body: "This screen is ready. The offline action runs in a later phase, so your original file is never overwritten.",
    });
  }

  function saveCreated(created: IndexedFile[], replaced?: LibraryFile[]) {
    const updates = new Map((replaced ?? []).map((file) => [file.id, file]));
    remember([...created, ...files.map((file) => updates.get(file.id) ?? file)]);
  }

  return (
    <div className="dm-root" data-theme={resolved}>
      <div className="dm-app">
        {stage === "splash" ? <Splash /> : null}
        {stage === "onboarding" ? (
          <Onboarding
            page={page}
            onPage={setPage}
            onBack={() => setPage((value) => Math.max(0, value - 1))}
            onNext={() => {
              if (page === ONBOARDING.length - 1) finishOnboarding();
              else setPage((value) => value + 1);
            }}
            onSkip={finishOnboarding}
          />
        ) : null}
        {stage === "shell" && top === null && tab === "home" && !viewer && !phase4 && !imageTool && !watermark && !office ? (
          <HomeScreen
            query={query}
            onQuery={setQuery}
            files={visibleFiles.files}
            notes={visibleFiles.noteHits}
            onScan={() => setTab("scan")}
            onOpen={openStack}
            onFile={(file) => void openFile(file)}
            onNote={(id) => {
              setNoteId(id);
              setPhase4("notes");
            }}
          />
        ) : null}
        {stage === "shell" && top === null && tab === "tools" && !viewer && !phase4 && !imageTool && !watermark && !office && !pdfTool ? (
          <ToolsHub onOpen={openStack} />
        ) : null}
        {stage === "shell" && top === null && tab === "settings" && !viewer && !phase4 && !imageTool && !watermark && !office && !pdfTool ? (
          <SettingsScreen
            mode={themeMode}
            onMode={chooseTheme}
            onClear={() => setConfirmClear(true)}
            onReset={() => setConfirmReset(true)}
            notify={notify}
            onNotify={() => void toggleNotify()}
            freeLabel={freeLabel}
            cameraLabel={cameraLabel}
            onCamera={() => void checkCamera()}
            onInfo={(title, body) => setDialog({ title, body })}
          />
        ) : null}
        {stage === "shell" && top === null && tab === "scan" && !viewer ? (
          <Suspense fallback={<ScanHold />}>
          <ScanFlow
            existingNames={files.map((file) => file.displayName)}
            resume={resumeScan}
            onLowStorage={() => setLowStorage(true)}
            onClose={() => {
              setResumeScan(false);
              setTab("home");
            }}
            onSaved={(file) => {
              remember([file, ...files]);
              setResumeScan(false);
              setScanPages(0);
              setTab("home");
              setToast(`Saved as ${file.displayName}. The source photo was not changed.`);
            }}
          />
          </Suspense>
        ) : null}
        {stage === "shell" && top === "files" && !viewer && !pdfTool && !phase4 && !imageTool && !watermark && !office ? (
          <Suspense fallback={<p className="dm-empty">Opening…</p>}>
          <FileManager
            files={files}
            sort={fileSort}
            onSort={(mode) => {
              setFileSort(mode);
              localStorage.setItem(SORT_KEY, mode);
            }}
            onBack={() => setStack((current) => current.slice(0, -1))}
            onOpen={(file) => void openFile(file)}
            onChange={remember}
            onLowStorage={() => setLowStorage(true)}
          />
          </Suspense>
        ) : null}
        {stage === "shell" && top && top !== "files" && !viewer && !pdfTool && !phase4 && !imageTool && !watermark && !office ? (
          <StackedScreen
            name={top}
            query={toolQuery}
            onQuery={setToolQuery}
            files={files}
            onBack={() => setStack((current) => current.slice(0, -1))}
            onOpenTool={openTool}
            onFile={(file) => void openFile(file)}
          />
        ) : null}
        {stage === "shell" && pdfTool && !viewer ? (
          <Suspense fallback={<p className="dm-empty">Opening…</p>}>
          <PdfWorkspace
            tool={pdfTool}
            files={files}
            existingNames={files.map((file) => file.displayName)}
            onClose={() => setPdfTool(null)}
            onSaved={(created) => {
              saveCreated(created);
              setToast(
                created.length === 1
                  ? `Saved as ${created[0].displayName}. The original was not changed.`
                  : `Saved ${created.length} PDFs. Originals were not changed.`,
              );
            }}
            onOpen={(file) => {
              setPdfTool(null);
              void openFile(file);
            }}
          />
          </Suspense>
        ) : null}
        {stage === "shell" && phase4 && !viewer && !imageTool ? (
          <Suspense fallback={<p className="dm-empty">Opening…</p>}>
          <Phase4Screen
            tool={phase4}
            existing={files}
            noteId={noteId}
            onClose={() => {
              setPhase4(null);
              setNoteId(null);
            }}
            onSaved={(created, replaced) => saveCreated(created.map(keepLibrary), replaced)}
            onOpen={(file) => {
              setPhase4(null);
              void openFile(keepLibrary(file));
            }}
            onNotes={setNotes}
          />
          </Suspense>
        ) : null}
        {stage === "shell" && imageTool ? (
          <Suspense fallback={<p className="dm-empty">Opening…</p>}>
          <ImageToolScreen
            tool={imageTool}
            seedId={imageSeed}
            existing={files}
            onClose={() => {
              setImageTool(null);
              setImageSeed(null);
            }}
            onSaved={(created) => {
              saveCreated(created);
              setToast(`Saved as ${created[0]?.displayName ?? "image"}. The original was not changed.`);
            }}
          />
          </Suspense>
        ) : null}
        {stage === "shell" && watermark ? (
          <Suspense fallback={<p className="dm-empty">Opening…</p>}>
          <WatermarkStudio
            existing={files}
            onClose={() => setWatermark(false)}
            onSaved={(created) => {
              saveCreated(created);
              setToast(`Saved as ${created[0]?.displayName ?? "file"}. The original was not changed.`);
            }}
          />
          </Suspense>
        ) : null}
        {stage === "shell" && office ? (
          <Suspense fallback={<p className="dm-empty">Opening…</p>}>
          <OfficeScreen
            tool={office}
            existing={files}
            onClose={() => setOffice(null)}
            onSaved={(created) => {
              saveCreated(created.map(keepLibrary));
              setToast(`Saved as ${created[0]?.displayName ?? "file"}. The original was not changed.`);
            }}
            onOpen={(file) => {
              setOffice(null);
              void openFile(keepLibrary(file));
            }}
          />
          </Suspense>
        ) : null}
        {viewer ? (
          <Suspense fallback={<p className="dm-empty">Opening…</p>}>
            <PdfViewer id={viewer.id} name={viewer.name} onClose={() => setViewer(null)} />
          </Suspense>
        ) : null}
        {showNav ? <BottomNav tab={tab} onTab={setTab} /> : null}
        {dialog ? (
          <div className="dm-sheet" role="presentation" onClick={() => setDialog(null)}>
            <div className="dm-dialog" role="dialog" aria-modal="true" aria-labelledby="dm-dialog-title" onClick={(event) => event.stopPropagation()}>
              <h2 id="dm-dialog-title">{dialog.title}</h2>
              <p>{dialog.body}</p>
              <div className="dm-dialog-actions">
                <button type="button" className="dm-btn" onClick={() => setDialog(null)}>
                  OK
                </button>
              </div>
            </div>
          </div>
        ) : null}
        {confirmClear ? (
          <div className="dm-sheet" role="presentation">
            <div className="dm-dialog" role="dialog" aria-modal="true" aria-labelledby="dm-clear-title">
              <h2 id="dm-clear-title">Clear Cache?</h2>
              <p>This will not delete your documents.</p>
              <div className="dm-dialog-actions">
                <button type="button" className="dm-text-btn" onClick={() => setConfirmClear(false)}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="dm-btn"
                  onClick={() => {
                    setConfirmClear(false);
                    import("./scan-engine")
                      .then((mod) => mod.purgeTemps())
                      .then((count) => setToast(count ? `Removed ${count} temporary files. Documents and notes were kept.` : "No temporary files to remove. Documents and notes were kept."))
                      .catch(() => setToast("Temporary files could not be cleared. Documents were not changed."));
                  }}
                >
                  Clear
                </button>
              </div>
            </div>
          </div>
        ) : null}
        {scanPages > 0 && stage === "shell" && tab === "home" && !dialog ? (
          <div className="dm-sheet" role="presentation">
            <div className="dm-dialog" role="dialog" aria-modal="true" aria-labelledby="dm-boot-recover">
              <h2 id="dm-boot-recover">Unfinished scan</h2>
              <p>Pages from the last scan are still on this device. Resume or discard them. Nothing is uploaded.</p>
              <div className="dm-dialog-actions">
                <button
                  type="button"
                  className="dm-text-btn"
                  onClick={() => {
                    import("./scan-engine").then((mod) => mod.clearSession()).catch(() => undefined);
                    setScanPages(0);
                  }}
                >
                  Discard
                </button>
                <button
                  type="button"
                  className="dm-btn"
                  onClick={() => {
                    setResumeScan(true);
                    setScanPages(0);
                    setTab("scan");
                  }}
                >
                  Resume
                </button>
              </div>
            </div>
          </div>
        ) : null}
        {lowStorage ? (
          <div className="dm-sheet" role="presentation">
            <div className="dm-dialog" role="dialog" aria-modal="true" aria-labelledby="dm-low-title">
              <h2 id="dm-low-title">Low storage</h2>
              <p>Less than 20 MB is free. Free some space, then try again. Existing documents were not changed.</p>
              <div className="dm-dialog-actions">
                <button type="button" className="dm-btn" onClick={() => setLowStorage(false)}>
                  OK
                </button>
              </div>
            </div>
          </div>
        ) : null}
        {confirmReset ? (
          <div className="dm-sheet" role="presentation">
            <div className="dm-dialog" role="dialog" aria-modal="true" aria-labelledby="dm-reset-title">
              <h2 id="dm-reset-title">Reset preferences?</h2>
              <p>Theme, sort, and notification settings return to defaults. Documents and notes stay.</p>
              <div className="dm-dialog-actions">
                <button type="button" className="dm-text-btn" onClick={() => setConfirmReset(false)}>
                  Cancel
                </button>
                <button type="button" className="dm-btn" onClick={resetPrefs}>
                  Reset
                </button>
              </div>
            </div>
          </div>
        ) : null}
        {toast ? (
          <div className="dm-toast" role="status" aria-live="polite">
            {toast}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function ScanHold() {
  return (
    <section className="dm-scan">
      <div className="dm-finder">
        <p className="dm-finder-copy">Tap to open the camera.</p>
      </div>
      <div className="dm-scan-bottom">
        <span className="dm-round">Gallery</span>
        <span className="dm-shutter" aria-hidden="true">
          <span />
        </span>
        <span className="dm-round">Pages</span>
      </div>
    </section>
  );
}

function Splash() {
  return (
    <section className="dm-splash">
      <Mark />
      <h1>DocuMate</h1>
      <p>All-in-One Document Utility App</p>
      <div className="dm-spinner" aria-hidden="true" />
      <div className="dm-loading">Loading...</div>
    </section>
  );
}

function Onboarding({
  page,
  onPage,
  onBack,
  onNext,
  onSkip,
}: {
  page: number;
  onPage: (page: number) => void;
  onBack: () => void;
  onNext: () => void;
  onSkip: () => void;
}) {
  const item = ONBOARDING[page];
  const last = page === ONBOARDING.length - 1;
  return (
    <section className="dm-onboard">
      <div className="dm-onboard-top">
        {page > 0 ? (
          <button type="button" className="dm-icon-btn" onClick={onBack} aria-label="Back">
            <ArrowLeft />
          </button>
        ) : (
          <span />
        )}
        <button type="button" className="dm-text-btn" onClick={onSkip}>
          Skip
        </button>
      </div>
      <div className="dm-onboard-body">
        <div className="dm-art">
          <img src={`/icons/${item.art}.webp`} alt="" width={180} height={180} decoding="async" />
        </div>
        <h2>{item.title}</h2>
        <p className="dm-lead">{item.body}</p>
      </div>
      <div className="dm-dots" role="tablist" aria-label="Onboarding">
        {ONBOARDING.map((entry, index) => (
          <button
            key={entry.title}
            type="button"
            className={index === page ? "dm-dot dm-dot-on" : "dm-dot"}
            aria-label={entry.title}
            onClick={() => onPage(index)}
          />
        ))}
      </div>
      <button type="button" className="dm-btn" onClick={onNext}>
        {last ? "Get Started" : "Next"}
      </button>
    </section>
  );
}

function HomeScreen({
  query,
  onQuery,
  files,
  notes,
  onScan,
  onOpen,
  onFile,
  onNote,
}: {
  query: string;
  onQuery: (value: string) => void;
  files: IndexedFile[];
  notes: Note[];
  onScan: () => void;
  onOpen: (name: StackName) => void;
  onFile: (file: IndexedFile) => void;
  onNote: (id: string) => void;
}) {
  return (
    <section className="dm-screen">
      <div className="dm-brand-row">
        <Mark small />
        <strong>DocuMate</strong>
      </div>
      <h2 className="dm-hello">Hello, Welcome Back!</h2>
      <SearchField value={query} onChange={onQuery} placeholder="Search files..." />
      <button type="button" className="dm-hero" onClick={onScan}>
        <span className="dm-hero-ico">
          <img src="/icons/printer.webp" alt="" width={48} height={48} decoding="async" />
        </span>
        <span className="dm-hero-copy">
          <strong>Scan</strong>
          <span>Scan Documents</span>
        </span>
        <span className="dm-hero-go">
          <ArrowRight />
        </span>
      </button>
      <div className="dm-cats">
        <Cat label="PDF Tools" icon="pdf" onClick={() => onOpen("pdf")} />
        <Cat label="Image Tools" icon="image" onClick={() => onOpen("image")} />
        <Cat label="Converters" icon="convert" onClick={() => onOpen("converters")} />
        <Cat label="More Tools" icon="more" onClick={() => onOpen("more")} />
      </div>
      <div className="dm-section">
        <div className="dm-row-between">
          <h3 className="dm-block-title">Recent Files</h3>
          <button type="button" className="dm-text-btn" onClick={() => onOpen("files")}>
            See All
          </button>
        </div>
        {files.length === 0 ? (
          <p className="dm-empty">{query.trim() ? "No matching documents." : "No documents yet. Scan or import a file to see it here."}</p>
        ) : (
          files.map((file) => (
            <button key={file.id} type="button" className="dm-file" onClick={() => onFile(file)}>
              <Ico name={fileIcon(file.kind)} small />
              <span>
                <strong>{file.displayName}</strong>
                <small>{formatKb(file.sizeBytes)}</small>
              </span>
            </button>
          ))
        )}
        {notes.map((note) => (
          <button key={note.id} type="button" className="dm-file" onClick={() => onNote(note.id)}>
            <Ico name="notes" small />
            <span>
              <strong>{note.title || "Untitled Note"}</strong>
              <small>Note</small>
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}

function Cat({ label, icon, onClick }: { label: string; icon: string; onClick: () => void }) {
  return (
    <button type="button" className="dm-cat" onClick={onClick}>
      <Ico name={icon} />
      {label}
    </button>
  );
}

function ToolsHub({ onOpen }: { onOpen: (name: StackName) => void }) {
  const cards: { label: string; name: StackName; icon: string }[] = [
    { label: "PDF Tools", name: "pdf", icon: "pdf" },
    { label: "Image Tools", name: "image", icon: "image" },
    { label: "Converters", name: "converters", icon: "convert" },
    { label: "More Tools", name: "more", icon: "more" },
  ];
  return (
    <section className="dm-screen">
      <div className="dm-appbar">
        <h1>Tools</h1>
      </div>
      <div className="dm-hub-grid">
        {cards.map((card) => (
          <button key={card.name} type="button" className="dm-hub-card" onClick={() => onOpen(card.name)}>
            <Ico name={card.icon} />
            <strong>{card.label}</strong>
          </button>
        ))}
      </div>
    </section>
  );
}

function StackedScreen({
  name,
  query,
  onQuery,
  files,
  onBack,
  onOpenTool,
  onFile,
}: {
  name: StackName;
  query: string;
  onQuery: (value: string) => void;
  files: IndexedFile[];
  onBack: () => void;
  onOpenTool: (label: string) => void;
  onFile: (file: IndexedFile) => void;
}) {
  const title =
    name === "pdf"
      ? "PDF Tools"
      : name === "image"
        ? "Image Tools"
        : name === "converters"
          ? "Converters"
          : name === "more"
            ? "More Tools"
            : "File Manager";
  const tools = name === "pdf" ? PDF_TOOLS : name === "image" ? IMAGE_TOOLS : name === "converters" ? CONVERTERS : MORE_TOOLS;
  const visible = tools.filter((tool) => tool.label.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <section className="dm-screen">
      <div className="dm-appbar dm-appbar-back">
        <button type="button" className="dm-icon-btn" onClick={onBack} aria-label="Back">
          <ArrowLeft />
        </button>
        <h1>{title}</h1>
      </div>
      {name === "files" ? (
        files.length === 0 ? (
          <p className="dm-empty">No indexed documents yet.</p>
        ) : (
          <div className="dm-list">
            {files.map((file) => (
              <button key={file.id} type="button" className="dm-file" onClick={() => onFile(file)}>
                <Ico name={fileIcon(file.kind)} small />
                <span>
                  <strong>{file.displayName}</strong>
                  <small>{file.sourceOperation}</small>
                </span>
              </button>
            ))}
          </div>
        )
      ) : (
        <>
          <SearchField value={query} onChange={onQuery} placeholder="Search tools..." />
          <div className="dm-tool-grid">
            {visible.length === 0 ? <p className="dm-empty">No tools match.</p> : null}
            {visible.map((tool) =>
              tool.enabled === false ? (
                <div key={tool.label} className="dm-tool-card dm-tool-off" aria-disabled="true">
                  <Ico name={tool.icon} />
                  <strong>{tool.label}</strong>
                  {tool.badge ? <small>{tool.badge}</small> : null}
                </div>
              ) : (
                <button key={tool.label} type="button" className="dm-tool-card" onClick={() => onOpenTool(tool.label)}>
                  <Ico name={tool.icon} />
                  <strong>{tool.label}</strong>
                </button>
              ),
            )}
          </div>
        </>
      )}
    </section>
  );
}

function SettingsScreen({
  mode,
  onMode,
  onClear,
  onReset,
  notify,
  onNotify,
  freeLabel,
  cameraLabel,
  onCamera,
  onInfo,
}: {
  mode: ThemeMode;
  onMode: (mode: ThemeMode) => void;
  onClear: () => void;
  onReset: () => void;
  notify: boolean;
  onNotify: () => void;
  freeLabel: string;
  cameraLabel: string;
  onCamera: () => void;
  onInfo: (title: string, body: string) => void;
}) {
  return (
    <section className="dm-screen dm-settings">
      <div className="dm-appbar">
        <h1>Settings</h1>
      </div>
      <h2>Appearance</h2>
      <div className="dm-seg" role="group" aria-label="Appearance">
        {(
          [
            ["light", "Light", <Sun key="sun" size={16} />],
            ["dark", "Dark", <Moon key="moon" size={16} />],
            ["system", "System", <Monitor key="system" size={16} />],
          ] as const
        ).map(([value, label, icon]) => (
          <button key={value} type="button" aria-pressed={mode === value} onClick={() => onMode(value)}>
            {icon}
            {label}
          </button>
        ))}
      </div>
      <h2>Storage</h2>
      <p className="dm-note">{freeLabel}</p>
      <button type="button" className="dm-setting" onClick={onClear}>
        <span className="dm-soft">
          <Eraser />
        </span>
        <span>
          <strong>Clear Cache</strong>
          <small className="dm-note">Removes temporary files only. Documents and notes stay.</small>
        </span>
      </button>
      <h2>Permissions</h2>
      <button type="button" className="dm-setting" onClick={onCamera}>
        <span>
          <strong>Camera</strong>
          <small className="dm-note">{cameraLabel}</small>
        </span>
      </button>
      <button type="button" className="dm-setting" aria-pressed={notify} onClick={onNotify}>
        <span>
          <strong>Task notifications</strong>
          <small className="dm-note">{notify ? "On. Alerts stay on this device." : "Off. DocuMate does not upload anything."}</small>
        </span>
      </button>
      <h2>Privacy</h2>
      <button
        type="button"
        className="dm-setting"
        onClick={() => onInfo("Language", "The app language is English. English and Urdu recognition are chosen inside OCR. No other language is included.")}
      >
        <span>
          <strong>Language</strong>
          <small className="dm-note">English</small>
        </span>
      </button>
      <button
        type="button"
        className="dm-setting"
        onClick={() =>
          onInfo(
            "Privacy",
            "DocuMate is offline by default. There is no account, no analytics, and no cloud sync. Files you pick stay in this browser until you delete them.",
          )
        }
      >
        <span>
          <strong>Privacy</strong>
          <small className="dm-note">Offline. No account.</small>
        </span>
      </button>
      <button
        type="button"
        className="dm-setting"
        onClick={() =>
          onInfo(
            "About DocuMate",
            "DocuMate is an offline document utility. Scan, PDF tools, image tools, Word and Excel converters, QR, ZIP, notes, watermark, and English/Urdu OCR run on this device. There is no account and no cloud.",
          )
        }
      >
        <span>
          <strong>About</strong>
          <small className="dm-note">Offline document utility</small>
        </span>
      </button>
      <button
        type="button"
        className="dm-setting"
        onClick={() =>
          onInfo(
            "Open source notices",
            "This preview uses pdf-lib, PDF.js, fflate, tesseract.js, and qrcode. Those libraries stay on the device with the app.",
          )
        }
      >
        <span>
          <strong>Licenses</strong>
          <small className="dm-note">Local libraries only</small>
        </span>
      </button>
      <button type="button" className="dm-setting" onClick={onReset}>
        <span>
          <strong>Reset preferences</strong>
          <small className="dm-note">Does not delete documents or notes.</small>
        </span>
      </button>
    </section>
  );
}

function BottomNav({ tab, onTab }: { tab: Tab; onTab: (tab: Tab) => void }) {
  return (
    <nav className="dm-nav" aria-label="Primary">
      <button type="button" className={tab === "home" ? "dm-tab dm-tab-on" : "dm-tab"} onClick={() => onTab("home")}>
        <Home size={22} />
        Home
      </button>
      <button type="button" className={tab === "scan" ? "dm-tab dm-tab-on" : "dm-tab"} onClick={() => onTab("scan")}>
        <span className="dm-scan-mark">
          <ScanLine size={16} strokeWidth={2.25} />
        </span>
        Scan
      </button>
      <button type="button" className={tab === "tools" ? "dm-tab dm-tab-on" : "dm-tab"} onClick={() => onTab("tools")}>
        <Grid3x3 size={22} />
        Tools
      </button>
      <button type="button" className={tab === "settings" ? "dm-tab dm-tab-on" : "dm-tab"} onClick={() => onTab("settings")}>
        <Settings size={22} />
        Settings
      </button>
    </nav>
  );
}
