import { PDFDocument } from "@cantoo/pdf-lib";
import { PdfToolError } from "./pdf-ops";
import { loadPdfjs } from "./pdfjs-client";

export type CompressLevel = "low" | "medium" | "high";

const PRESETS: Record<CompressLevel, { dpi: number; quality: number; label: string }> = {
  low: { dpi: 150, quality: 0.85, label: "Low" },
  medium: { dpi: 120, quality: 0.7, label: "Medium" },
  high: { dpi: 96, quality: 0.5, label: "High" },
};

export function compressLabel(level: CompressLevel): string {
  const preset = PRESETS[level];
  return `${preset.label} · ${preset.dpi} DPI / ${Math.round(preset.quality * 100)}% JPEG`;
}

function canvasToJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new PdfToolError("A page could not be compressed. The original was not changed."));
          return;
        }
        blob.arrayBuffer().then((buffer) => resolve(new Uint8Array(buffer)), reject);
      },
      "image/jpeg",
      quality,
    );
  });
}

export async function compressPdf(
  bytes: Uint8Array,
  level: CompressLevel,
  onPage?: (done: number, total: number) => void,
): Promise<{ bytes: Uint8Array; grew: boolean }> {
  const preset = PRESETS[level];
  const src = await PDFDocument.load(bytes);
  const out = await PDFDocument.create();
  const title = src.getTitle();
  const author = src.getAuthor();
  if (title) out.setTitle(title);
  if (author) out.setAuthor(author);
  const pdfjs = await loadPdfjs();
  const task = pdfjs.getDocument({ data: bytes.slice(0), verbosity: 0 });
  const pdf = await task.promise;
  try {
    for (let index = 0; index < pdf.numPages; index += 1) {
      onPage?.(index + 1, pdf.numPages);
      const page = await pdf.getPage(index + 1);
      const text = await page.getTextContent();
      const hasText = text.items.some((item) => "str" in item && item.str.trim().length > 0);
      if (hasText) {
        const [copied] = await out.copyPages(src, [index]);
        out.addPage(copied);
        continue;
      }
      const base = page.getViewport({ scale: 1 });
      let scale = preset.dpi / 72;
      const longest = Math.max(base.width, base.height) * scale;
      if (longest > 2200) scale *= 2200 / longest;
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const context = canvas.getContext("2d");
      if (!context) throw new PdfToolError("A page could not be compressed. The original was not changed.");
      await page.render({ canvasContext: context, canvas, viewport }).promise;
      const jpeg = await canvasToJpeg(canvas, preset.quality);
      const image = await out.embedJpg(jpeg);
      const next = out.addPage([base.width, base.height]);
      next.drawImage(image, { x: 0, y: 0, width: base.width, height: base.height });
    }
  } finally {
    await task.destroy();
  }
  const saved = await out.save({ useObjectStreams: false });
  return { bytes: saved, grew: saved.byteLength >= bytes.byteLength };
}
