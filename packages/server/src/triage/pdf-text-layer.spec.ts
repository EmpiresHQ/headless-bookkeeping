import {
  analyseOperatorList,
  classifyTextLayer,
  isScannedPage,
  PageDrawing,
  PdfPageLayer,
} from './pdf-text-layer';

// pdf.js 1.10 operator ids (only the ones the walker reads).
const OPS = {
  save: 10,
  restore: 11,
  transform: 12,
  setTextRenderingMode: 38,
  showText: 44,
  showSpacedText: 45,
  nextLineShowText: 46,
  nextLineSetSpacingShowText: 47,
  paintFormXObjectBegin: 74,
  paintFormXObjectEnd: 75,
  paintJpegXObject: 82,
  paintImageMaskXObject: 83,
  paintImageXObject: 85,
  paintInlineImageXObject: 86,
};
const A4 = [0, 0, 595, 842];
const glyphs = (s: string) => [...s].map((unicode) => ({ unicode }));

const walk = (ops: [number, unknown[]][]) =>
  analyseOperatorList(
    { fnArray: ops.map(([f]) => f), argsArray: ops.map(([, a]) => a) },
    A4,
    OPS,
  );
const fullPageImage: [number, unknown[]][] = [
  [OPS.save, []],
  [OPS.transform, [595, 0, 0, 842, 0, 0]],
  [OPS.paintImageXObject, ['img_p0_1', 8, 8]],
  [OPS.restore, []],
];

describe('analyseOperatorList', () => {
  it('counts visible and invisible glyphs by render mode, ignoring blanks and kerning', () => {
    const drawing = walk([
      [OPS.showText, [[...glyphs('Total 12'), -120]]],
      [OPS.setTextRenderingMode, [3]],
      [OPS.showSpacedText, [glyphs('hidden')]],
      [OPS.setTextRenderingMode, [7]],
      [OPS.nextLineSetSpacingShowText, [0, 0, glyphs('clip')]],
    ]);
    expect(drawing.visibleChars).toBe(7);
    expect(drawing.invisibleChars).toBe(10);
  });

  it('restores the render mode with the graphics state', () => {
    const drawing = walk([
      [OPS.save, []],
      [OPS.setTextRenderingMode, [3]],
      [OPS.restore, []],
      [OPS.showText, [glyphs('seen')]],
    ]);
    expect(drawing).toMatchObject({ visibleChars: 4, invisibleChars: 0 });
  });

  it('measures how much of the page an image covers through the transform', () => {
    expect(walk(fullPageImage).maxImageCoverage).toBeCloseTo(1);
    const logo = walk([
      [OPS.transform, [100, 0, 0, 50, 440, 760]],
      [OPS.paintJpegXObject, ['logo', 8, 8]],
    ]);
    expect(logo.maxImageCoverage).toBeCloseTo((100 * 50) / (595 * 842));
  });

  it('applies a form XObject matrix to the images inside it', () => {
    const drawing = walk([
      [
        OPS.paintFormXObjectBegin,
        [
          [595, 0, 0, 842, 0, 0],
          [0, 0, 1, 1],
        ],
      ],
      [OPS.paintImageMaskXObject, [{}]],
      [OPS.paintFormXObjectEnd, []],
      [OPS.transform, [10, 0, 0, 10, 0, 0]],
      [OPS.paintInlineImageXObject, [{}]],
    ]);
    expect(drawing.maxImageCoverage).toBeCloseTo(1);
  });

  it('clips coverage to the page box', () => {
    const drawing = walk([
      [OPS.transform, [2000, 0, 0, 2000, -500, -500]],
      [OPS.paintImageXObject, ['bleed', 8, 8]],
    ]);
    expect(drawing.maxImageCoverage).toBeCloseTo(1);
  });

  it('counts only the visible text drawn after a page-covering image as on top', () => {
    const under = walk([
      [OPS.showText, [glyphs('under the scan image')]],
      ...fullPageImage,
    ]);
    expect(under.visibleCharsOverCover).toBe(0);
    const over = walk([
      ...fullPageImage,
      [OPS.showText, [glyphs('letterhead text')]],
    ]);
    expect(over.visibleCharsOverCover).toBe(14);
  });
});

const drawing = (p: Partial<PageDrawing>): PageDrawing => ({
  visibleChars: 0,
  invisibleChars: 0,
  maxImageCoverage: 0,
  visibleCharsOverCover: 0,
  ...p,
});

describe('isScannedPage', () => {
  it('is a scan when most text is invisible, whatever the images', () => {
    expect(
      isScannedPage(drawing({ visibleChars: 10, invisibleChars: 400 })),
    ).toBe(true);
  });

  it('is a scan when a page-covering image has no real text over it', () => {
    expect(
      isScannedPage(drawing({ maxImageCoverage: 0.95, visibleChars: 300 })),
    ).toBe(true);
  });

  it('is digital for text over a full-page background', () => {
    expect(
      isScannedPage(
        drawing({
          maxImageCoverage: 1,
          visibleChars: 300,
          visibleCharsOverCover: 300,
        }),
      ),
    ).toBe(false);
  });

  it('is digital for visible text with a small logo', () => {
    expect(
      isScannedPage(drawing({ maxImageCoverage: 0.01, visibleChars: 300 })),
    ).toBe(false);
  });
});

const layer = (text: string, p: Partial<PageDrawing> = {}): PdfPageLayer => ({
  text,
  ...drawing({ visibleChars: text.length, ...p }),
});

describe('classifyTextLayer', () => {
  it('joins digital pages with the page separator', () => {
    expect(
      classifyTextLayer(
        [layer('Invoice 2026-117'), layer('Terms of payment')],
        2,
      ),
    ).toEqual({
      kind: 'digital',
      text: 'Invoice 2026-117\n\n---\n\nTerms of payment',
      pageCount: 2,
    });
  });

  it('reads the images when a font leaves glyphs unmapped', () => {
    // pdf.js passes some unmapped glyphs on as control characters, others as
    // U+FFFD; either can sit in the invoice number.
    for (const text of [
      'QXXLW4HY\u00000005 invoice total',
      'QXXLW4HY\uFFFD0005 invoice total',
    ]) {
      expect(classifyTextLayer([layer(text)], 1)).toEqual({
        kind: 'scanned',
        pageCount: 1,
        reason: 'unmapped-glyphs',
      });
    }
  });

  it('treats a PDF with almost no text as a scan', () => {
    expect(classifyTextLayer([layer('p. 1')], 1)).toEqual({
      kind: 'scanned',
      pageCount: 1,
      reason: 'no-text',
    });
  });

  it('sends the whole PDF to the images when any page is a picture', () => {
    expect(
      classifyTextLayer(
        [
          layer('Invoice 2026-117 total 372.00'),
          layer('', { maxImageCoverage: 1 }),
        ],
        2,
      ),
    ).toEqual({ kind: 'scanned', pageCount: 2, reason: 'picture-pages' });
  });
});
