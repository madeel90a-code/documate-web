import { useEffect, useRef, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { storeOutput, uniqueName } from "./phase4-ops";
import { deleteStored, loadBytes, loadPdfBytes } from "./scan-engine";
import {
  FILE_PAGE_SIZE,
  formatBytes,
  inferSource,
  isHiddenPath,
  kindFromBytes,
  queryFiles,
  sourceLabel,
  validateRename,
  type FileCategory,
  type FileSort,
  type LibraryFile,
} from "./phase5-ops";

const CATEGORIES: { id: FileCategory; label: string }[] = [
  { id: "all", label: "All Indexed" },
  { id: "outputs", label: "DocuMate Outputs" },
  { id: "documents", label: "Documents" },
  { id: "pictures", label: "Pictures" },
  { id: "downloads", label: "Downloads" },
];

function fileIcon(kind: LibraryFile["kind"]): string {
  if (kind === "pdf") return "pdf";
  if (kind === "docx" || kind === "xlsx") return "textpdf";
  if (kind === "zip") return "zip";
  if (kind === "text") return "notes";
  return "image";
}

export function FileManager({
  files,
  sort,
  onSort,
  onBack,
  onOpen,
  onChange,
  onLowStorage,
}: {
  files: LibraryFile[];
  sort: FileSort;
  onSort: (sort: FileSort) => void;
  onBack: () => void;
  onOpen: (file: LibraryFile) => void;
  onChange: (files: LibraryFile[]) => void;
  onLowStorage: () => void;
}) {
  const importRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);
  const [category, setCategory] = useState<FileCategory>("all");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(FILE_PAGE_SIZE);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState<LibraryFile | null>(null);
  const [details, setDetails] = useState<LibraryFile | null>(null);
  const [rename, setRename] = useState<LibraryFile | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [renameError, setRenameError] = useState<string | null>(null);
  const [remove, setRemove] = useState<LibraryFile | null>(null);
  const [missing, setMissing] = useState<LibraryFile | null>(null);
  const [revoked, setRevoked] = useState<LibraryFile | null>(null);

  useEffect(() => {
    folderRef.current?.setAttribute("webkitdirectory", "");
    folderRef.current?.setAttribute("directory", "");
  }, []);

  useEffect(() => {
    const open = menu || details || rename || remove || missing || revoked;
    if (!open) return;
    const node = document.querySelector(".dm-screen .dm-dialog button, .dm-screen .dm-dialog input");
    if (node instanceof HTMLElement) node.focus();
  }, [menu, details, rename, remove, missing, revoked]);

  const result = queryFiles(files, { category, query, sort, limit });

  function readCopy(file: LibraryFile) {
    return file.kind === "pdf" ? loadPdfBytes(file.id) : loadBytes(file.id);
  }

  function patch(next: LibraryFile) {
    onChange(files.map((file) => (file.id === next.id ? next : file)));
  }

  async function openFile(file: LibraryFile) {
    if (file.status === "revoked") {
      setRevoked(file);
      return;
    }
    if (file.stored) {
      const bytes = await readCopy(file);
      if (!bytes) {
        const status = inferSource(file) === "saf_tree" ? "revoked" : "stale";
        const updated = { ...file, status } as LibraryFile;
        patch(updated);
        if (status === "revoked") setRevoked(updated);
        else setMissing(updated);
        return;
      }
    }
    onOpen(file);
  }

  async function ingest(list: FileList | null, source: LibraryFile["sourceType"], operation: string) {
    if (!list?.length) return;
    setBusy(true);
    setNotice(null);
    try {
      const created: LibraryFile[] = [];
      let skipped = 0;
      const names = files.map((file) => file.displayName);
      const chosen = Array.from(list).filter((file) => !isHiddenPath(file.webkitRelativePath || file.name)).slice(0, 40);
      if (chosen.length < list.length) skipped += list.length - chosen.length;
      for (const file of chosen) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const kind = kindFromBytes(file.name, bytes);
        if (!kind) {
          skipped += 1;
          continue;
        }
        const base = file.name.split(/[/\\]/).pop() || "Document";
        const ext = kind === "pdf" ? ".pdf" : kind === "zip" ? ".zip" : kind === "text" ? ".txt" : kind === "docx" ? ".docx" : kind === "xlsx" ? ".xlsx" : base.toLowerCase().endsWith(".png") ? ".png" : ".jpg";
        const saved = await storeOutput(bytes, uniqueName(base, ext, names), operation, kind);
        names.push(saved.displayName);
        created.push({ ...saved, sourceType: source, status: "active", updatedAt: Date.now() });
      }
      if (created.length) onChange([...created, ...files]);
      if (!created.length) {
        setNotice("This file type is not supported. Choose a PDF, JPG, PNG, TXT, ZIP, DOCX, or XLSX. Legacy DOC and XLS stay unsupported.");
      } else if (skipped) {
        setNotice(`${created.length} saved. ${skipped} skipped. Hidden files and unsupported types stay out. Originals were not changed.`);
      } else {
        setNotice(`${created.length} saved in DocuMate. The originals were not changed.`);
      }
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Could not import those files.";
      if (message.startsWith("Not enough free space")) onLowStorage();
      setNotice(message);
    } finally {
      setBusy(false);
      if (importRef.current) importRef.current.value = "";
      if (folderRef.current) folderRef.current.value = "";
    }
  }

  async function refresh() {
    setBusy(true);
    let attention = 0;
    const next = [];
    for (const file of files) {
      if (!file.stored) {
        next.push(file);
        continue;
      }
      const bytes = await readCopy(file);
      if (bytes && file.status !== "active") {
        next.push({ ...file, status: "active" as const });
        continue;
      }
      if (!bytes) {
        attention += 1;
        next.push({ ...file, status: inferSource(file) === "saf_tree" ? ("revoked" as const) : ("stale" as const) });
        continue;
      }
      next.push(file);
    }
    onChange(next);
    setNotice(attention ? `${attention} files need attention. Nothing outside DocuMate was scanned.` : "Index checked. Documents are still on this device.");
    setBusy(false);
  }

  async function share(file: LibraryFile) {
    if (file.stored) {
      const bytes = await readCopy(file);
      if (!bytes) {
        setMissing({ ...file, status: "stale" });
        patch({ ...file, status: "stale" });
        return;
      }
      const type = file.kind === "pdf" ? "application/pdf" : file.kind === "zip" ? "application/zip" : file.kind === "text" ? "text/plain" : "image/jpeg";
      const blob = new Blob([bytes], { type });
      const shareFile = new File([blob], file.displayName, { type });
      if (navigator.share && navigator.canShare?.({ files: [shareFile] })) {
        await navigator.share({ files: [shareFile], title: file.displayName });
        return;
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = file.displayName;
      link.click();
      URL.revokeObjectURL(url);
      return;
    }
    setNotice("This row is only an index entry. Import the file to share a real copy.");
  }

  async function confirmRemove(file: LibraryFile) {
    if (file.stored) await deleteStored(file.id);
    onChange(files.filter((item) => item.id !== file.id));
    setRemove(null);
    setMissing(null);
    setRevoked(null);
    setMenu(null);
  }

  function commitRename() {
    if (!rename) return;
    const resultName = validateRename(renameValue, rename.displayName, files.map((file) => file.displayName));
    if (!resultName.ok) {
      setRenameError(resultName.message);
      return;
    }
    patch({ ...rename, displayName: resultName.name, updatedAt: Date.now() });
    setRename(null);
    setRenameError(null);
  }

  return (
    <section className="dm-screen">
      <div className="dm-appbar dm-appbar-back">
        <button type="button" className="dm-icon-btn" onClick={onBack} aria-label="Back">
          <ArrowLeft />
        </button>
        <h1>File Manager</h1>
      </div>
      <p className="dm-note">Only files you save or choose are listed. DocuMate does not scan the rest of this device.</p>
      <label className="dm-search">
        <input value={query} onChange={(event) => { setQuery(event.target.value); setLimit(FILE_PAGE_SIZE); }} placeholder="Search files" type="search" aria-label="Search files" />
        {query ? (
          <button type="button" className="dm-text-btn" onClick={() => setQuery("")} aria-label="Clear search">
            ×
          </button>
        ) : null}
      </label>
      <div className="dm-chip-row" role="group" aria-label="Categories">
        {CATEGORIES.map((item) => (
          <button key={item.id} type="button" aria-pressed={category === item.id} onClick={() => { setCategory(item.id); setLimit(FILE_PAGE_SIZE); }}>
            {item.label}
          </button>
        ))}
      </div>
      <div className="dm-chip-row" role="group" aria-label="Sort">
        {(
          [
            ["name", "Name"],
            ["date", "Date"],
            ["size", "Size"],
          ] as const
        ).map(([id, label]) => (
          <button key={id} type="button" aria-pressed={sort === id} onClick={() => onSort(id)}>
            {label}
          </button>
        ))}
      </div>
      <div className="dm-chip-row">
        <button type="button" disabled={busy} onClick={() => importRef.current?.click()}>Import File</button>
        <button type="button" disabled={busy} onClick={() => folderRef.current?.click()}>Grant Folder</button>
        <button type="button" disabled={busy} onClick={() => void refresh()}>Refresh</button>
      </div>
      <input ref={importRef} hidden type="file" accept=".pdf,.png,.jpg,.jpeg,.txt,.zip,application/pdf,image/png,image/jpeg,text/plain,application/zip" multiple onChange={(event) => void ingest(event.target.files, "imported", "Import")} />
      <input ref={folderRef} hidden type="file" multiple onChange={(event) => void ingest(event.target.files, "saf_tree", "Granted folder")} />
      {busy ? <p className="dm-note" role="status">Working… Documents already saved are not changed.</p> : null}
      {notice ? <p className="dm-note" role="status">{notice}</p> : null}
      {result.total === 0 ? (
        <div className="dm-empty">
          <p>{query.trim() ? "No matching files." : result.inCategory === 0 ? "Nothing in this category." : "No indexed documents yet."}</p>
          {query.trim() ? (
            <button type="button" className="dm-text-btn" onClick={() => setQuery("")}>
              Clear search
            </button>
          ) : null}
        </div>
      ) : (
        result.rows.map((file) => (
          <div key={file.id} className="dm-file-row">
            <button type="button" className="dm-file" onClick={() => void openFile(file)}>
              <img className="dm-ico dm-ico-sm" src={`/icons/${fileIcon(file.kind)}.webp`} alt="" width={44} height={44} decoding="async" loading="lazy" />
              <span>
                <strong>{file.displayName}</strong>
                <small>
                  {formatBytes(file.sizeBytes)} · {sourceLabel(file)}
                  {file.status === "stale" ? " · Missing" : file.status === "revoked" ? " · Access revoked" : ""}
                </small>
              </span>
            </button>
            <button type="button" className="dm-icon-btn" aria-label={`Actions for ${file.displayName}`} onClick={() => setMenu(file)}>
              ···
            </button>
          </div>
        ))
      )}
      {result.total > result.rows.length ? (
        <button type="button" className="dm-btn dm-btn-ghost" onClick={() => setLimit((value) => value + FILE_PAGE_SIZE)}>
          Show more
        </button>
      ) : null}

      {menu ? (
        <div className="dm-sheet" role="presentation" onClick={() => setMenu(null)}>
          <div className="dm-dialog" role="dialog" aria-modal="true" aria-label="File actions" onClick={(event) => event.stopPropagation()}>
            <h2>{menu.displayName}</h2>
            <div className="dm-menu-list">
              <button type="button" onClick={() => { const file = menu; setMenu(null); void openFile(file); }}>Open</button>
              <button type="button" onClick={() => { setDetails(menu); setMenu(null); }}>Details</button>
              <button type="button" onClick={() => { setRename(menu); setRenameValue(menu.displayName); setRenameError(null); setMenu(null); }}>Rename</button>
              <button type="button" onClick={() => { const file = menu; setMenu(null); void share(file); }}>Share</button>
              <button type="button" onClick={() => { setRemove(menu); setMenu(null); }}>Delete</button>
            </div>
          </div>
        </div>
      ) : null}

      {details ? (
        <div className="dm-sheet" role="presentation" onClick={() => setDetails(null)}>
          <div className="dm-dialog" role="dialog" aria-modal="true" aria-labelledby="dm-details-title" onClick={(event) => event.stopPropagation()}>
            <h2 id="dm-details-title">Details</h2>
            <p>
              {details.displayName}
              <br />
              Size: {formatBytes(details.sizeBytes)}
              <br />
              Type: {details.kind}
              <br />
              Source: {sourceLabel(details)}
              <br />
              From: {details.sourceOperation}
              <br />
              Status: {details.status ?? "active"}
            </p>
            <div className="dm-dialog-actions">
              <button
                type="button"
                className="dm-text-btn"
                onClick={() => void navigator.clipboard.writeText(`${details.displayName}\n${formatBytes(details.sizeBytes)}\n${details.kind}\n${sourceLabel(details)}`)}
              >
                Copy Info
              </button>
              <button type="button" className="dm-btn" onClick={() => setDetails(null)}>Close</button>
            </div>
          </div>
        </div>
      ) : null}

      {rename ? (
        <div className="dm-sheet" role="presentation">
          <div className="dm-dialog" role="dialog" aria-modal="true" aria-labelledby="dm-rename-title">
            <h2 id="dm-rename-title">Rename File</h2>
            <input className="dm-name" value={renameValue} onChange={(event) => setRenameValue(event.target.value)} />
            {renameError ? <p className="dm-error">{renameError}</p> : <p>The extension stays the same. The file contents are not rewritten.</p>}
            <div className="dm-dialog-actions">
              <button type="button" className="dm-text-btn" onClick={() => setRename(null)}>Cancel</button>
              <button type="button" className="dm-btn" onClick={commitRename}>Rename</button>
            </div>
          </div>
        </div>
      ) : null}

      {remove ? (
        <div className="dm-sheet" role="presentation">
          <div className="dm-dialog" role="dialog" aria-modal="true" aria-labelledby="dm-delete-title">
            <h2 id="dm-delete-title">Delete {remove.displayName}?</h2>
            <p>This action cannot be undone. The original file outside DocuMate is not touched.</p>
            <div className="dm-dialog-actions">
              <button type="button" className="dm-text-btn" onClick={() => setRemove(null)}>Cancel</button>
              <button type="button" className="dm-btn" onClick={() => void confirmRemove(remove)}>Delete</button>
            </div>
          </div>
        </div>
      ) : null}

      {missing ? (
        <div className="dm-sheet" role="presentation">
          <div className="dm-dialog" role="dialog" aria-modal="true" aria-labelledby="dm-missing-title">
            <h2 id="dm-missing-title">File missing</h2>
            <p>Unable to read {missing.displayName}. The file appears to have moved. Notes and other documents stay.</p>
            <div className="dm-dialog-actions">
              <button type="button" className="dm-text-btn" onClick={() => setMissing(null)}>Close</button>
              <button type="button" className="dm-btn" onClick={() => void confirmRemove(missing)}>Remove Entry</button>
            </div>
          </div>
        </div>
      ) : null}

      {revoked ? (
        <div className="dm-sheet" role="presentation">
          <div className="dm-dialog" role="dialog" aria-modal="true" aria-labelledby="dm-revoked-title">
            <h2 id="dm-revoked-title">Storage access revoked</h2>
            <p>DocuMate can no longer read {revoked.displayName}. Choose the folder again, or remove this entry.</p>
            <div className="dm-dialog-actions">
              <button type="button" className="dm-text-btn" onClick={() => setRevoked(null)}>Cancel</button>
              <button type="button" className="dm-text-btn" onClick={() => void confirmRemove(revoked)}>Remove Entry</button>
              <button type="button" className="dm-btn" onClick={() => { setRevoked(null); folderRef.current?.click(); }}>Re-grant Access</button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
