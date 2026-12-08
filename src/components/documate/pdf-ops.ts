import {
  PDFDocument,
  PDFDict,
  PDFName,
  StandardFonts,
  degrees,
  rgb,
  type PDFDocument as PdfDoc,
} from "@cantoo/pdf-lib";

const MAX_BYTES = 100 * 1024 * 1024;
const MAX_PAGES = 300;

export class PdfToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PdfToolError";
  }
}

export type Anchor = "tl" | "tc" | "tr" | "ml" | "mc" | "mr" | "bl" | "bc" | "br";

export type PdfInspect = {
  pageCount: number;
  encrypted: boolean;
  mixedSizes: boolean;
  width: number;
  height: number;
};

export type DetailRow = { label: string; value: string };

export function isPdf(bytes: Uint8Array): boolean {
  return bytes.length > 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46;
}

export function uniquePdfName(raw: string, taken: string[]): string {
  const cleaned = raw.trim().replace(/[\\/:*?"<>|]/g, "") || "Document.pdf";
  const withExt = cleaned.toLowerCase().endsWith(".pdf") ? cleaned : `${cleaned}.pdf`;
  const used = new Set(taken.map((name) => name.toLowerCase()));
  if (!used.has(withExt.toLowerCase())) return withExt;
  const stem = withExt.slice(0, -4);
  let count = 2;
  while (used.has(`${stem}_${count}.pdf`.toLowerCase())) count += 1;
  return `${stem}_${count}.pdf`;
}

export function stemOf(name: string): string {
  return name.replace(/\.pdf$/i, "") || "Document";
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function guard(bytes: Uint8Array) {
  if (!isPdf(bytes)) {
    throw new PdfToolError("This file is not a valid PDF. The original was not changed.");
  }
  if (bytes.byteLength > MAX_BYTES) {
    throw new PdfToolError("This PDF is over the 100 MB safe limit. The original was not changed.");
  }
}

function encryptedMessage(error: unknown): boolean {
  const message = error instanceof Error ? error.message.toLowerCase() : "";
  return message.includes("encrypt") || message.includes("password");
}

async function openPlain(bytes: Uint8Array): Promise<PdfDoc> {
  guard(bytes);
  try {
    const doc = await PDFDocument.load(bytes);
    if (doc.getPageCount() > MAX_PAGES) {
      throw new PdfToolError("This PDF is over the 300 page safe limit. The original was not changed.");
    }
    return doc;
  } catch (error) {
    if (error instanceof PdfToolError) throw error;
    if (encryptedMessage(error)) {
      throw new PdfToolError("This PDF is password protected. Unlock it first. The original file was not changed.");
    }
    throw new PdfToolError("This file is not a valid PDF. The original was not changed.");
  }
}

export async function inspectPdf(bytes: Uint8Array): Promise<PdfInspect> {
  guard(bytes);
  try {
    const doc = await PDFDocument.load(bytes);
    const pages = doc.getPages();
    const first = pages[0]?.getSize();
    const mixedSizes = pages.some((page) => {
      const size = page.getSize();
      return Math.abs(size.width - (first?.width ?? 0)) > 2 || Math.abs(size.height - (first?.height ?? 0)) > 2;
    });
    return {
      pageCount: pages.length,
      encrypted: false,
      mixedSizes,
      width: first?.width ?? 0,
      height: first?.height ?? 0,
    };
  } catch (error) {
    if (encryptedMessage(error)) {
      return { pageCount: 0, encrypted: true, mixedSizes: false, width: 0, height: 0 };
    }
    throw new PdfToolError("This file is not a valid PDF. The original was not changed.");
  }
}

export function hasSignature(bytes: Uint8Array): boolean {
  const text = new TextDecoder("latin1").decode(bytes);
  return text.includes("/ByteRange") || /\/Type\s*\/Sig\b/.test(text);
}

export function pdfVersion(bytes: Uint8Array): string {
  const head = new TextDecoder("latin1").decode(bytes.slice(0, 16));
  const match = head.match(/%PDF-(\d\.\d)/);
  return match ? match[1] : "Not specified";
}

export function pageSizeLabel(width: number, height: number): string {
  const mm = (points: number) => (points * 25.4) / 72;
  const inches = (points: number) => points / 72;
  return `${mm(width).toFixed(0)} × ${mm(height).toFixed(0)} mm (${inches(width).toFixed(2)} × ${inches(height).toFixed(2)} in)`;
}

export function parseRanges(input: string, pageCount: number): number[][] {
  const parts = input.split(/[,;]+/).map((part) => part.trim()).filter(Boolean);
  if (!parts.length) throw new PdfToolError("Enter a page range such as 1-3, 5.");
  const ranges: number[][] = [];
  for (const part of parts) {
    const span = part.match(/^(\d+)\s*-\s*(\d+)$/);
    if (span) {
      const start = Number(span[1]);
      const end = Number(span[2]);
      if (start < 1 || end > pageCount || start > end) {
        throw new PdfToolError(`Range ${part} must stay inside 1–${pageCount}, with start not after end.`);
      }
      const indexes: number[] = [];
      for (let page = start; page <= end; page += 1) indexes.push(page - 1);
      ranges.push(indexes);
      continue;
    }
    if (/^\d+$/.test(part)) {
      const page = Number(part);
      if (page < 1 || page > pageCount) throw new PdfToolError(`Page ${page} is outside 1–${pageCount}.`);
      ranges.push([page - 1]);
      continue;
    }
    throw new PdfToolError(`“${part}” is not a valid page range.`);
  }
  return ranges;
}

async function saveCopy(doc: PdfDoc): Promise<Uint8Array> {
  return doc.save({ useObjectStreams: false });
}

export async function mergePdfs(files: Uint8Array[]): Promise<Uint8Array> {
  if (files.length < 2) throw new PdfToolError("Add at least two PDFs to merge.");
  const out = await PDFDocument.create();
  for (const bytes of files) {
    const doc = await openPlain(bytes);
    const pages = await out.copyPages(doc, doc.getPageIndices());
    pages.forEach((page) => out.addPage(page));
  }
  if (out.getPageCount() < 1) throw new PdfToolError("Nothing to merge. The original files were not changed.");
  return saveCopy(out);
}

export async function splitPdf(bytes: Uint8Array, groups: number[][]): Promise<Uint8Array[]> {
  const doc = await openPlain(bytes);
  if (!groups.length) throw new PdfToolError("Choose at least one page to split.");
  const outputs: Uint8Array[] = [];
  for (const indexes of groups) {
    if (!indexes.length) continue;
    const out = await PDFDocument.create();
    const pages = await out.copyPages(doc, indexes);
    pages.forEach((page) => out.addPage(page));
    outputs.push(await saveCopy(out));
  }
  if (!outputs.length) throw new PdfToolError("Choose at least one page to split.");
  return outputs;
}

export async function pageAngles(bytes: Uint8Array): Promise<number[]> {
  const doc = await openPlain(bytes);
  return doc.getPages().map((page) => ((page.getRotation().angle % 360) + 360) % 360);
}

export async function rotatePdf(bytes: Uint8Array, angles: number[]): Promise<Uint8Array> {
  const doc = await openPlain(bytes);
  const pages = doc.getPages();
  if (angles.length !== pages.length) throw new PdfToolError("Page rotation could not be applied.");
  pages.forEach((page, index) => {
    const angle = ((angles[index] % 360) + 360) % 360;
    page.setRotation(degrees(angle));
  });
  return saveCopy(doc);
}

export async function reorderPdf(bytes: Uint8Array, order: number[]): Promise<Uint8Array> {
  const doc = await openPlain(bytes);
  if (order.length < 1) throw new PdfToolError("Minimum 1 page required.");
  const out = await PDFDocument.create();
  const pages = await out.copyPages(doc, order);
  pages.forEach((page) => out.addPage(page));
  return saveCopy(out);
}

function hexRgb(hex: string) {
  const value = hex.replace("#", "");
  return rgb(
    Number.parseInt(value.slice(0, 2), 16) / 255,
    Number.parseInt(value.slice(2, 4), 16) / 255,
    Number.parseInt(value.slice(4, 6), 16) / 255,
  );
}

function anchorPoint(width: number, height: number, textWidth: number, textHeight: number, anchor: Anchor) {
  const pad = 36;
  const xOf = { l: pad, c: (width - textWidth) / 2, r: width - textWidth - pad };
  const yOf = { b: pad, m: (height - textHeight) / 2, t: height - textHeight - pad };
  const col = anchor[1] as "l" | "c" | "r";
  const row = anchor[0] === "t" ? "t" : anchor[0] === "m" ? "m" : "b";
  return { x: xOf[col], y: yOf[row] };
}

export async function watermarkPdf(
  bytes: Uint8Array,
  options: {
    text: string;
    fontSize: number;
    color: string;
    opacity: number;
    angle: number;
    anchor: Anchor;
    tile: boolean;
    indexes: number[];
  },
): Promise<Uint8Array> {
  const text = options.text.trim();
  if (!text) throw new PdfToolError("Enter the watermark text.");
  if (text.length > 120) throw new PdfToolError("Watermark text is limited to 120 characters.");
  const doc = await openPlain(bytes);
  let font;
  try {
    font = await doc.embedFont(StandardFonts.Helvetica);
    font.widthOfTextAtSize(text, options.fontSize);
  } catch {
    throw new PdfToolError(
      "This watermark uses characters the standard PDF font cannot draw. Use English letters or numbers. The original file was not changed.",
    );
  }
  const color = hexRgb(options.color);
  const opacity = Math.min(1, Math.max(0.1, options.opacity));
  doc.getPages().forEach((page, index) => {
    if (!options.indexes.includes(index)) return;
    const { width, height } = page.getSize();
    const textWidth = font.widthOfTextAtSize(text, options.fontSize);
    if (options.tile) {
      const stepX = Math.max(textWidth + 24, 120);
      const stepY = Math.max(options.fontSize * 3, 72);
      for (let y = -height; y < height * 2; y += stepY) {
        for (let x = -width; x < width * 2; x += stepX) {
          page.drawText(text, {
            x,
            y,
            size: options.fontSize,
            font,
            color,
            opacity,
            rotate: degrees(options.angle || 35),
          });
        }
      }
      return;
    }
    const point = anchorPoint(width, height, textWidth, options.fontSize, options.anchor);
    page.drawText(text, {
      x: point.x,
      y: point.y,
      size: options.fontSize,
      font,
      color,
      opacity,
      rotate: degrees(options.angle),
    });
  });
  return saveCopy(doc);
}

function stripEncryption(doc: PdfDoc) {
  for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFDict)) continue;
    const filter = obj.get(PDFName.of("Filter"));
    if (filter instanceof PDFName && filter.toString() === "/Standard") doc.context.delete(ref);
  }
  const trailer = doc.context.trailerInfo as { Encrypt?: unknown };
  delete trailer.Encrypt;
}

export async function protectPdf(bytes: Uint8Array, password: string): Promise<Uint8Array> {
  if (password.length < 4) throw new PdfToolError("Password must be at least 4 characters.");
  const doc = await openPlain(bytes);
  doc.encrypt({
    userPassword: password,
    ownerPassword: password,
    algorithm: "AES-256",
    permissions: {
      printing: "highResolution",
      copying: true,
      contentAccessibility: true,
    },
  });
  const locked = await doc.save();
  try {
    await PDFDocument.load(locked);
    throw new PdfToolError("The protected file did not require a password. Nothing was saved.");
  } catch (error) {
    if (error instanceof PdfToolError) throw error;
    if (!encryptedMessage(error)) throw new PdfToolError("The protected file could not be verified. Nothing was saved.");
  }
  try {
    await PDFDocument.load(locked, { password });
  } catch {
    throw new PdfToolError("The protected file could not be opened with that password. Nothing was saved.");
  }
  return locked;
}

export async function unlockPdf(bytes: Uint8Array, password: string): Promise<Uint8Array> {
  guard(bytes);
  if (!password) throw new PdfToolError("Enter the password for this PDF.");
  try {
    await PDFDocument.load(bytes);
    throw new PdfToolError("This PDF is not password protected. The original file was not changed.");
  } catch (error) {
    if (error instanceof PdfToolError) throw error;
    if (!encryptedMessage(error)) {
      throw new PdfToolError("This file is not a valid PDF. The original was not changed.");
    }
  }
  let doc: PdfDoc;
  try {
    doc = await PDFDocument.load(bytes, { password });
  } catch (error) {
    const message = error instanceof Error ? error.message.toLowerCase() : "";
    if (message.includes("password") || message.includes("incorrect")) {
      throw new PdfToolError("The password entered is incorrect. Please try again.");
    }
    throw new PdfToolError(
      "This PDF uses an encryption method that cannot be rewritten offline. The original file was not changed.",
    );
  }
  stripEncryption(doc);
  const plain = await doc.save({ useObjectStreams: false });
  try {
    await PDFDocument.load(plain);
  } catch {
    throw new PdfToolError(
      "This PDF uses an encryption method that cannot be rewritten offline. The original file was not changed.",
    );
  }
  return plain;
}

function specified(value: string | undefined): string {
  const text = value?.trim();
  return text ? text : "Not specified";
}

export async function readDetails(bytes: Uint8Array, name: string, password?: string): Promise<DetailRow[]> {
  guard(bytes);
  const version = pdfVersion(bytes);
  const size = formatBytes(bytes.byteLength);
  const base = [
    { label: "File Name", value: name },
    { label: "Location", value: "On this device" },
    { label: "File Size", value: size },
    { label: "PDF Version", value: version },
  ];
  try {
    const doc = password ? await PDFDocument.load(bytes, { password }) : await PDFDocument.load(bytes);
    const pages = doc.getPages();
    const first = pages[0]?.getSize();
    const mixed = pages.some((page) => {
      const box = page.getSize();
      return Math.abs(box.width - (first?.width ?? 0)) > 2 || Math.abs(box.height - (first?.height ?? 0)) > 2;
    });
    let created = "Not specified";
    try {
      const date = doc.getCreationDate();
      if (date) created = date.toLocaleString();
    } catch {
      created = "Not specified";
    }
    return [
      ...base,
      { label: "Page Count", value: String(pages.length) },
      {
        label: "Page Dimensions",
        value: first ? `${pageSizeLabel(first.width, first.height)}${mixed ? " · mixed sizes" : ""}` : "Not specified",
      },
      { label: "Title", value: specified(doc.getTitle()) },
      { label: "Author", value: specified(doc.getAuthor()) },
      { label: "Creator", value: specified(doc.getCreator()) },
      { label: "Creation Date", value: created },
      { label: "Encryption", value: password ? "Encrypted (opened with password)" : "Not encrypted" },
    ];
  } catch (error) {
    if (error instanceof PdfToolError) throw error;
    if (encryptedMessage(error)) {
      if (password) throw new PdfToolError("The password entered is incorrect. Please try again.");
      return [
        ...base,
        { label: "Page Count", value: "Not specified" },
        { label: "Page Dimensions", value: "Not specified" },
        { label: "Title", value: "Not specified" },
        { label: "Author", value: "Not specified" },
        { label: "Creator", value: "Not specified" },
        { label: "Creation Date", value: "Not specified" },
        { label: "Encryption", value: "Encrypted" },
      ];
    }
    throw new PdfToolError("This file is not a valid PDF. The original was not changed.");
  }
}
