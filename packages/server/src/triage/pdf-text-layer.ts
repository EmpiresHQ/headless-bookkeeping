/**
 * Tells a PDF's own text from a scanner's. A born-digital invoice carries its
 * text as drawn glyphs: reading them is exact and needs no model. A scanned
 * page is an image, and scanner apps (the iPhone document scanner, Adobe Scan,
 * ocrmypdf) often lay their own OCR guess over it as invisible text. That text
 * passes a length check yet is frequently wrong (dropped digits, merged
 * columns), so a page that is really a picture must be read from the picture.
 */

/** pdf.js `getOperatorList()` result: parallel operator ids and arguments. */
export interface PdfOperatorList {
  fnArray: number[];
  argsArray: unknown[];
}

/** What one page draws, for the classifier. */
export interface PageDrawing {
  /** Non-blank glyphs drawn visibly (render modes other than 3 and 7). */
  visibleChars: number;
  /** Non-blank glyphs drawn invisibly (mode 3) or as clip only (mode 7). */
  invisibleChars: number;
  /** Largest share of the page any single image covers, 0..1. */
  maxImageCoverage: number;
  /** Visible glyphs drawn after the last page-covering image (on top of it). */
  visibleCharsOverCover: number;
}

export interface PdfPageLayer extends PageDrawing {
  text: string;
}

export type PdfTextLayer =
  /** Every page's text is the document's own: read it, no vision needed. */
  | { kind: 'digital'; text: string; pageCount: number }
  /**
   * Render the pages and read the images: a page is a picture, there is no
   * text, or the text has glyphs the fonts do not map to characters (a single
   * one can sit in the invoice number).
   */
  | {
      kind: 'scanned';
      pageCount: number;
      reason: 'no-text' | 'picture-pages' | 'unmapped-glyphs';
    }
  | { kind: 'unreadable' };

/** An image covering at least this share of the page makes it a picture. */
export const PAGE_COVER_SHARE = 0.85;
/** Below this many non-blank glyphs a document has no usable text. */
export const MIN_TEXT_CHARS = 16;
/** Page separator in the concatenated text of a multi-page PDF. */
export const PAGE_TEXT_SEPARATOR = '\n\n---\n\n';

type Matrix = [number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** m × n in PDF's row-vector convention (apply m, then n). */
function multiply(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[1] * n[2],
    m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2],
    m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4],
    m[4] * n[1] + m[5] * n[3] + n[5],
  ];
}

function asMatrix(value: unknown): Matrix | null {
  if (!Array.isArray(value) || value.length !== 6) return null;
  return value.every((v) => typeof v === 'number') ? (value as Matrix) : null;
}

/** Share of the page box an image (the unit square under `ctm`) covers. */
function coverage(ctm: Matrix, view: number[]): number {
  const xs = [
    ctm[4],
    ctm[0] + ctm[4],
    ctm[2] + ctm[4],
    ctm[0] + ctm[2] + ctm[4],
  ];
  const ys = [
    ctm[5],
    ctm[1] + ctm[5],
    ctm[3] + ctm[5],
    ctm[1] + ctm[3] + ctm[5],
  ];
  const [vx0, vy0, vx1, vy1] = view;
  const w = Math.min(Math.max(...xs), vx1) - Math.max(Math.min(...xs), vx0);
  const h = Math.min(Math.max(...ys), vy1) - Math.max(Math.min(...ys), vy0);
  const pageArea = (vx1 - vx0) * (vy1 - vy0);
  if (w <= 0 || h <= 0 || pageArea <= 0) return 0;
  return (w * h) / pageArea;
}

/** Non-blank glyphs in a pdf.js show-text argument (glyphs and kerning). */
function countGlyphs(glyphs: unknown): number {
  if (!Array.isArray(glyphs)) return 0;
  let n = 0;
  for (const g of glyphs) {
    if (g && typeof g === 'object') {
      const unicode = (g as { unicode?: unknown }).unicode;
      if (typeof unicode === 'string' && unicode.trim() !== '') n++;
    }
  }
  return n;
}

/**
 * Walks a page's operator list, tracking the graphics state that matters: the
 * transform (for where images land) and the text render mode. Pure.
 */
export function analyseOperatorList(
  list: PdfOperatorList,
  view: number[],
  ops: Record<string, number>,
): PageDrawing {
  const imageOps = new Set(
    [
      ops.paintImageXObject,
      ops.paintJpegXObject,
      ops.paintInlineImageXObject,
      ops.paintImageMaskXObject,
    ].filter((op) => op !== undefined),
  );
  const textOps = new Map<number, number>([
    [ops.showText, 0],
    [ops.showSpacedText, 0],
    [ops.nextLineShowText, 0],
    [ops.nextLineSetSpacingShowText, 2],
  ]);

  let state = { ctm: IDENTITY, renderMode: 0 };
  const stack: (typeof state)[] = [];
  const drawing: PageDrawing = {
    visibleChars: 0,
    invisibleChars: 0,
    maxImageCoverage: 0,
    visibleCharsOverCover: 0,
  };

  list.fnArray.forEach((fn, i) => {
    const args = (list.argsArray[i] ?? []) as unknown[];
    if (fn === ops.save) {
      stack.push(state);
    } else if (fn === ops.restore) {
      state = stack.pop() ?? state;
    } else if (fn === ops.transform) {
      const m = asMatrix(args);
      if (m) state = { ...state, ctm: multiply(m, state.ctm) };
    } else if (fn === ops.paintFormXObjectBegin) {
      stack.push(state);
      const m = asMatrix(args[0]);
      if (m) state = { ...state, ctm: multiply(m, state.ctm) };
    } else if (fn === ops.paintFormXObjectEnd) {
      state = stack.pop() ?? state;
    } else if (fn === ops.setTextRenderingMode) {
      if (typeof args[0] === 'number')
        state = { ...state, renderMode: args[0] };
    } else if (imageOps.has(fn)) {
      const share = coverage(state.ctm, view);
      drawing.maxImageCoverage = Math.max(drawing.maxImageCoverage, share);
      // Text drawn before a page-covering image is hidden under it.
      if (share >= PAGE_COVER_SHARE) drawing.visibleCharsOverCover = 0;
    } else if (textOps.has(fn)) {
      const glyphs = countGlyphs(args[textOps.get(fn) as number]);
      if (state.renderMode === 3 || state.renderMode === 7) {
        drawing.invisibleChars += glyphs;
      } else {
        drawing.visibleChars += glyphs;
        drawing.visibleCharsOverCover += glyphs;
      }
    }
  });
  return drawing;
}

/**
 * A page is a picture when most of its text is invisible (the scanner's OCR
 * layer), or when an image covers it and no real text is drawn on top (a scan,
 * with or without hidden text under it). A full-page background with visible
 * text over it, such as a letterhead, stays digital.
 */
export function isScannedPage(page: PageDrawing): boolean {
  const total = page.visibleChars + page.invisibleChars;
  if (total > 0 && page.invisibleChars / total >= 0.5) return true;
  return (
    page.maxImageCoverage >= PAGE_COVER_SHARE &&
    page.visibleCharsOverCover < MIN_TEXT_CHARS
  );
}

/** Lone C0 controls are glyphs the font did not map to text. */
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g;
/** U+FFFD: a glyph with no character, from pdf.js or a control above. */
const UNMAPPED = '\uFFFD';

/** The document is digital only if every page is; one scanned page wins. */
export function classifyTextLayer(
  pages: PdfPageLayer[],
  pageCount: number,
): PdfTextLayer {
  if (pages.some(isScannedPage)) {
    const hasText = pages.some((p) => p.visibleChars + p.invisibleChars > 0);
    return {
      kind: 'scanned',
      pageCount,
      reason: hasText ? 'picture-pages' : 'no-text',
    };
  }
  const text = pages
    .map((p) => p.text.replace(CONTROL_CHARS, UNMAPPED).trim())
    .join(PAGE_TEXT_SEPARATOR)
    .trim();
  if (text.replace(/\s/g, '').length < MIN_TEXT_CHARS) {
    return { kind: 'scanned', pageCount, reason: 'no-text' };
  }
  if (text.includes(UNMAPPED)) {
    return { kind: 'scanned', pageCount, reason: 'unmapped-glyphs' };
  }
  return { kind: 'digital', text, pageCount };
}
