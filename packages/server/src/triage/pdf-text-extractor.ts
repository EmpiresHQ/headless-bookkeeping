import { Injectable, Logger } from '@nestjs/common';
import {
  analyseOperatorList,
  classifyTextLayer,
  PdfOperatorList,
  PdfPageLayer,
  PdfTextLayer,
} from './pdf-text-layer';

/** A positioned text fragment from pdf.js' `getTextContent()`. */
interface PdfTextItem {
  str: string;
  // Affine transform; [4] = x, [5] = y (PDF user-space units).
  transform: number[];
  width: number;
}

// Two fragments are on the same visual line when their baselines differ by no
// more than this (PDF units).
const Y_TOLERANCE = 1;
// Insert a space between same-line fragments when the horizontal gap exceeds
// this. pdf.js often emits each word as a separate fragment with NO trailing
// space, so without this the default render glues words together
// ("Invoiceto", "FinanceApS"). Tuned on real EU invoices: small enough to keep
// "services in" split, large enough not to shatter tight numeric columns.
const X_GAP_SPACE = 2;

/** The pdf.js build that ships inside pdf-parse (pdf-parse itself is unused). */
interface PdfJsPage {
  view: number[];
  getOperatorList(): Promise<PdfOperatorList>;
  getTextContent(opts: {
    normalizeWhitespace: boolean;
    disableCombineTextItems: boolean;
  }): Promise<{ items: PdfTextItem[] }>;
}
interface PdfJs {
  PDFJS: { disableFontFace: boolean; disableWorker: boolean };
  OPS: Record<string, number>;
  getDocument(params: {
    data: Uint8Array;
    disableFontFace: boolean;
    nativeImageDecoderSupport: 'none';
  }): {
    promise: Promise<{
      numPages: number;
      getPage(n: number): Promise<PdfJsPage>;
      destroy(): Promise<void>;
    }>;
  };
}

let pdfJs: PdfJs | null = null;
function loadPdfJs(): PdfJs {
  if (!pdfJs) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    pdfJs = require('pdf-parse/lib/pdf.js/v1.10.100/build/pdf.js') as PdfJs;
    // Fonts are only measured, never drawn: without this pdf.js 1.10 reaches
    // for document.createElement('style') in Node while building the
    // operator list, and throws outside any promise.
    pdfJs.PDFJS.disableFontFace = true;
    pdfJs.PDFJS.disableWorker = true;
  }
  return pdfJs;
}
const pdfJsOps = (): Record<string, number> => loadPdfJs().OPS;

/**
 * Rebuild a page's plain text from positioned fragments, restoring the spaces
 * and line breaks that pdf.js drops. Exported for unit testing. Pure.
 */
export function reconstructPageText(items: PdfTextItem[]): string {
  let out = '';
  let lastY: number | null = null;
  let lastEndX: number | null = null;
  for (const it of items) {
    const x = it.transform[4];
    const y = it.transform[5];
    if (lastY !== null && Math.abs(y - lastY) > Y_TOLERANCE) {
      // New line: never a leading space (the else-if below is skipped); lastEndX
      // is refreshed at the end of this iteration regardless.
      out += '\n';
    } else if (lastEndX !== null && x - lastEndX > X_GAP_SPACE) {
      out += ' ';
    }
    out += it.str;
    lastY = y;
    lastEndX = x + (it.width ?? 0);
  }
  return out;
}

/**
 * Reads the embedded text layer of a PDF, in-process, with no ML and minimal
 * memory (pure JS) — the cheap path that keeps a $5 VPS idle for
 * software-generated invoices — and says whether that text is the document's
 * own or a scanner's (pdf-text-layer.ts).
 *
 * Word spacing is rebuilt from glyph positions (reconstructPageText): pdf.js
 * concatenates positioned fragments without spaces, which mangles invoices
 * ("Invoiceto", merged table columns) and in turn wrecks classification.
 */
@Injectable()
export class PdfTextExtractor {
  private readonly logger = new Logger(PdfTextExtractor.name);

  /**
   * Reads every page's text layer and drawing operators, and decides whether
   * the text is the document's own (born-digital) or a scanner's OCR guess laid
   * over a page image (see classifyTextLayer). Never throws: a PDF pdf.js
   * cannot open is 'unreadable'.
   */
  async readTextLayer(
    pdf: Buffer,
    opts: { maxPages?: number } = {},
  ): Promise<PdfTextLayer> {
    try {
      const doc = await loadPdfJs().getDocument({
        data: new Uint8Array(pdf),
        disableFontFace: true,
        // pdf.js 1.10 otherwise hands JPEGs to the DOM (`new Image()`), which
        // throws in Node outside any promise and takes the process down.
        nativeImageDecoderSupport: 'none',
      }).promise;
      try {
        const pageCount = doc.numPages;
        // Past the cap the caller refuses the file; reading the rest is waste.
        const readable = Math.min(pageCount, opts.maxPages ?? pageCount);
        const pages: PdfPageLayer[] = [];
        for (let n = 1; n <= readable; n++) {
          const page = await doc.getPage(n);
          const [operators, content] = await Promise.all([
            page.getOperatorList(),
            page.getTextContent({
              normalizeWhitespace: false,
              disableCombineTextItems: false,
            }),
          ]);
          pages.push({
            text: reconstructPageText(content.items),
            ...analyseOperatorList(operators, page.view, pdfJsOps()),
          });
        }
        return classifyTextLayer(pages, pageCount);
      } finally {
        await doc.destroy();
      }
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.debug(`PDF text layer unreadable: ${err.message}`);
      return { kind: 'unreadable' };
    }
  }
}
