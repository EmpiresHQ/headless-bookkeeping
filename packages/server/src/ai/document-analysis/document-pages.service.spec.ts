import sharp from 'sharp';
import {
  DocumentPagesService,
  MAX_ANALYSIS_PAGES,
  PagesOutcome,
  VISION_RENDER_DPI,
} from './document-pages.service';
import { AnalysisPage } from './session-messages';

const images = () => {
  const documents = { getFile: jest.fn() };
  const rasterizer = { toPngPages: jest.fn() };
  const heic = { toPng: jest.fn() };
  const scaler = {
    downscale: jest.fn(async (buffer: Buffer, mimeType: string) => ({
      buffer,
      mimeType,
    })),
  };
  const service = new DocumentPagesService(
    documents as never,
    rasterizer as never,
    heic as never,
    scaler as never,
  );
  return { service, documents, rasterizer, heic, scaler };
};

const pagesOf = (outcome: PagesOutcome): AnalysisPage[] => {
  if (!outcome.ok) throw new Error(`expected pages, got ${outcome.reason}`);
  return outcome.pages;
};

const reasonOf = (outcome: PagesOutcome): string => {
  if (outcome.ok) throw new Error('expected a failure outcome');
  return outcome.reason;
};

const page = (tag: string) => Buffer.from(`page-${tag}`);

describe('DocumentPagesService.pagesOf — PDF', () => {
  it('renders every page at the vision DPI, asking for one page past the limit', async () => {
    const { service, rasterizer } = images();
    rasterizer.toPngPages.mockResolvedValue([page('1'), page('2')]);

    const pages = pagesOf(
      await service.pagesOf(Buffer.from('pdf'), 'application/pdf'),
    );

    expect(pages).toEqual([
      { buffer: page('1'), mimeType: 'image/png' },
      { buffer: page('2'), mimeType: 'image/png' },
    ]);
    expect(rasterizer.toPngPages).toHaveBeenCalledWith(Buffer.from('pdf'), {
      dpi: VISION_RENDER_DPI,
      maxPages: MAX_ANALYSIS_PAGES + 1,
    });
  });

  it('refuses a PDF with more pages than the session may send', async () => {
    const { service, rasterizer } = images();
    rasterizer.toPngPages.mockResolvedValue(
      Array.from({ length: MAX_ANALYSIS_PAGES + 1 }, (_v, i) =>
        page(String(i)),
      ),
    );

    expect(
      reasonOf(await service.pagesOf(Buffer.from('pdf'), 'application/pdf')),
    ).toBe('too-many-pages');
  });

  it('reports a PDF that renders to no page', async () => {
    const { service, rasterizer } = images();
    rasterizer.toPngPages.mockResolvedValue([]);

    expect(
      reasonOf(await service.pagesOf(Buffer.from('pdf'), 'application/pdf')),
    ).toBe('unreadable');
  });
});

describe('DocumentPagesService.pagesOf — images', () => {
  it('downscales a photo and keeps its type when it is already PNG or JPEG', async () => {
    const { service, scaler } = images();

    const pages = pagesOf(
      await service.pagesOf(Buffer.from('jpeg'), 'image/jpeg'),
    );

    expect(pages).toEqual([
      { buffer: Buffer.from('jpeg'), mimeType: 'image/jpeg' },
    ]);
    expect(scaler.downscale).toHaveBeenCalledWith(
      Buffer.from('jpeg'),
      'image/jpeg',
    );
  });

  it('reports a HEIC image it cannot decode', async () => {
    const { service, heic } = images();
    heic.toPng.mockResolvedValue(null);

    expect(
      reasonOf(await service.pagesOf(Buffer.from('heic'), 'image/heic')),
    ).toBe('unreadable');
  });

  it('transcodes a HEIC image to PNG', async () => {
    const { service, heic } = images();
    heic.toPng.mockResolvedValue(page('heic'));

    const pages = pagesOf(
      await service.pagesOf(Buffer.from('heic'), 'image/heic'),
    );

    expect(pages).toEqual([{ buffer: page('heic'), mimeType: 'image/png' }]);
  });

  it('converts any other image format to PNG', async () => {
    const webp = await sharp({
      create: { width: 2, height: 2, channels: 3, background: '#fff' },
    })
      .webp()
      .toBuffer();
    const { service, scaler } = images();
    scaler.downscale.mockResolvedValueOnce({
      buffer: webp,
      mimeType: 'image/webp',
    });

    const pages = pagesOf(await service.pagesOf(webp, 'image/webp'));

    expect(pages).toHaveLength(1);
    expect(pages[0].mimeType).toBe('image/png');
    expect(pages[0].buffer.subarray(1, 4).toString()).toBe('PNG');
  });

  it('refuses a type that is not a document image', async () => {
    const { service } = images();

    expect(
      reasonOf(await service.pagesOf(Buffer.from('text'), 'text/plain')),
    ).toBe('unsupported-type');
  });
});

describe('DocumentPagesService.pagesFor', () => {
  it('reads the stored file and prepares its pages', async () => {
    const { service, documents } = images();
    documents.getFile.mockResolvedValue({
      buffer: Buffer.from('jpeg'),
      mimeType: 'image/jpeg',
    });

    const pages = pagesOf(await service.pagesFor(42));

    expect(documents.getFile).toHaveBeenCalledWith(42);
    expect(pages).toEqual([
      { buffer: Buffer.from('jpeg'), mimeType: 'image/jpeg' },
    ]);
  });
});
