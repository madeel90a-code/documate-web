export type PdfImage = {
  data: Uint8Array;
  width: number;
  height: number;
};

const text = new TextEncoder();

function concat(parts: Uint8Array[]): Uint8Array {
  const size = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** Multi-page PDF. Each scan page is fitted on its own sheet. Source bytes are copied, never edited. */
export function buildPdf(images: PdfImage[]): Uint8Array {
  if (images.length === 0) throw new Error("A scan needs at least one page.");

  const objects: Uint8Array[] = [];
  const pushObject = (body: Uint8Array) => {
    objects.push(body);
  };

  const pageWidth = 595.28;
  const pageHeight = 841.89;
  const kids: number[] = [];

  images.forEach((image, index) => {
    const pageId = 3 + index * 3;
    const contentId = pageId + 1;
    const imageId = pageId + 2;
    kids.push(pageId);

    const scale = Math.min(pageWidth / image.width, pageHeight / image.height);
    const drawW = (image.width * scale).toFixed(2);
    const drawH = (image.height * scale).toFixed(2);
    const originX = ((pageWidth - image.width * scale) / 2).toFixed(2);
    const originY = ((pageHeight - image.height * scale) / 2).toFixed(2);
    const content = `q\n${drawW} 0 0 ${drawH} ${originX} ${originY} cm\n/Im0 Do\nQ\n`;
    const contentBytes = text.encode(content);

    pushObject(
      text.encode(
        `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Contents ${contentId} 0 R /Resources << /XObject << /Im0 ${imageId} 0 R >> >> >>\nendobj\n`,
      ),
    );
    pushObject(
      concat([
        text.encode(`${contentId} 0 obj\n<< /Length ${contentBytes.length} >>\nstream\n`),
        contentBytes,
        text.encode("endstream\nendobj\n"),
      ]),
    );
    pushObject(
      concat([
        text.encode(
          `${imageId} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${image.data.length} >>\nstream\n`,
        ),
        image.data,
        text.encode("\nendstream\nendobj\n"),
      ]),
    );
  });

  const catalog = text.encode("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  const pages = text.encode(
    `2 0 obj\n<< /Type /Pages /Kids [${kids.map((id) => `${id} 0 R`).join(" ")}] /Count ${images.length} >>\nendobj\n`,
  );
  const allObjects = [catalog, pages, ...objects];
  const header = concat([text.encode("%PDF-1.4\n"), new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])]);
  const offsets: number[] = [0];
  let cursor = header.length;
  for (const object of allObjects) {
    offsets.push(cursor);
    cursor += object.length;
  }
  const xrefStart = cursor;
  let xref = `xref\n0 ${allObjects.length + 1}\n0000000000 65535 f \n`;
  for (let index = 1; index < offsets.length; index += 1) {
    xref += `${String(offsets[index]).padStart(10, "0")} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${allObjects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`;
  return concat([header, ...allObjects, text.encode(xref)]);
}
