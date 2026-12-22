import { PdfTextExtractor, reconstructPageText } from './pdf-text-extractor';
import {
  coveredScanPdf,
  digitalInvoicePdf,
  imageOnlyPdf,
  letterheadPdf,
  mixedPdf,
  scannerOcrPdf,
} from '../../test/pdf-fixtures';

// Real pdf.js over hand-built PDFs (test/pdf-fixtures.ts).
describe('PdfTextExtractor.readTextLayer', () => {
  const read = (pdf: Buffer) => new PdfTextExtractor().readTextLayer(pdf);

  it('returns the text of a born-digital invoice', async () => {
    const layer = await read(digitalInvoicePdf());
    expect(layer).toMatchObject({ kind: 'digital', pageCount: 1 });
    if (layer.kind !== 'digital') return;
    expect(layer.text).toContain('Invoice No 2026-117');
    expect(layer.text).toContain('Total 372.00 EUR');
  });

  it('keeps a letterhead page (text drawn over a full-page image) digital', async () => {
    expect((await read(letterheadPdf())).kind).toBe('digital');
  });

  it("treats a scanner's invisible OCR layer as a scan, not as text", async () => {
    expect(await read(scannerOcrPdf())).toEqual({
      kind: 'scanned',
      pageCount: 1,
      reason: 'picture-pages',
    });
  });

  it('treats visible text hidden under a page image as a scan', async () => {
    expect((await read(coveredScanPdf())).kind).toBe('scanned');
  });

  it('treats an image-only PDF as a scan with no text', async () => {
    expect(await read(imageOnlyPdf())).toEqual({
      kind: 'scanned',
      pageCount: 1,
      reason: 'no-text',
    });
  });

  it('sends a digital page with a scanned attachment to the pictures', async () => {
    expect(await read(mixedPdf())).toMatchObject({
      kind: 'scanned',
      pageCount: 2,
    });
  });

  it('reads no further than maxPages but reports the real page count', async () => {
    const layer = await new PdfTextExtractor().readTextLayer(mixedPdf(), {
      maxPages: 1,
    });
    expect(layer).toMatchObject({ kind: 'digital', pageCount: 2 });
  });

  it('returns unreadable for bytes that are not a PDF', async () => {
    expect(await read(Buffer.from('not a pdf'))).toEqual({
      kind: 'unreadable',
    });
  });
});

describe('reconstructPageText', () => {
  const item = (str: string, x: number, y: number, width: number) => ({
    str,
    transform: [1, 0, 0, 1, x, y],
    width,
  });

  it('inserts a space between same-line fragments separated by a gap', () => {
    // pdf.js emits "Invoice" and "to" as separate fragments with no space;
    // the gap (44 - 40 = 4 > 2) must become a single space.
    const text = reconstructPageText([
      item('Invoice', 0, 100, 40),
      item('to', 44, 100, 10),
    ]);
    expect(text).toBe('Invoice to');
  });

  it('does NOT split tightly-kerned fragments of one word', () => {
    // Gap 0.5 < 2 → no space: "Fin" + "ance" stays "Finance".
    const text = reconstructPageText([
      item('Fin', 0, 100, 20),
      item('ance', 20.5, 100, 25),
    ]);
    expect(text).toBe('Finance');
  });

  it('breaks a line when the baseline drops', () => {
    const text = reconstructPageText([
      item('Invoice', 0, 100, 40),
      item('Acme', 0, 88, 30),
    ]);
    expect(text).toBe('Invoice\nAcme');
  });
});
