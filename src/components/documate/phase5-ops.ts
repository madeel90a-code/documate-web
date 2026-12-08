export type FileSource = "app_private" | "imported" | "saf_tree";
export type FileStatus = "active" | "stale" | "revoked";
export type FileCategory = "all" | "outputs" | "documents" | "pictures" | "downloads";
export type FileSort = "name" | "date" | "size";

export type LibraryFile = {
  id: string;
  displayName: string;
  sizeBytes: number;
  sourceOperation: string;
  kind: "pdf" | "image" | "zip" | "text" | "docx" | "xlsx";
  stored?: boolean;
  sourceType?: FileSource;
  status?: FileStatus;
  updatedAt?: number;
};

export const LOW_STORAGE_BYTES = 20 * 1024 * 1024;
export const FILE_PAGE_SIZE = 50;
export const FILES_KEY = "documate.indexedFiles";
export const FILES_BACKUP_KEY = "documate.indexedFiles.bak";

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

export class StorageError extends Error {
  constructor() {
    super("Not enough free space to complete this operation.");
    this.name = "StorageError";
  }
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes))} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  const mb = bytes / (1024 * 1024);
  if (mb < 1024) return `${mb >= 10 ? Math.round(mb) : mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(1)} GB`;
}

export function inferSource(file: Pick<LibraryFile, "sourceOperation" | "sourceType">): FileSource {
  if (file.sourceType) return file.sourceType;
  const operation = file.sourceOperation.toLowerCase();
  if (operation.includes("folder") || operation.includes("download")) return "saf_tree";
  if (operation.includes("import")) return "imported";
  return "app_private";
}

export function matchesCategory(file: LibraryFile, category: FileCategory): boolean {
  if (category === "all") return true;
  const source = inferSource(file);
  if (category === "outputs") return source === "app_private";
  if (category === "downloads") return source === "imported" || source === "saf_tree";
  if (category === "pictures") return file.kind === "image";
  return file.kind === "pdf" || file.kind === "text" || file.kind === "docx" || file.kind === "xlsx" || file.kind === "zip";
}

export function dedupeFiles(files: LibraryFile[]): LibraryFile[] {
  const seen = new Set<string>();
  const next: LibraryFile[] = [];
  for (const file of files) {
    if (seen.has(file.id)) continue;
    seen.add(file.id);
    next.push(file);
  }
  return next;
}

export function sortFiles(files: LibraryFile[], sort: FileSort): LibraryFile[] {
  return files.slice().sort((a, b) => {
    if (sort === "name") return a.displayName.localeCompare(b.displayName);
    if (sort === "size") return b.sizeBytes - a.sizeBytes || a.displayName.localeCompare(b.displayName);
    return (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || a.displayName.localeCompare(b.displayName);
  });
}

export function queryFiles(
  files: LibraryFile[],
  options: { category: FileCategory; query: string; sort: FileSort; limit: number },
): { rows: LibraryFile[]; total: number; inCategory: number } {
  const inCategory = dedupeFiles(files).filter((file) => matchesCategory(file, options.category));
  const needle = options.query.trim().toLowerCase();
  const matched = needle ? inCategory.filter((file) => file.displayName.toLowerCase().includes(needle)) : inCategory;
  const sorted = sortFiles(matched, options.sort);
  return { rows: sorted.slice(0, options.limit), total: sorted.length, inCategory: inCategory.length };
}

export function validateRename(
  nextRaw: string,
  currentName: string,
  taken: string[],
): { ok: true; name: string } | { ok: false; message: string } {
  const trimmed = nextRaw.trim();
  if (!trimmed) return { ok: false, message: "Enter a file name." };
  if (/[\\/:*?"<>|]/.test(trimmed) || trimmed.includes("\0")) {
    return { ok: false, message: "That name uses a character that is not allowed." };
  }
  const dot = currentName.lastIndexOf(".");
  const ext = dot > 0 ? currentName.slice(dot) : "";
  const typedDot = trimmed.lastIndexOf(".");
  if (ext && typedDot > 0 && trimmed.slice(typedDot).toLowerCase() !== ext.toLowerCase()) {
    return { ok: false, message: `Keep the ${ext} extension.` };
  }
  const name = ext && !trimmed.toLowerCase().endsWith(ext.toLowerCase()) ? `${trimmed}${ext}` : trimmed;
  if (RESERVED.test(name)) return { ok: false, message: "That name is reserved." };
  const clash = taken.some((item) => item.toLowerCase() === name.toLowerCase() && item.toLowerCase() !== currentName.toLowerCase());
  if (clash) return { ok: false, message: "A file with that name already exists." };
  return { ok: true, name };
}

export function parseLibrary(raw: string | null): LibraryFile[] | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return null;
    const files: LibraryFile[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") return null;
      const row = item as Partial<LibraryFile>;
      if (typeof row.id !== "string" || !row.id || typeof row.displayName !== "string" || !row.displayName) return null;
      if (typeof row.sizeBytes !== "number" || row.sizeBytes < 0) return null;
      if (row.kind !== "pdf" && row.kind !== "image" && row.kind !== "zip" && row.kind !== "text" && row.kind !== "docx" && row.kind !== "xlsx") return null;
      const sourceType = row.sourceType === "app_private" || row.sourceType === "imported" || row.sourceType === "saf_tree" ? row.sourceType : undefined;
      const status = row.status === "stale" || row.status === "revoked" || row.status === "active" ? row.status : "active";
      files.push({
        id: row.id,
        displayName: row.displayName,
        sizeBytes: row.sizeBytes,
        sourceOperation: typeof row.sourceOperation === "string" ? row.sourceOperation : "Import",
        kind: row.kind,
        stored: row.stored === true,
        sourceType,
        status,
        updatedAt: typeof row.updatedAt === "number" ? row.updatedAt : 0,
      });
    }
    return dedupeFiles(files);
  } catch {
    return null;
  }
}

export function isLowStorage(freeBytes: number | null, needed = LOW_STORAGE_BYTES): boolean {
  if (freeBytes == null) return false;
  return freeBytes < needed;
}

export async function readFreeBytes(): Promise<number | null> {
  const storage = globalThis.navigator?.storage;
  if (!storage?.estimate) return null;
  try {
    const { quota, usage } = await storage.estimate();
    if (typeof quota !== "number" || typeof usage !== "number") return null;
    return Math.max(0, quota - usage);
  } catch {
    return null;
  }
}

export async function assertRoom(extraBytes = 0): Promise<void> {
  const free = await readFreeBytes();
  if (isLowStorage(free) || (free != null && free < extraBytes)) throw new StorageError();
}

function zipLists(bytes: Uint8Array, marker: string): boolean {
  const needle = new TextEncoder().encode(marker);
  if (needle.length < 1 || bytes.length < needle.length) return false;
  for (let index = 0; index <= bytes.length - needle.length; index += 1) {
    let same = true;
    for (let offset = 0; offset < needle.length; offset += 1) {
      if (bytes[index + offset] !== needle[offset]) {
        same = false;
        break;
      }
    }
    if (same) return true;
  }
  return false;
}

export function kindFromBytes(name: string, bytes: Uint8Array): LibraryFile["kind"] | null {
  if (bytes.byteLength < 1) return null;
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image";
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image";
  if (bytes.length >= 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) return "pdf";
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07)) {
    if (zipLists(bytes, "word/document.xml")) return "docx";
    if (zipLists(bytes, "xl/workbook.xml")) return "xlsx";
    return "zip";
  }
  if (!/\.txt$/i.test(name) || bytes.includes(0)) return null;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return "text";
  } catch {
    return null;
  }
}

export function isHiddenPath(name: string): boolean {
  return name.split(/[/\\]/).some((part) => part.startsWith("."));
}

export function sourceLabel(file: LibraryFile): string {
  const source = inferSource(file);
  if (file.status === "revoked") return "Access revoked";
  if (file.status === "stale") return "Missing";
  if (source === "app_private") return "DocuMate copy";
  if (source === "saf_tree") return "Granted folder";
  return "Imported";
}
