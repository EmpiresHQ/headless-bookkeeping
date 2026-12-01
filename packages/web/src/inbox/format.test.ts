import { describe, expect, it } from 'vitest';
import { absoluteDate, absoluteDateFromIso } from './format';

describe('absolute dates', () => {
  it('formats unix seconds as dd.mm.yyyy', () => {
    // 2026-07-03T10:00:00Z
    expect(absoluteDate(Date.UTC(2026, 6, 3, 12) / 1000)).toMatch(
      /^0?3\.07\.2026$/,
    );
  });
  it('formats ISO dates as dd.mm.yyyy', () => {
    expect(absoluteDateFromIso('2026-07-03')).toBe('03.07.2026');
  });
});
