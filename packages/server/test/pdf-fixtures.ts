/**
 * Minimal hand-built PDFs for text-layer tests: a born-digital page (visible
 * text, optional small logo) and a scanner page (a full-page image with the
 * scanner's OCR text laid over it invisibly, render mode 3, as iOS/Adobe Scan
 * and ocrmypdf produce). Valid xref, so pdf.js parses them without repair.
 */

const A4 = { width: 595, height: 842 };

export interface FixturePage {
  /** Lines of text, drawn top-down from y=780. */
  lines: string[];
  /** Text render mode: 0 = visible fill, 3 = invisible (scanner OCR layer). */
  renderMode?: 0 | 3;
  /** An image placed at [x, y, width, height] in page units. */
  image?: [number, number, number, number];
  /** Draw the text first, so the image is painted over it. */
  textUnderImage?: boolean;
}

function escapePdfString(s: string): string {
  return s.replace(/[\\()]/g, (c) => `\\${c}`);
}

/** Builds a PDF with Helvetica text and an 8×8 grey image per image slot. */
export function buildPdf(pages: FixturePage[]): Buffer {
  const objects: string[] = [];
  const add = (body: string): number => {
    objects.push(body);
    return objects.length;
  };

  const catalog = add('');
  const pagesObj = add('');
  const font = add(
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  );
  const pixels = '80'.repeat(64);
  const image = add(
    `<< /Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /ASCIIHexDecode /Length ${pixels.length + 1} >>\nstream\n${pixels}>\nendstream`,
  );

  const pageIds: number[] = [];
  for (const page of pages) {
    const drawImage: string[] = [];
    if (page.image) {
      const [x, y, w, h] = page.image;
      drawImage.push(`q ${w} 0 0 ${h} ${x} ${y} cm /Im0 Do Q`);
    }
    const text = [`BT /F1 11 Tf ${page.renderMode ?? 0} Tr 14 TL 50 780 Td`];
    for (const line of page.lines)
      text.push(`(${escapePdfString(line)}) Tj T*`);
    text.push('ET');
    const ops = page.textUnderImage
      ? [...text, ...drawImage]
      : [...drawImage, ...text];
    const content = ops.join('\n');
    const stream = add(
      `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
    );
    pageIds.push(
      add(
        `<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${A4.width} ${A4.height}] /Resources << /Font << /F1 ${font} 0 R >> /XObject << /Im0 ${image} 0 R >> >> /Contents ${stream} 0 R >>`,
      ),
    );
  }
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objects[pagesObj - 1] =
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets)
    out += `${String(off).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

export const INVOICE_LINES = [
  'Invoice No 2026-117',
  'Seller: Example Supplies OU, VAT EE100000001',
  'Buyer: Example Buyer OU',
  'Office chairs 2 x 150.00 EUR',
  'Subtotal 300.00 EUR  VAT 24% 72.00 EUR',
  'Total 372.00 EUR',
];

/** A born-digital invoice page: visible text and a small logo. */
export const digitalInvoicePdf = (): Buffer =>
  buildPdf([{ lines: INVOICE_LINES, image: [440, 760, 100, 50] }]);

/** A scanned page with an invisible OCR layer (iOS document scanner style). */
export const scannerOcrPdf = (lines: string[] = INVOICE_LINES): Buffer =>
  buildPdf([{ lines, renderMode: 3, image: [0, 0, A4.width, A4.height] }]);

/** A scanned page whose OCR text was left visible under the image. */
export const coveredScanPdf = (): Buffer =>
  buildPdf([
    {
      lines: INVOICE_LINES,
      image: [0, 0, A4.width, A4.height],
      textUnderImage: true,
    },
  ]);

/** A born-digital page on a full-page background image (a letterhead). */
export const letterheadPdf = (): Buffer =>
  buildPdf([{ lines: INVOICE_LINES, image: [0, 0, A4.width, A4.height] }]);

/** A digital first page followed by a scanned attachment. */
export const mixedPdf = (): Buffer =>
  buildPdf([
    { lines: INVOICE_LINES, image: [440, 760, 100, 50] },
    { lines: [], image: [0, 0, A4.width, A4.height] },
  ]);

/** A pure image scan: no text layer at all. */
export const imageOnlyPdf = (): Buffer =>
  buildPdf([{ lines: [], image: [0, 0, A4.width, A4.height] }]);
