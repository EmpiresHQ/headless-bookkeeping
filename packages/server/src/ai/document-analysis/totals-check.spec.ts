import { DocumentExtractionOutput } from './analysis-output';
import {
  linesTotalMismatch,
  reportsTotalsContradiction,
  withTotalsContradiction,
} from './totals-check';

type Line = Partial<DocumentExtractionOutput['lines'][number]>;

const extraction = (
  lines: Line[],
  gross: number | null,
  issues: DocumentExtractionOutput['issues'] = [],
) =>
  ({
    lines: lines.map((l) => ({ net: null, vat: null, gross: null, ...l })),
    totals: { gross },
    issues,
  }) as unknown as DocumentExtractionOutput;

describe('linesTotalMismatch', () => {
  it('is null when the lines add up to the total', () => {
    expect(
      linesTotalMismatch(extraction([{ gross: 1000 }, { gross: 2000 }], 3000)),
    ).toBeNull();
  });

  it('allows one minor unit of rounding per line', () => {
    expect(
      linesTotalMismatch(extraction([{ gross: 1000 }, { gross: 2001 }], 2999)),
    ).toBeNull();
    expect(
      linesTotalMismatch(extraction([{ gross: 1000 }, { gross: 2002 }], 2999)),
    ).toEqual({ linesGross: 3002, totalGross: 2999 });
  });

  it('reports lines in another scale than the total', () => {
    // A receipt: lines in whole lek, the total in euro cents.
    const lines = Array.from({ length: 9 }, () => ({ gross: 800 }));
    expect(linesTotalMismatch(extraction(lines, 8000))).toEqual({
      linesGross: 7200,
      totalGross: 8000,
    });
  });

  it('uses net plus VAT for a line that prints no gross', () => {
    expect(
      linesTotalMismatch(extraction([{ net: 1000, vat: 220 }], 1220)),
    ).toBeNull();
  });

  it('cannot check without a total, without lines or with a line amount missing', () => {
    expect(linesTotalMismatch(extraction([{ gross: 1 }], null))).toBeNull();
    expect(linesTotalMismatch(extraction([], 1000))).toBeNull();
    expect(
      linesTotalMismatch(extraction([{ gross: 1000 }, { net: 5 }], 9999)),
    ).toBeNull();
  });
});

describe('withTotalsContradiction', () => {
  it('records the mismatch as a contradictory issue on totals.gross', () => {
    const x = withTotalsContradiction(extraction([{ gross: 1 }], 5), {
      linesGross: 1,
      totalGross: 5,
    });
    expect(x.issues).toEqual([
      expect.objectContaining({ kind: 'contradictory', field: 'totals.gross' }),
    ]);
    expect(reportsTotalsContradiction(x)).toBe(true);
  });

  it('keeps the model’s own report instead of adding a second one', () => {
    const own = {
      kind: 'contradictory' as const,
      field: 'totals.gross',
      message: 'two totals',
      page: 1,
    };
    const x = extraction([{ gross: 1 }], 5, [own]);
    expect(
      withTotalsContradiction(x, { linesGross: 1, totalGross: 5 }).issues,
    ).toEqual([own]);
  });
});
