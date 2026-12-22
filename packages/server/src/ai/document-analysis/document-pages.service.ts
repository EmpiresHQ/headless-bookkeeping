import { Injectable } from '@nestjs/common';
import sharp from 'sharp';
import { DocumentsService } from '../../documents/documents.service';
import { HeicDecoder, isHeicMagicBytes } from '../../triage/heic-decoder';
import { ImageScaler } from '../../triage/image-scaler';
import { PdfRasterizer } from '../../triage/pdf-rasterizer';
import { PdfTextExtractor } from '../../triage/pdf-text-extractor';
import { AnalysisInput } from './session-messages';

/** PDF render resolution for the vision model: A4 ≈ 910×1290 px, ≈1.1k image
 *  tokens per page on Qwen; dense invoices were read correctly at this size. */
export const VISION_RENDER_DPI = 110;
/** Pages sent in one session. A longer file is refused, never truncated. */
export const MAX_ANALYSIS_PAGES = 8;

export type PagesOutcome =
  | { ok: true; input: AnalysisInput }
  | {
      ok: false;
      reason: 'unsupported-type' | 'unreadable' | 'too-many-pages';
      detail: string;
    };

/**
 * Prepares a Document for the analysis session (ADR-0046: preparing the input
 * is not inference). A born-digital PDF is sent as its own text layer; any
 * other PDF is rasterised (a scanner's OCR layer is ignored: it is a guess),
 * photos are downscaled, HEIC is transcoded to PNG.
 */
@Injectable()
export class DocumentPagesService {
  constructor(
    private readonly documents: DocumentsService,
    private readonly rasterizer: PdfRasterizer,
    private readonly pdfText: PdfTextExtractor,
    private readonly heic: HeicDecoder,
    private readonly scaler: ImageScaler,
  ) {}

  async pagesFor(documentId: number): Promise<PagesOutcome> {
    const file = await this.documents.getFile(documentId);
    return this.pagesOf(file.buffer, file.mimeType);
  }

  async pagesOf(buffer: Buffer, mimeType: string): Promise<PagesOutcome> {
    const mime = mimeType.toLowerCase();
    if (mime === 'application/pdf') return this.pdfPages(buffer);
    const isHeic =
      mime === 'image/heic' ||
      mime === 'image/heif' ||
      isHeicMagicBytes(buffer);
    if (isHeic) {
      const png = await this.heic.toPng(buffer);
      if (!png) {
        return {
          ok: false,
          reason: 'unreadable',
          detail: 'HEIC/HEIF image could not be decoded',
        };
      }
      return this.imagePage(png, 'image/png');
    }
    if (mime.startsWith('image/')) return this.imagePage(buffer, mime);
    return {
      ok: false,
      reason: 'unsupported-type',
      detail: `Unsupported document type for analysis: ${mimeType}`,
    };
  }

  private async pdfPages(pdf: Buffer): Promise<PagesOutcome> {
    const layer = await this.pdfText.readTextLayer(pdf, {
      maxPages: MAX_ANALYSIS_PAGES,
    });
    if (layer.kind !== 'unreadable' && layer.pageCount > MAX_ANALYSIS_PAGES) {
      return tooManyPages();
    }
    if (layer.kind === 'digital') {
      return {
        ok: true,
        input: { kind: 'text', text: layer.text, pageCount: layer.pageCount },
      };
    }
    // A scan, or a PDF pdf.js cannot open (poppler may still render it).
    const rendered = await this.rasterizer.toPngPages(pdf, {
      dpi: VISION_RENDER_DPI,
      maxPages: MAX_ANALYSIS_PAGES + 1,
    });
    if (rendered.length === 0) {
      return {
        ok: false,
        reason: 'unreadable',
        detail: 'PDF could not be rendered to page images',
      };
    }
    if (rendered.length > MAX_ANALYSIS_PAGES) return tooManyPages();
    return {
      ok: true,
      input: {
        kind: 'images',
        pages: rendered.map((buffer) => ({ buffer, mimeType: 'image/png' })),
      },
    };
  }

  private async imagePage(
    image: Buffer,
    mimeType: string,
  ): Promise<PagesOutcome> {
    const scaled = await this.scaler.downscale(image, mimeType);
    if (scaled.mimeType === 'image/png' || scaled.mimeType === 'image/jpeg') {
      return {
        ok: true,
        input: {
          kind: 'images',
          pages: [{ buffer: scaled.buffer, mimeType: scaled.mimeType }],
        },
      };
    }
    try {
      const png = await sharp(scaled.buffer).png().toBuffer();
      return {
        ok: true,
        input: {
          kind: 'images',
          pages: [{ buffer: png, mimeType: 'image/png' }],
        },
      };
    } catch (error) {
      return {
        ok: false,
        reason: 'unreadable',
        detail: `Image could not be converted for analysis: ${String(error)}`,
      };
    }
  }
}

const tooManyPages = (): PagesOutcome => ({
  ok: false,
  reason: 'too-many-pages',
  detail: `PDF has more than ${MAX_ANALYSIS_PAGES} pages; analyse it manually`,
});
