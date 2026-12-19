import { buildPdf } from "./pdf-build";
import { assertRoom } from "./phase5-ops";

export type ScanFilter = "original" | "grayscale" | "bw";

export type NormPoint = { x: number; y: number };

export type ScanPage = {
  id: string;
  jpeg: Blob;
  filter: ScanFilter;
  corners: [NormPoint, NormPoint, NormPoint, NormPoint];
};

const DB_NAME = "documate";
const DB_STORE = "blobs";

export function fullCorners(): [NormPoint, NormPoint, NormPoint, NormPoint] {
  return [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
    { x: 1, y: 1 },
    { x: 0, y: 1 },
  ];
}

export function pageId(): string {
  return crypto.randomUUID();
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(DB_STORE)) db.createObjectStore(DB_STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function idbGet(key: string): Promise<unknown> {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(DB_STORE, "readonly");
        const request = tx.objectStore(DB_STORE).get(key);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      }),
  );
}

function idbSet(key: string, value: unknown): Promise<void> {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(DB_STORE, "readwrite");
        tx.objectStore(DB_STORE).put(value, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      }),
  );
}

function idbDelete(key: string): Promise<void> {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(DB_STORE, "readwrite");
        tx.objectStore(DB_STORE).delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      }),
  );
}

function idbKeys(): Promise<string[]> {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const request = db.transaction(DB_STORE, "readonly").objectStore(DB_STORE).getAllKeys();
        request.onsuccess = () => resolve(request.result.map((key) => String(key)));
        request.onerror = () => reject(request.error);
      }),
  );
}

type StoredPage = {
  id: string;
  filter: ScanFilter;
  corners: ScanPage["corners"];
};

export async function loadSession(): Promise<ScanPage[]> {
  const stored = (await idbGet("scan-session")) as StoredPage[] | undefined;
  if (!stored?.length) return [];
  const pages: ScanPage[] = [];
  for (const page of stored) {
    const jpeg = (await idbGet(`page:${page.id}`)) as Blob | undefined;
    if (!jpeg) continue;
    pages.push({ id: page.id, jpeg, filter: page.filter, corners: page.corners });
  }
  return pages;
}

export async function saveSession(pages: ScanPage[]): Promise<void> {
  const previous = ((await idbGet("scan-session")) as StoredPage[] | undefined) ?? [];
  const keep = new Set(pages.map((page) => page.id));
  for (const page of previous) {
    if (!keep.has(page.id)) await idbDelete(`page:${page.id}`);
  }
  for (const page of pages) {
    await idbSet(`page:${page.id}`, page.jpeg);
  }
  await idbSet(
    "scan-session",
    pages.map((page) => ({ id: page.id, filter: page.filter, corners: page.corners })),
  );
}

export async function clearSession(): Promise<void> {
  const previous = ((await idbGet("scan-session")) as StoredPage[] | undefined) ?? [];
  for (const page of previous) await idbDelete(`page:${page.id}`);
  await idbDelete("scan-session");
}

export async function purgeTemps(): Promise<number> {
  const keys = await idbKeys();
  const doomed = keys.filter((key) => key.startsWith("tmp:") || key.startsWith("thumb:"));
  for (const key of doomed) await idbDelete(key);
  return doomed.length;
}

export async function deleteStored(id: string): Promise<void> {
  await idbDelete(`pdf:${id}`);
  await idbDelete(`file:${id}`);
}

export async function savePdf(id: string, bytes: Uint8Array): Promise<void> {
  await assertRoom(bytes.byteLength);
  await idbSet(`pdf:${id}`, bytes);
}

export async function saveBytes(id: string, bytes: Uint8Array): Promise<void> {
  await assertRoom(bytes.byteLength);
  await idbSet(`file:${id}`, bytes);
}

export async function loadBytes(id: string): Promise<Uint8Array<ArrayBuffer> | null> {
  const bytes = (await idbGet(`file:${id}`)) as Uint8Array | undefined;
  if (!bytes) return null;
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  copy.set(bytes);
  return copy;
}

export async function loadPdfBytes(id: string): Promise<Uint8Array<ArrayBuffer> | null> {
  const bytes = (await idbGet(`pdf:${id}`)) as Uint8Array | undefined;
  if (!bytes) return null;
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  copy.set(bytes);
  return copy;
}

export async function loadPdf(id: string): Promise<Blob | null> {
  const bytes = await loadPdfBytes(id);
  if (!bytes) return null;
  return new Blob([bytes], { type: "application/pdf" });
}

export async function openRearCamera(): Promise<MediaStream> {
  const devices = navigator.mediaDevices;
  if (!window.isSecureContext || !devices?.getUserMedia) {
    throw new Error("Camera is not available in this browser.");
  }
  const attempts: MediaTrackConstraints[] = [
    { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
    { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
    { facingMode: { ideal: "environment" } },
  ];
  let last: unknown;
  for (const video of attempts) {
    try {
      return await devices.getUserMedia({ video, audio: false });
    } catch (error) {
      last = error;
    }
  }
  throw last instanceof Error ? last : new Error("Camera is not available.");
}

export async function blobFromFile(file: Blob, maxEdge = 2560): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Could not prepare this photo.");
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  const blob = await canvasToJpeg(canvas);
  if (!blob) throw new Error("Could not prepare this photo.");
  return blob;
}

function canvasToJpeg(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
}

function solve(matrix: number[][], values: number[]): number[] {
  const size = values.length;
  const rows = matrix.map((row, index) => [...row, values[index]]);
  for (let col = 0; col < size; col += 1) {
    let pivot = col;
    for (let row = col + 1; row < size; row += 1) {
      if (Math.abs(rows[row][col]) > Math.abs(rows[pivot][col])) pivot = row;
    }
    [rows[col], rows[pivot]] = [rows[pivot], rows[col]];
    const divisor = rows[col][col] || 1e-8;
    for (let cell = col; cell <= size; cell += 1) rows[col][cell] /= divisor;
    for (let row = 0; row < size; row += 1) {
      if (row === col) continue;
      const factor = rows[row][col];
      for (let cell = col; cell <= size; cell += 1) rows[row][cell] -= factor * rows[col][cell];
    }
  }
  return rows.map((row) => row[size]);
}

function almostFull(corners: ScanPage["corners"]): boolean {
  const expected = fullCorners();
  return corners.every((point, index) => {
    return Math.abs(point.x - expected[index].x) < 0.02 && Math.abs(point.y - expected[index].y) < 0.02;
  });
}

function warp(
  source: ImageData,
  corners: ScanPage["corners"],
  outW: number,
  outH: number,
): ImageData {
  const src = corners.map((point) => ({ x: point.x * (source.width - 1), y: point.y * (source.height - 1) }));
  const dest = [
    { x: 0, y: 0 },
    { x: outW - 1, y: 0 },
    { x: outW - 1, y: outH - 1 },
    { x: 0, y: outH - 1 },
  ];
  const flat: number[][] = [];
  const values: number[] = [];
  for (let index = 0; index < 4; index += 1) {
    const { x, y } = dest[index];
    const { x: u, y: v } = src[index];
    flat.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    values.push(u);
    flat.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    values.push(v);
  }
  const h = solve(flat, values);
  const map = (x: number, y: number) => {
    const w = h[6] * x + h[7] * y + 1;
    return {
      x: (h[0] * x + h[1] * y + h[2]) / w,
      y: (h[3] * x + h[4] * y + h[5]) / w,
    };
  };
  const output = new ImageData(outW, outH);
  const srcData = source.data;
  const dstData = output.data;
  for (let y = 0; y < outH; y += 1) {
    for (let x = 0; x < outW; x += 1) {
      const sample = map(x, y);
      const sx = Math.max(0, Math.min(source.width - 1, Math.round(sample.x)));
      const sy = Math.max(0, Math.min(source.height - 1, Math.round(sample.y)));
      const from = (sy * source.width + sx) * 4;
      const to = (y * outW + x) * 4;
      dstData[to] = srcData[from];
      dstData[to + 1] = srcData[from + 1];
      dstData[to + 2] = srcData[from + 2];
      dstData[to + 3] = 255;
    }
  }
  return output;
}

export async function renderPageBlob(page: ScanPage, maxEdge = 2560): Promise<Blob> {
  const bitmap = await createImageBitmap(page.jpeg);
  const crop = !almostFull(page.corners);
  const edgeA = Math.hypot(
    (page.corners[1].x - page.corners[0].x) * bitmap.width,
    (page.corners[1].y - page.corners[0].y) * bitmap.height,
  );
  const edgeB = Math.hypot(
    (page.corners[3].x - page.corners[0].x) * bitmap.width,
    (page.corners[3].y - page.corners[0].y) * bitmap.height,
  );
  const targetW = crop ? Math.max(1, Math.round(edgeA)) : bitmap.width;
  const targetH = crop ? Math.max(1, Math.round(edgeB)) : bitmap.height;
  const scale = Math.min(1, maxEdge / Math.max(targetW, targetH));
  const width = Math.max(1, Math.round(targetW * scale));
  const height = Math.max(1, Math.round(targetH * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Could not render this page.");

  if (!crop) {
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.filter = page.filter === "original" ? "none" : "grayscale(1)";
    context.drawImage(bitmap, 0, 0, width, height);
    context.filter = "none";
  } else {
    const sourceCanvas = document.createElement("canvas");
    sourceCanvas.width = bitmap.width;
    sourceCanvas.height = bitmap.height;
    const sourceContext = sourceCanvas.getContext("2d", { willReadFrequently: true });
    if (!sourceContext) throw new Error("Could not render this page.");
    sourceContext.drawImage(bitmap, 0, 0);
    const warped = warp(sourceContext.getImageData(0, 0, bitmap.width, bitmap.height), page.corners, width, height);
    context.putImageData(warped, 0, 0);
    if (page.filter !== "original") {
      const gray = context.getImageData(0, 0, width, height);
      for (let index = 0; index < gray.data.length; index += 4) {
        const value = Math.round(gray.data[index] * 0.299 + gray.data[index + 1] * 0.587 + gray.data[index + 2] * 0.114);
        gray.data[index] = value;
        gray.data[index + 1] = value;
        gray.data[index + 2] = value;
      }
      context.putImageData(gray, 0, 0);
    }
  }

  if (page.filter === "bw") {
    const frame = context.getImageData(0, 0, width, height);
    for (let index = 0; index < frame.data.length; index += 4) {
      const luma = Math.round(frame.data[index] * 0.299 + frame.data[index + 1] * 0.587 + frame.data[index + 2] * 0.114);
      const value = luma > 168 ? 255 : 0;
      frame.data[index] = value;
      frame.data[index + 1] = value;
      frame.data[index + 2] = value;
    }
    context.putImageData(frame, 0, 0);
  }
  bitmap.close();
  const blob = await canvasToJpeg(canvas);
  if (!blob) throw new Error("Could not render this page.");
  return blob;
}

async function jpegSize(blob: Blob): Promise<{ data: Uint8Array; width: number; height: number }> {
  const bitmap = await createImageBitmap(blob);
  const width = bitmap.width;
  const height = bitmap.height;
  bitmap.close();
  return { data: new Uint8Array(await blob.arrayBuffer()), width, height };
}

export async function pagesToPdf(pages: ScanPage[]): Promise<Uint8Array> {
  const images = [];
  for (const page of pages) {
    images.push(await jpegSize(await renderPageBlob(page)));
  }
  return buildPdf(images);
}

export async function captureFrame(video: HTMLVideoElement): Promise<Blob> {
  const width = video.videoWidth;
  const height = video.videoHeight;
  if (!width || !height) throw new Error("Camera is not ready yet.");
  const scale = Math.min(1, 2560 / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Could not capture this frame.");
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  const blob = await canvasToJpeg(canvas);
  if (!blob) throw new Error("Could not capture this frame.");
  return blob;
}
