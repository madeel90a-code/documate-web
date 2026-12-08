import { PDFDocument, StandardFonts, type PDFFont, type PDFPage } from "@cantoo/pdf-lib";
import { unzipSync, zipSync } from "fflate";
import { saveBytes, savePdf } from "./scan-engine";

export type SavedFile = {
  id: string;
  displayName: string;
  sizeBytes: number;
  sourceOperation: string;
  kind: "pdf" | "image" | "zip" | "text" | "docx" | "xlsx";
  stored: true;
};

export type PageSizeName = "a4" | "letter";
export type PageOrientation = "portrait" | "landscape";

const A4: [number, number] = [595.28, 841.89];
const LETTER: [number, number] = [612, 792];

export function uniqueName(raw: string, ext: string, taken: string[]): string {
  const cleaned = raw.trim().replace(/[\\/:*?"<>|]/g, "") || "Document";
  const withExt = !ext || cleaned.toLowerCase().endsWith(ext) ? cleaned : `${cleaned}${ext}`;
  const used = new Set(taken.map((name) => name.toLowerCase()));
  if (!used.has(withExt.toLowerCase())) return withExt;
  const dot = withExt.lastIndexOf(".");
  const stem = dot > 0 ? withExt.slice(0, dot) : withExt;
  const suffix = dot > 0 ? withExt.slice(dot) : "";
  let count = 2;
  while (used.has(`${stem}_${count}${suffix}`.toLowerCase())) count += 1;
  return `${stem}_${count}${suffix}`;
}

export function sniffImage(bytes: Uint8Array): "jpeg" | "png" | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return "png";
  }
  return null;
}

function sheetSize(size: PageSizeName, orientation: PageOrientation): [number, number] {
  const base = size === "letter" ? LETTER : A4;
  return orientation === "landscape" ? [Math.max(...base), Math.min(...base)] : [Math.min(...base), Math.max(...base)];
}

export async function imagesToPdf(
  images: Uint8Array[],
  options: { size: PageSizeName; orientation: PageOrientation; margin: number },
): Promise<Uint8Array> {
  if (!images.length) throw new Error("Add at least one JPEG or PNG.");
  if (images.length > 30) throw new Error("Add up to 30 images at a time.");
  const doc = await PDFDocument.create();
  const [pageWidth, pageHeight] = sheetSize(options.size, options.orientation);
  const margin = options.margin;
  for (const bytes of images) {
    const kind = sniffImage(bytes);
    if (!kind) throw new Error("Only JPEG and PNG images can become PDF pages.");
    const image = kind === "png" ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
    if (image.width > 4096 || image.height > 4096) {
      throw new Error("An image is larger than 4096×4096. Resize it before converting.");
    }
    const page = doc.addPage([pageWidth, pageHeight]);
    const maxW = pageWidth - margin * 2;
    const maxH = pageHeight - margin * 2;
    const scale = Math.min(maxW / image.width, maxH / image.height);
    const width = image.width * scale;
    const height = image.height * scale;
    page.drawImage(image, {
      x: (pageWidth - width) / 2,
      y: (pageHeight - height) / 2,
      width,
      height,
    });
  }
  return doc.save();
}

export function hasUrduScript(value: string): boolean {
  return /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/.test(value);
}

function wrapLatin(value: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const paragraph of value.split(/\n/)) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    if (!words.length) {
      lines.push("");
      continue;
    }
    let line = "";
    for (const word of words) {
      const next = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(next, size) <= maxWidth) line = next;
      else {
        if (line) lines.push(line);
        line = word;
      }
    }
    if (line) lines.push(line);
  }
  return lines;
}

function drawLatinPdf(
  doc: PDFDocument,
  font: PDFFont,
  lines: string[],
  size: number,
  spacing: number,
  pageWidth: number,
  pageHeight: number,
  margin: number,
) {
  const leading = size * spacing;
  const maxY = pageHeight - margin;
  let page: PDFPage | null = null;
  let y = 0;
  const open = () => {
    page = doc.addPage([pageWidth, pageHeight]);
    y = maxY - size;
  };
  open();
  for (const line of lines) {
    if (y < margin) open();
    if (line) page!.drawText(line, { x: margin, y, size, font });
    y -= leading;
  }
}

async function drawUrduPdf(
  doc: PDFDocument,
  value: string,
  size: number,
  spacing: number,
  pageWidth: number,
  pageHeight: number,
  margin: number,
): Promise<void> {
  await document.fonts.load(`${size}px "Noto Naskh Arabic"`);
  const scale = 2;
  const widthPx = Math.round(pageWidth * scale);
  const heightPx = Math.round(pageHeight * scale);
  const fontPx = size * scale;
  const leading = fontPx * spacing;
  const pad = margin * scale;
  const maxWidth = widthPx - pad * 2;
  const canvas = document.createElement("canvas");
  canvas.width = widthPx;
  canvas.height = heightPx;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not draw the Urdu page.");

  const measure = document.createElement("canvas").getContext("2d");
  if (!measure) throw new Error("Could not measure the Urdu text.");
  measure.font = `${fontPx}px "Noto Naskh Arabic"`;
  measure.direction = "rtl";

  const lines: string[] = [];
  for (const paragraph of value.split(/\n/)) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    if (!words.length) {
      lines.push("");
      continue;
    }
    let line = "";
    for (const word of words) {
      const next = line ? `${line} ${word}` : word;
      if (measure.measureText(next).width <= maxWidth) line = next;
      else {
        if (line) lines.push(line);
        line = word;
      }
    }
    if (line) lines.push(line);
  }

  const paint = () => {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, widthPx, heightPx);
    ctx.fillStyle = "#173d30";
    ctx.font = `${fontPx}px "Noto Naskh Arabic"`;
    ctx.direction = "rtl";
    ctx.textAlign = "right";
  };

  paint();
  let y = pad + fontPx;
  for (const line of lines) {
    if (y > heightPx - pad) {
      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((result) => (result ? resolve(result) : reject(new Error("Could not encode the page."))), "image/jpeg", 0.92);
      });
      const jpg = new Uint8Array(await blob.arrayBuffer());
      const image = await doc.embedJpg(jpg);
      const page = doc.addPage([pageWidth, pageHeight]);
      page.drawImage(image, { x: 0, y: 0, width: pageWidth, height: pageHeight });
      paint();
      y = pad + fontPx;
    }
    if (line) ctx.fillText(line, widthPx - pad, y);
    y += leading;
  }
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((result) => (result ? resolve(result) : reject(new Error("Could not encode the page."))), "image/jpeg", 0.92);
  });
  const jpg = new Uint8Array(await blob.arrayBuffer());
  const image = await doc.embedJpg(jpg);
  const page = doc.addPage([pageWidth, pageHeight]);
  page.drawImage(image, { x: 0, y: 0, width: pageWidth, height: pageHeight });
}

export async function textToPdf(
  value: string,
  options: { size: PageSizeName; orientation: PageOrientation; fontSize: number; spacing: number },
): Promise<Uint8Array> {
  if (!value.trim()) throw new Error("Type or paste some text first.");
  if (value.includes("\u0000")) throw new Error("This file is not plain UTF-8 text.");
  const fontSize = Math.min(16, Math.max(10, options.fontSize));
  const spacing = options.spacing;
  const doc = await PDFDocument.create();
  const [pageWidth, pageHeight] = sheetSize(options.size, options.orientation);
  const margin = 48;
  if (hasUrduScript(value)) {
    await drawUrduPdf(doc, value, fontSize, spacing, pageWidth, pageHeight, margin);
  } else {
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const lines = wrapLatin(value, font, fontSize, pageWidth - margin * 2);
    drawLatinPdf(doc, font, lines, fontSize, spacing, pageWidth, pageHeight, margin);
  }
  return doc.save();
}

export function readUtf8File(bytes: Uint8Array): string {
  if (bytes.includes(0)) throw new Error("This file is not plain UTF-8 text.");
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("This file is not plain UTF-8 text.");
  }
}

export async function storeOutput(
  bytes: Uint8Array,
  name: string,
  sourceOperation: string,
  kind: SavedFile["kind"],
): Promise<SavedFile> {
  const id = crypto.randomUUID();
  if (kind === "pdf") await savePdf(id, bytes);
  else await saveBytes(id, bytes);
  return {
    id,
    displayName: name,
    sizeBytes: bytes.byteLength,
    sourceOperation,
    kind,
    stored: true,
  };
}

const ZIP_ENTRY_CAP = 5000;
const ZIP_RATIO_CAP = 100;
const ZIP_BYTES_CAP = 100 * 1024 * 1024;

function readU16(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readU32(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

export function safeZipPath(name: string): string | null {
  const normalized = name.replace(/\\/g, "/");
  if (!normalized || normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) return null;
  const parts = normalized.split("/").filter((part) => part && part !== ".");
  if (!parts.length) return null;
  if (parts.some((part) => part === ".." || part.includes("\0"))) return null;
  return parts.join("/");
}

export function inspectZip(bytes: Uint8Array): { name: string; compressed: number; uncompressed: number }[] {
  if (bytes.length < 22 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    throw new Error("This is not a ZIP archive.");
  }
  let eocd = -1;
  const start = Math.max(0, bytes.length - 22 - 65535);
  for (let index = bytes.length - 22; index >= start; index -= 1) {
    if (bytes[index] === 0x50 && bytes[index + 1] === 0x4b && bytes[index + 2] === 0x05 && bytes[index + 3] === 0x06) {
      eocd = index;
      break;
    }
  }
  if (eocd < 0) throw new Error("This ZIP archive is corrupt.");
  const count = readU16(bytes, eocd + 10);
  const offset = readU32(bytes, eocd + 16);
  if (count > ZIP_ENTRY_CAP) throw new Error("This ZIP has more than 5,000 entries.");
  const entries: { name: string; compressed: number; uncompressed: number }[] = [];
  let cursor = offset;
  let expanded = 0;
  for (let index = 0; index < count; index += 1) {
    if (cursor + 46 > bytes.length) throw new Error("This ZIP archive is corrupt.");
    if (readU32(bytes, cursor) !== 0x02014b50) throw new Error("This ZIP archive is corrupt.");
    const flags = readU16(bytes, cursor + 8);
    const method = readU16(bytes, cursor + 10);
    const compressed = readU32(bytes, cursor + 20);
    const uncompressed = readU32(bytes, cursor + 24);
    const nameLen = readU16(bytes, cursor + 28);
    const extraLen = readU16(bytes, cursor + 30);
    const commentLen = readU16(bytes, cursor + 32);
    const nameBytes = bytes.slice(cursor + 46, cursor + 46 + nameLen);
    const name = new TextDecoder().decode(nameBytes);
    cursor += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith("/")) continue;
    if ((flags & 1) !== 0 || method === 99) {
      throw new Error("Password-protected ZIPs are rejected. DocuMate does not unlock archives.");
    }
    if (compressed > 0 && uncompressed / compressed > ZIP_RATIO_CAP) {
      throw new Error("This ZIP expands too far for its size and was blocked.");
    }
    const safe = safeZipPath(name);
    if (!safe) throw new Error("This ZIP contains an unsafe path and was blocked.");
    if (safe.split("/").some((part) => part.startsWith("."))) continue;
    expanded += uncompressed;
    if (expanded > ZIP_BYTES_CAP) throw new Error("This ZIP expands past the 100 MB safety cap.");
    entries.push({ name: safe, compressed, uncompressed });
  }
  return entries;
}

export function extractZip(bytes: Uint8Array): { name: string; bytes: Uint8Array }[] {
  const expected = inspectZip(bytes);
  let unpacked: Record<string, Uint8Array>;
  try {
    unpacked = unzipSync(bytes);
  } catch {
    throw new Error("This ZIP archive is corrupt.");
  }
  return expected.flatMap((entry) => {
    const data = unpacked[entry.name] ?? Object.entries(unpacked).find(([key]) => safeZipPath(key) === entry.name)?.[1];
    if (!data) return [];
    if (data.byteLength > entry.uncompressed + 1 && entry.uncompressed > 0) {
      throw new Error("This ZIP expands too far for its size and was blocked.");
    }
    return [{ name: entry.name.split("/").pop() || entry.name, bytes: data }];
  });
}

export function createZip(files: { path: string; bytes: Uint8Array }[], skipHidden: boolean): Uint8Array {
  const input: Record<string, Uint8Array> = {};
  for (const file of files) {
    const safe = safeZipPath(file.path);
    if (!safe) continue;
    if (skipHidden && safe.split("/").some((part) => part.startsWith("."))) continue;
    input[safe] = file.bytes;
  }
  const names = Object.keys(input);
  if (!names.length) throw new Error("No files left to archive.");
  if (names.length > ZIP_ENTRY_CAP) throw new Error("Choose 5,000 files or fewer.");
  return zipSync(input, { level: 6 });
}

export type QrPayload =
  | { kind: "url"; href: string }
  | { kind: "wifi"; ssid: string; encryption: string; password: string }
  | { kind: "vcard"; fields: { label: string; value: string }[] }
  | { kind: "text"; text: string };

export function parseQr(raw: string): QrPayload {
  const text = raw.trim();
  if (/^WIFI:/i.test(text)) {
    const map: Record<string, string> = {};
    for (const part of text.slice(5).split(";")) {
      const split = part.indexOf(":");
      if (split < 0) continue;
      map[part.slice(0, split).toUpperCase()] = part.slice(split + 1);
    }
    return { kind: "wifi", ssid: map.S || "", encryption: map.T || "nopass", password: map.P || "" };
  }
  if (/^BEGIN:VCARD/i.test(text)) {
    const fields = text
      .split(/\r?\n/)
      .filter((line) => line && !/^(BEGIN|END|VERSION)/i.test(line))
      .map((line) => {
        const split = line.indexOf(":");
        return split < 0 ? null : { label: line.slice(0, split).split(";")[0], value: line.slice(split + 1) };
      })
      .filter((field): field is { label: string; value: string } => Boolean(field));
    return { kind: "vcard", fields };
  }
  try {
    const url = new URL(text);
    if (url.protocol === "http:" || url.protocol === "https:") return { kind: "url", href: url.toString() };
  } catch {
    /* plain text */
  }
  return { kind: "text", text };
}

export type Note = {
  id: string;
  title: string;
  body: string;
  createdAt: number;
  updatedAt: number;
};

export type NoteDraft = {
  noteId: string;
  title: string;
  body: string;
  savedAt: number;
};

const NOTES_KEY = "documate.notes";
const DRAFTS_KEY = "documate.noteDrafts";
const WEEK = 7 * 24 * 60 * 60 * 1000;

export function noteTitle(title: string, body: string): string {
  const clean = title.trim();
  if (clean) return clean.slice(0, 120);
  const fromBody = body.trim().replace(/\s+/g, " ");
  return fromBody ? fromBody.slice(0, 30) : "Untitled Note";
}

export function loadNotes(): Note[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(NOTES_KEY) || "[]") as Note[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveNotes(notes: Note[]) {
  localStorage.setItem(NOTES_KEY, JSON.stringify(notes));
}

export function loadDrafts(): NoteDraft[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(DRAFTS_KEY) || "[]") as NoteDraft[];
    if (!Array.isArray(parsed)) return [];
    const fresh = parsed.filter((draft) => Date.now() - draft.savedAt < WEEK);
    if (fresh.length !== parsed.length) localStorage.setItem(DRAFTS_KEY, JSON.stringify(fresh));
    return fresh;
  } catch {
    return [];
  }
}

export function saveDrafts(drafts: NoteDraft[]) {
  localStorage.setItem(DRAFTS_KEY, JSON.stringify(drafts));
}

const OCR_KEY = "documate.ocrModels";

export type OcrLang = "eng" | "urd";

export function ocrModelReady(lang: OcrLang): boolean {
  try {
    const parsed = JSON.parse(localStorage.getItem(OCR_KEY) || "{}") as Partial<Record<OcrLang, boolean>>;
    return parsed[lang] === true;
  } catch {
    return false;
  }
}

export function markOcrModel(lang: OcrLang) {
  const parsed = JSON.parse(localStorage.getItem(OCR_KEY) || "{}") as Partial<Record<OcrLang, boolean>>;
  parsed[lang] = true;
  localStorage.setItem(OCR_KEY, JSON.stringify(parsed));
}

export function kindFromName(name: string): SavedFile["kind"] {
  const lower = name.toLowerCase();
  if (lower.endsWith(".pdf")) return "pdf";
  if (lower.endsWith(".zip")) return "zip";
  if (lower.endsWith(".txt")) return "text";
  return "image";
}
