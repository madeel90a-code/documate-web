import { PDFDocument, StandardFonts, rgb } from "@cantoo/pdf-lib";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";

export class OfficeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OfficeError";
  }
}

export type OfficeToolId = "pdf-docx" | "pdf-xlsx" | "docx-pdf" | "xlsx-pdf";
export type Paper = "a4" | "letter";
export type PaperOrientation = "portrait" | "landscape";

const MAX_OFFICE_BYTES = 30 * 1024 * 1024;
const A4: [number, number] = [595.28, 841.89];
const LETTER: [number, number] = [612, 792];

export function officeFromLabel(label: string): OfficeToolId | null {
  if (label === "PDF → DOCX") return "pdf-docx";
  if (label === "PDF → XLSX") return "pdf-xlsx";
  if (label === "DOCX → PDF") return "docx-pdf";
  if (label === "XLSX → PDF") return "xlsx-pdf";
  return null;
}

export type TextHit = { str: string; x: number; y: number };
export type SheetGrid = { name: string; rows: string[][]; uncached: number };

function guardSize(bytes: Uint8Array) {
  if (bytes.byteLength > MAX_OFFICE_BYTES) {
    throw new OfficeError("This file is over the 30 MB offline limit. The original was not changed.");
  }
}

const AMP = String.fromCharCode(38);

function xmlEscape(value: string): string {
  return value
    .replaceAll(AMP, AMP + "amp;")
    .replaceAll("<", AMP + "lt;")
    .replaceAll(">", AMP + "gt;")
    .replaceAll('"', AMP + "quot;");
}

function xmlDecode(value: string): string {
  return value
    .replaceAll(AMP + "lt;", "<")
    .replaceAll(AMP + "gt;", ">")
    .replaceAll(AMP + "quot;", '"')
    .replaceAll(AMP + "apos;", "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replaceAll(AMP + "amp;", AMP);
}

function isOle(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0;
}

function isZip(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
}

export function officeKind(bytes: Uint8Array, name = ""): "docx" | "xlsx" | "legacy" | "unknown" {
  const lower = name.toLowerCase();
  if (isOle(bytes) || lower.endsWith(".doc") || lower.endsWith(".xls")) {
    if (isZip(bytes) && (lower.endsWith(".docx") || lower.endsWith(".xlsx"))) {
      /* modern package, keep going */
    } else if (isOle(bytes) || lower.endsWith(".doc") || lower.endsWith(".xls")) {
      return "legacy";
    }
  }
  if (!isZip(bytes)) return "unknown";
  try {
    const names = Object.keys(unzipSync(bytes)).map((entry) => entry.replace(/\\/g, "/"));
    if (names.includes("word/document.xml")) return "docx";
    if (names.includes("xl/workbook.xml")) return "xlsx";
  } catch {
    return "unknown";
  }
  return "unknown";
}

export function tableFromHits(hits: TextHit[]): { rows: string[][]; tabular: boolean } {
  const usable = hits.filter((hit) => hit.str.trim());
  if (!usable.length) return { rows: [], tabular: false };
  const lines: { y: number; cells: TextHit[] }[] = [];
  for (const hit of usable.sort((a, b) => b.y - a.y || a.x - b.x)) {
    const line = lines.find((item) => Math.abs(item.y - hit.y) <= 2.5);
    if (line) line.cells.push(hit);
    else lines.push({ y: hit.y, cells: [hit] });
  }
  const rows = lines.map((line) => line.cells.sort((a, b) => a.x - b.x).map((cell) => cell.str.trim()).filter(Boolean));
  const wide = rows.filter((row) => row.length > 1).length;
  return { rows, tabular: rows.length > 0 && wide >= Math.max(1, Math.floor(rows.length * 0.4)) };
}

export function buildDocx(paragraphs: string[]): Uint8Array {
  const body = paragraphs
    .map((paragraph) => `<w:p><w:r><w:t xml:space="preserve">${xmlEscape(paragraph)}</w:t></w:r></w:p>`)
    .join("");
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>`;
  const types = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;
  return zipSync({
    "[Content_Types].xml": strToU8(types),
    "_rels/.rels": strToU8(rels),
    "word/document.xml": strToU8(document),
  });
}

export function buildXlsx(rows: string[][]): Uint8Array {
  const strings: string[] = [];
  const indexOf = new Map<string, number>();
  const cellIndex = (value: string) => {
    const found = indexOf.get(value);
    if (found != null) return found;
    const next = strings.length;
    strings.push(value);
    indexOf.set(value, next);
    return next;
  };
  const sheetRows = rows
    .map((row, rowIndex) => {
      const cells = row
        .map((value, column) => `<c r="${columnName(column)}${rowIndex + 1}" t="s"><v>${cellIndex(value)}</v></c>`)
        .join("");
      return `<row r="${rowIndex + 1}">${cells}</row>`;
    })
    .join("");
  const shared = strings.map((value) => `<si><t xml:space="preserve">${xmlEscape(value)}</t></si>`).join("");
  const sheet = `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRows}</sheetData></worksheet>`;
  const workbook = `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`;
  const workbookRels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>`;
  const rootRels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
  const types = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>`;
  const sharedXml = `<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${strings.length}" uniqueCount="${strings.length}">${shared}</sst>`;
  return zipSync({
    "[Content_Types].xml": strToU8(types),
    "_rels/.rels": strToU8(rootRels),
    "xl/workbook.xml": strToU8(workbook),
    "xl/_rels/workbook.xml.rels": strToU8(workbookRels),
    "xl/worksheets/sheet1.xml": strToU8(sheet),
    "xl/sharedStrings.xml": strToU8(sharedXml),
  });
}

function columnName(index: number): string {
  let number = index + 1;
  let name = "";
  while (number > 0) {
    const remainder = (number - 1) % 26;
    name = String.fromCharCode(65 + remainder) + name;
    number = Math.floor((number - 1) / 26);
  }
  return name;
}

function columnIndex(letters: string): number {
  let index = 0;
  for (const char of letters) index = index * 26 + (char.charCodeAt(0) - 64);
  return Math.max(0, index - 1);
}

function openPackage(bytes: Uint8Array, expected: "docx" | "xlsx"): Record<string, Uint8Array> {
  guardSize(bytes);
  const kind = officeKind(bytes);
  if (kind === "legacy") {
    throw new OfficeError(
      expected === "docx"
        ? "Legacy .doc files are not supported. Choose a .docx. The original was not changed."
        : "Legacy .xls files are not supported. Choose a .xlsx. The original was not changed.",
    );
  }
  if (kind !== expected) {
    throw new OfficeError(
      expected === "docx"
        ? "This file is not a .docx. The original was not changed."
        : "This file is not a .xlsx. The original was not changed.",
    );
  }
  return unzipSync(bytes);
}

export function readDocx(bytes: Uint8Array): { paragraphs: string[]; images: { bytes: Uint8Array; kind: "jpeg" | "png" }[] } {
  const files = openPackage(bytes, "docx");
  const xml = strFromU8(files["word/document.xml"] ?? new Uint8Array());
  const paragraphs: string[] = [];
  for (const block of xml.split(/<w:p[\s>]/).slice(1)) {
    const chunk = block.slice(0, block.indexOf("</w:p>") >= 0 ? block.indexOf("</w:p>") : block.length);
    const text = [...chunk.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((match) => xmlDecode(match[1])).join("");
    const cells = [...chunk.matchAll(/<w:tc[\s>][\s\S]*?<\/w:tc>/g)].map((match) =>
      [...match[0].matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((item) => xmlDecode(item[1])).join(""),
    );
    if (cells.length > 1) paragraphs.push(cells.filter(Boolean).join(" | "));
    else paragraphs.push(text);
  }
  const images = Object.entries(files)
    .filter(([name]) => name.startsWith("word/media/"))
    .map(([, data]) => ({ bytes: data, kind: imageKind(data) }))
    .filter((image): image is { bytes: Uint8Array; kind: "jpeg" | "png" } => image.kind != null);
  if (!paragraphs.some((paragraph) => paragraph.trim()) && !images.length) {
    throw new OfficeError("This document has no readable text. The original was not changed.");
  }
  return { paragraphs, images };
}

function imageKind(bytes: Uint8Array): "jpeg" | "png" | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "png";
  return null;
}

export function readXlsx(bytes: Uint8Array): SheetGrid[] {
  const files = openPackage(bytes, "xlsx");
  const workbook = strFromU8(files["xl/workbook.xml"] ?? new Uint8Array());
  const rels = strFromU8(files["xl/_rels/workbook.xml.rels"] ?? new Uint8Array());
  const relMap = new Map<string, string>();
  for (const tag of rels.match(/<Relationship\b[^>]*>/g) ?? []) {
    const id = /Id="([^"]+)"/.exec(tag)?.[1];
    const target = /Target="([^"]+)"/.exec(tag)?.[1];
    if (id && target) relMap.set(id, target);
  }
  const strings = sharedStrings(strFromU8(files["xl/sharedStrings.xml"] ?? new Uint8Array()));
  const sheets: SheetGrid[] = [];
  for (const tag of workbook.match(/<sheet\b[^>]*>/g) ?? []) {
    const name = xmlDecode(/name="([^"]+)"/.exec(tag)?.[1] ?? "Sheet");
    const id = /r:id="([^"]+)"/.exec(tag)?.[1] ?? "";
    const target = relMap.get(id) ?? "worksheets/sheet1.xml";
    const path = target.startsWith("/") ? target.slice(1) : target.startsWith("xl/") ? target : `xl/${target.replace(/^\.\//, "")}`;
    const xml = strFromU8(files[path] ?? new Uint8Array());
    sheets.push({ name, ...parseSheet(xml, strings) });
  }
  if (!sheets.length) throw new OfficeError("This workbook has no worksheets. The original was not changed.");
  return sheets;
}

function sharedStrings(xml: string): string[] {
  return xml.split(/<si[\s>]/).slice(1).map((item) =>
    [...item.matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((match) => xmlDecode(match[1])).join(""),
  );
}

function parseSheet(xml: string, strings: string[]): { rows: string[][]; uncached: number } {
  let uncached = 0;
  const rows: string[][] = [];
  for (const rowXml of xml.split(/<row[\s>]/).slice(1)) {
    const cells: { column: number; value: string }[] = [];
    for (const cell of rowXml.split(/<c[\s>]/).slice(1)) {
      const headEnd = cell.indexOf(">");
      const head = headEnd >= 0 ? cell.slice(0, headEnd) : cell;
      const ref = /r="([A-Z]+)\d+"/.exec(head)?.[1] ?? "A";
      const type = /t="([^"]+)"/.exec(head)?.[1];
      const valueNode = /<v>([^<]*)<\/v>/.exec(cell)?.[1];
      if (cell.includes("<f") && valueNode == null) uncached += 1;
      let value = "";
      if (valueNode != null) value = type === "s" ? strings[Number(valueNode)] ?? "" : xmlDecode(valueNode);
      else if (type === "inlineStr") value = xmlDecode(/<t(?:\s[^>]*)?>([^<]*)<\/t>/.exec(cell)?.[1] ?? "");
      cells.push({ column: columnIndex(ref), value });
    }
    if (!cells.length) continue;
    const row = Array.from({ length: Math.max(...cells.map((cell) => cell.column)) + 1 }, () => "");
    cells.forEach((cell) => {
      row[cell.column] = cell.value;
    });
    rows.push(row);
  }
  return { rows, uncached };
}

function winText(value: string): { text: string; skipped: boolean } {
  let skipped = false;
  let text = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if ((code >= 32 && code <= 126) || (code >= 160 && code <= 255)) text += char;
    else {
      skipped = true;
      text += "?";
    }
  }
  return { text, skipped };
}

function pageSize(paper: Paper, orientation: PaperOrientation): [number, number] {
  const base = paper === "letter" ? LETTER : A4;
  return orientation === "landscape" ? [Math.max(...base), Math.min(...base)] : [Math.min(...base), Math.max(...base)];
}

export async function textToPdfPages(
  blocks: string[],
  images: { bytes: Uint8Array; kind: "jpeg" | "png" }[],
  options: { paper: Paper; orientation: PaperOrientation },
): Promise<{ bytes: Uint8Array; skipped: boolean }> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const [width, height] = pageSize(options.paper, options.orientation);
  const margin = 48;
  let skipped = false;
  let page = doc.addPage([width, height]);
  let cursor = height - margin;
  const size = 12;
  const leading = 16;
  const maxWidth = width - margin * 2;
  const paint = (line: string) => {
    const mapped = winText(line);
    if (mapped.skipped) skipped = true;
    if (cursor < margin) {
      page = doc.addPage([width, height]);
      cursor = height - margin;
    }
    page.drawText(mapped.text, { x: margin, y: cursor, size, font, color: rgb(0.09, 0.24, 0.19) });
    cursor -= leading;
  };
  for (const block of blocks.length ? blocks : [""]) {
    const mapped = winText(block);
    if (mapped.skipped) skipped = true;
    const words = mapped.text.split(/\s+/).filter(Boolean);
    let line = "";
    if (!words.length) {
      cursor -= leading;
      continue;
    }
    for (const word of words) {
      const next = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(next, size) > maxWidth && line) {
        paint(line);
        line = word;
      } else line = next;
    }
    if (line) paint(line);
  }
  for (const image of images) {
    const embedded = image.kind === "jpeg" ? await doc.embedJpg(image.bytes) : await doc.embedPng(image.bytes);
    page = doc.addPage([width, height]);
    const scale = Math.min((width - margin * 2) / embedded.width, (height - margin * 2) / embedded.height, 1);
    const drawWidth = embedded.width * scale;
    const drawHeight = embedded.height * scale;
    page.drawImage(embedded, { x: margin, y: height - margin - drawHeight, width: drawWidth, height: drawHeight });
  }
  if (doc.getPageCount() < 1) throw new OfficeError("Nothing could be written. The original was not changed.");
  return { bytes: await doc.save(), skipped };
}

export async function gridsToPdf(
  sheets: SheetGrid[],
  options: { paper: Paper; orientation: PaperOrientation; fitWidth: boolean; selected: string[] },
): Promise<{ bytes: Uint8Array; skipped: boolean; empty: string[]; uncached: number }> {
  const chosen = sheets.filter((sheet) => options.selected.includes(sheet.name));
  if (!chosen.length) throw new OfficeError("Select at least one worksheet.");
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const [width, height] = pageSize(options.paper, options.orientation);
  const margin = 36;
  let skipped = false;
  let uncached = 0;
  const empty: string[] = [];
  for (const sheet of chosen) {
    uncached += sheet.uncached;
    if (!sheet.rows.some((row) => row.some((cell) => cell.trim()))) {
      empty.push(sheet.name);
      continue;
    }
    const columns = Math.max(1, ...sheet.rows.map((row) => row.length));
    const size = options.fitWidth ? Math.max(7, Math.min(10, (width - margin * 2) / (columns * 8))) : 9;
    const colWidth = (width - margin * 2) / columns;
    const rowHeight = size + 8;
    let page = doc.addPage([width, height]);
    let cursor = height - margin;
    const drawRow = (row: string[], header: boolean) => {
      if (cursor < margin + rowHeight) {
        page = doc.addPage([width, height]);
        cursor = height - margin;
        if (!header && sheet.rows[0]) drawRow(sheet.rows[0], true);
      }
      row.forEach((cell, index) => {
        const mapped = winText(cell);
        if (mapped.skipped) skipped = true;
        const x = margin + index * colWidth;
        page.drawRectangle({ x, y: cursor - 4, width: colWidth, height: rowHeight, borderColor: rgb(0.78, 0.86, 0.81), borderWidth: 0.4 });
        const clipped = clip(mapped.text, font, size, colWidth - 6);
        page.drawText(clipped, { x: x + 3, y: cursor, size, font, color: rgb(0.09, 0.24, 0.19) });
      });
      cursor -= rowHeight;
    };
    page.drawText(winText(sheet.name).text, { x: margin, y: cursor, size: 12, font, color: rgb(0.03, 0.48, 0.34) });
    cursor -= 18;
    sheet.rows.forEach((row, index) => drawRow(row, index === 0));
  }
  if (doc.getPageCount() < 1) throw new OfficeError("Every selected worksheet is empty. The original was not changed.");
  return { bytes: await doc.save(), skipped, empty, uncached };
}

function clip(text: string, font: { widthOfTextAtSize: (value: string, size: number) => number }, size: number, width: number): string {
  if (font.widthOfTextAtSize(text, size) <= width) return text;
  let next = text;
  while (next.length > 1 && font.widthOfTextAtSize(`${next}…`, size) > width) next = next.slice(0, -1);
  return `${next}…`;
}
