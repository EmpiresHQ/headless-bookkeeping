import { describe, expect, it } from 'vitest';
import { formatDay, formatVatRate, isCalendarDay, todayIso } from './api';

/** The reference display helpers: calendar parsing, formatting only — no rate
 *  or tax arithmetic exists here to test. */
describe('reference display helpers', () => {
  it('accepts real calendar days, including leap days and years 1–99', () => {
    expect(isCalendarDay('2024-02-29')).toBe(true);
    expect(isCalendarDay('2000-02-29')).toBe(true);
    expect(isCalendarDay('2026-12-01')).toBe(true);
    // The supported bound is year 1 and up — not shifted into the 1900s.
    expect(isCalendarDay('0001-01-01')).toBe(true);
    expect(isCalendarDay('0099-12-31')).toBe(true);
  });

  it('refuses impossible days, wrong shapes and out-of-range years', () => {
    expect(isCalendarDay('2024-02-30')).toBe(false);
    expect(isCalendarDay('1900-02-29')).toBe(false);
    expect(isCalendarDay('2024-13-01')).toBe(false);
    expect(isCalendarDay('2024-00-10')).toBe(false);
    expect(isCalendarDay('2024-6-1')).toBe(false);
    expect(isCalendarDay('0000-01-01')).toBe(false);
    expect(isCalendarDay('')).toBe(false);
    expect(isCalendarDay('2024-06-01T00:00:00Z')).toBe(false);
  });

  it('formats the API rate as a percentage without deriving one', () => {
    expect(formatVatRate(0.24)).toBe('24%');
    expect(formatVatRate(0.22)).toBe('22%');
    expect(formatVatRate(0.09)).toBe('9%');
    expect(formatVatRate(0)).toBe('0%');
    expect(formatVatRate(Number.NaN)).toBe('—');
  });

  it('formats a calendar day and gives today as a UTC day', () => {
    expect(formatDay('2026-12-01')).toBe('1 Dec 2026');
    expect(formatDay('2026-07-04')).toBe('4 Jul 2026');
    expect(todayIso()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(isCalendarDay(todayIso())).toBe(true);
  });
});
