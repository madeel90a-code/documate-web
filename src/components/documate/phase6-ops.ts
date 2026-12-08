import { sniffImage } from "./phase4-ops";

export type ImageToolId = "compress" | "resize" | "crop" | "convert" | "editor";
export type FilterName = "none" | "grayscale" | "sepia" | "cool" | "vivid";

export const MAX_EDGE = 4096;

export type CropBox = { x: number; y: number; w: number; h: number };

export type EditState = {
  brightness: number;
  contrast: number;
  saturation: number;
  filter: FilterName;
  turns: number;
  flipH: boolean;
  flipV: boolean;
  crop: CropBox;
};

export const CROP_PRESETS: { id: string; label: string; ratio: number | null }[] = [
  { id: "free", label: "Free", ratio: null },
  { id: "1:1", label: "1:1", ratio: 1 },
  { id: "4:3", label: "4:3", ratio: 4 / 3 },
  { id: "16:9", label: "16:9", ratio: 16 / 9 },
  { id: "a4", label: "A4", ratio: 210 / 297 },
];

export function imageToolFromLabel(label: string): ImageToolId | null {
  if (label === "Compress") return "compress";
  if (label === "Resize") return "resize";
  if (label === "Crop") return "crop";
  if (label === "JPG ↔ PNG") return "convert";
  if (label === "Image Editor") return "editor";
  return null;
}

export function evenDim(value: number, max = MAX_EDGE): number {
  if (!Number.isFinite(value)) return 2;
  const rounded = Math.round(value / 2) * 2;
  return Math.max(2, Math.min(max, rounded));
}

export function fitEdge(width: number, height: number, max = MAX_EDGE): { width: number; height: number; scaled: boolean } {
  const edge = Math.max(width, height);
  if (edge <= max) return { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)), scaled: false };
  const scale = max / edge;
  return { width: evenDim(width * scale, max), height: evenDim(height * scale, max), scaled: true };
}

export function resizeLocked(
  width: number,
  height: number,
  next: number,
  axis: "w" | "h",
  lock: boolean,
): { width: number; height: number } {
  if (!lock || width < 1 || height < 1) {
    return axis === "w" ? { width: evenDim(next), height: evenDim(height) } : { width: evenDim(width), height: evenDim(next) };
  }
  const ratio = width / height;
  if (axis === "w") {
    const resizedWidth = evenDim(next);
    return { width: resizedWidth, height: evenDim(resizedWidth / ratio) };
  }
  const resizedHeight = evenDim(next);
  return { width: evenDim(resizedHeight * ratio), height: resizedHeight };
}

export function clampCrop(box: CropBox, srcW: number, srcH: number): CropBox {
  const w = Math.max(2, Math.min(box.w, srcW));
  const h = Math.max(2, Math.min(box.h, srcH));
  const x = Math.min(Math.max(0, box.x), Math.max(0, srcW - w));
  const y = Math.min(Math.max(0, box.y), Math.max(0, srcH - h));
  return { x, y, w, h };
}

export function presetCrop(srcW: number, srcH: number, ratio: number | null): CropBox {
  if (!ratio || srcW < 2 || srcH < 2) return { x: 0, y: 0, w: srcW, h: srcH };
  let w = srcW;
  let h = w / ratio;
  if (h > srcH) {
    h = srcH;
    w = h * ratio;
  }
  return clampCrop({ x: (srcW - w) / 2, y: (srcH - h) / 2, w, h }, srcW, srcH);
}

export function filterCss(filter: FilterName, brightness: number, contrast: number, saturation: number): string {
  const parts = [`brightness(${1 + brightness / 100})`, `contrast(${1 + contrast / 100})`, `saturate(${1 + saturation / 100})`];
  if (filter === "grayscale") parts.push("grayscale(1)");
  if (filter === "sepia") parts.push("sepia(0.85)");
  if (filter === "cool") parts.push("hue-rotate(18deg)", "saturate(1.15)");
  if (filter === "vivid") parts.push("saturate(1.55)");
  return parts.join(" ");
}

export function pushHistory<T>(stack: T[], current: T, limit = 10): T[] {
  const next = [...stack, structuredClone(current)];
  return next.length > limit ? next.slice(next.length - limit) : next;
}

export function readJpegOrientation(bytes: Uint8Array): number {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return 1;
  let offset = 2;
  while (offset + 4 < bytes.length) {
    if (bytes[offset] !== 0xff) return 1;
    const marker = bytes[offset + 1];
    if (marker === 0xda || marker === 0xd9) return 1;
    const size = (bytes[offset + 2] << 8) | bytes[offset + 3];
    if (size < 2 || offset + 2 + size > bytes.length) return 1;
    if (marker === 0xe1 && size > 14) {
      const start = offset + 4;
      if (bytes[start] === 0x45 && bytes[start + 1] === 0x78 && bytes[start + 2] === 0x69 && bytes[start + 3] === 0x66) {
        return orientationFromTiff(bytes, start + 6);
      }
    }
    offset += 2 + size;
  }
  return 1;
}

function orientationFromTiff(bytes: Uint8Array, tiff: number): number {
  if (tiff + 8 >= bytes.length) return 1;
  const little = bytes[tiff] === 0x49;
  const u16 = (at: number) => {
    const index = tiff + at;
    if (index + 1 >= bytes.length) return 0;
    return little ? bytes[index] | (bytes[index + 1] << 8) : (bytes[index] << 8) | bytes[index + 1];
  };
  const u32 = (at: number) => {
    const index = tiff + at;
    if (index + 3 >= bytes.length) return 0;
    return little
      ? (bytes[index] | (bytes[index + 1] << 8) | (bytes[index + 2] << 16) | (bytes[index + 3] << 24)) >>> 0
      : ((bytes[index] << 24) | (bytes[index + 1] << 16) | (bytes[index + 2] << 8) | bytes[index + 3]) >>> 0;
  };
  if (u16(2) !== 0x2a) return 1;
  const ifd = u32(4);
  const count = u16(ifd);
  if (!count || count > 80) return 1;
  for (let entry = 0; entry < count; entry += 1) {
    const at = ifd + 2 + entry * 12;
    if (tiff + at + 10 >= bytes.length) return 1;
    if (u16(at) === 0x0112) {
      const value = u16(at + 8);
      return value >= 1 && value <= 8 ? value : 1;
    }
  }
  return 1;
}

export function sampleTransparent(data: Uint8ClampedArray): boolean {
  for (let index = 3; index < data.length; index += 16) {
    if (data[index] < 250) return true;
  }
  return false;
}

export type PreparedImage = {
  canvas: HTMLCanvasElement;
  format: "jpeg" | "png";
  scaled: boolean;
  transparent: boolean;
};

export async function prepareImage(bytes: Uint8Array): Promise<PreparedImage> {
  const format = sniffImage(bytes);
  if (!format) {
    throw new Error("HEIC, GIF, RAW, and WebP are not supported. Choose a JPEG or PNG. The original was not changed.");
  }
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  copy.set(bytes);
  const blob = new Blob([copy], { type: format === "jpeg" ? "image/jpeg" : "image/png" });
  const probe = await createImageBitmap(blob);
  const edge = Math.max(probe.width, probe.height);
  const sample = edge > MAX_EDGE
    ? await createImageBitmap(blob, {
        resizeWidth: Math.max(1, Math.round((probe.width * MAX_EDGE) / edge)),
        resizeHeight: Math.max(1, Math.round((probe.height * MAX_EDGE) / edge)),
        resizeQuality: "high",
      })
    : probe;
  if (sample !== probe) probe.close();
  const orientation = format === "jpeg" ? readJpegOrientation(bytes) : 1;
  const swapped = orientation >= 5;
  const width = swapped ? sample.height : sample.width;
  const height = swapped ? sample.width : sample.height;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Could not read this image.");
  context.save();
  applyOrientation(context, orientation, sample.width, sample.height);
  context.drawImage(sample, 0, 0);
  context.restore();
  sample.close();
  const pixels = context.getImageData(0, 0, Math.min(width, 64), Math.min(height, 64)).data;
  return { canvas, format, scaled: edge > MAX_EDGE, transparent: format === "png" && sampleTransparent(pixels) };
}

function applyOrientation(context: CanvasRenderingContext2D, orientation: number, width: number, height: number) {
  switch (orientation) {
    case 2:
      context.transform(-1, 0, 0, 1, width, 0);
      break;
    case 3:
      context.transform(-1, 0, 0, -1, width, height);
      break;
    case 4:
      context.transform(1, 0, 0, -1, 0, height);
      break;
    case 5:
      context.transform(0, 1, 1, 0, 0, 0);
      break;
    case 6:
      context.transform(0, 1, -1, 0, height, 0);
      break;
    case 7:
      context.transform(0, -1, -1, 0, height, width);
      break;
    case 8:
      context.transform(0, -1, 1, 0, 0, width);
      break;
    default:
      break;
  }
}

export function renderEdited(source: HTMLCanvasElement, edit: EditState, flatten: boolean): HTMLCanvasElement {
  const crop = clampCrop(edit.crop, source.width, source.height);
  const cropped = document.createElement("canvas");
  cropped.width = Math.max(1, Math.round(crop.w));
  cropped.height = Math.max(1, Math.round(crop.h));
  const cropContext = cropped.getContext("2d");
  if (!cropContext) throw new Error("Could not prepare this image.");
  cropContext.drawImage(source, crop.x, crop.y, crop.w, crop.h, 0, 0, cropped.width, cropped.height);
  const turned = edit.turns % 2 === 1;
  const width = turned ? cropped.height : cropped.width;
  const height = turned ? cropped.width : cropped.height;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, width);
  canvas.height = Math.max(1, height);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Could not prepare this image.");
  if (flatten) {
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  context.save();
  context.translate(canvas.width / 2, canvas.height / 2);
  context.rotate((edit.turns * Math.PI) / 2);
  context.scale(edit.flipH ? -1 : 1, edit.flipV ? -1 : 1);
  context.filter = filterCss(edit.filter, edit.brightness, edit.contrast, edit.saturation);
  context.drawImage(cropped, -cropped.width / 2, -cropped.height / 2);
  context.restore();
  return canvas;
}

export async function canvasBlob(canvas: HTMLCanvasElement, format: "jpeg" | "png", quality = 0.86): Promise<Blob> {
  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob(resolve, format === "jpeg" ? "image/jpeg" : "image/png", quality);
  });
  if (!blob || blob.size < 1) throw new Error("Could not save this image. The original was not changed.");
  return blob;
}

export function baseEdit(width: number, height: number): EditState {
  return {
    brightness: 0,
    contrast: 0,
    saturation: 0,
    filter: "none",
    turns: 0,
    flipH: false,
    flipV: false,
    crop: { x: 0, y: 0, w: width, h: height },
  };
}
