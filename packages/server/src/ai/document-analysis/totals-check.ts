import { DocumentExtractionOutput, MAX_ISSUES } from './analysis-output';

/**
 * The model reads lines and totals separately and does not notice when they
 * disagree: a receipt printed in two currencies came back with lines in whole
 * lek and a total in euro cents, and no issue. Adding the lines up is cheap and
 * exact, so the application checks it instead of trusting the model to.
 */

export interface TotalsMismatch {
  /** The lines' gross, added up (minor units). */
  linesGross: number;
  /** totals.gross as extracted (minor units). */
  totalGross: number;
}

/**
 * The lines' gross against totals.gross; null when they agree or when the
 * check cannot be made (no lines, no total, a line without an amount).
 * Each line may round by one minor unit.
 */
export function linesTotalMismatch(
  x: DocumentExtractionOutput,
): TotalsMismatch | null {
  const total = x.totals.gross;
  if (total == null || x.lines.length === 0) return null;
  let linesGross = 0;
  for (const line of x.lines) {
    const gross =
      line.gross ??
      (line.net != null && line.vat != null ? line.net + line.vat : null);
    if (gross == null) return null;
    linesGross += gross;
  }
  return Math.abs(linesGross - total) <= x.lines.length
    ? null
    : { linesGross, totalGross: total };
}

/** Has the extraction already reported the totals as contradictory? */
export function reportsTotalsContradiction(
  x: DocumentExtractionOutput,
): boolean {
  return x.issues.some(
    (i) => i.kind === 'contradictory' && i.field.startsWith('totals'),
  );
}

/** The extraction with the mismatch recorded as a contradictory issue. */
export function withTotalsContradiction(
  x: DocumentExtractionOutput,
  m: TotalsMismatch,
): DocumentExtractionOutput {
  if (reportsTotalsContradiction(x)) return x;
  const issue = {
    kind: 'contradictory' as const,
    field: 'totals.gross',
    message: `The lines add up to ${m.linesGross}, totals.gross is ${m.totalGross} (checked by the application)`,
    page: null,
  };
  return { ...x, issues: [issue, ...x.issues].slice(0, MAX_ISSUES) };
}

/** Why the extraction is sent back once: what to re-read. */
export function totalsMismatchReason(m: TotalsMismatch): string {
  return (
    `the lines' gross add up to ${m.linesGross}, but totals.gross is ${m.totalGross}. ` +
    'Re-read the amounts: every amount is in minor units of the one currency in "currency". ' +
    'If a printed charge or discount (shipping, fee, rounding) is missing from lines, add it as a line. ' +
    'If the printed lines really do not add up to the printed total, keep the printed values and add a contradictory issue for totals.gross.'
  );
}
