import { apiFetch } from '../auth';

/**
 * Read-only reference clients (rollout packet 07).
 *
 * These mirror the server's exact payloads — the persisted chart from
 * GET /api/accounts(/:code) and the plugin-owned directory from
 * GET /api/vat-codes?on=YYYY-MM-DD. Nothing here computes a balance, a rate
 * or an activity fact: the fields are what the API returns, and a field the
 * API does not return is not invented.
 */

// ── Accounts (kernel migration rows, verbatim) ─────────────────────────────

export type AccountType =
  | 'asset'
  | 'liability'
  | 'equity'
  | 'revenue'
  | 'expense';

export const ACCOUNT_TYPES: readonly AccountType[] = [
  'asset',
  'liability',
  'equity',
  'revenue',
  'expense',
];

export interface Account {
  id: number;
  code: string;
  name: string;
  type: AccountType;
  currency: string | null;
  parent_id: number | null;
  is_system: boolean;
}

export const getAccounts = () =>
  apiFetch<{ accounts: Account[] }>('/api/accounts').then((r) => r.accounts);

/** GET /api/accounts/:code — 404 (HttpError) when no such account exists. */
export const getAccount = (code: string) =>
  apiFetch<Account>(`/api/accounts/${encodeURIComponent(code)}`);

// ── VAT codes (plugin-owned, dated) ────────────────────────────────────────

export type VatCodeDirection = 'output' | 'input' | 'reverse_charge' | 'none';
export type VatCodeLifecycle = 'current' | 'recognized' | 'legacy';
export type VatRateBasis = 'dated' | 'static';
export type VatCodeOwner = 'plugin' | 'kernel';

export const VAT_DIRECTIONS: readonly VatCodeDirection[] = [
  'output',
  'input',
  'reverse_charge',
  'none',
];

export interface VatCodeReturnRows {
  outputBaseRow: number | null;
  outputSubRow: string | null;
  acquisitionRow: number | 'unresolved' | null;
  vdCode: string | null;
  review: string | null;
}

export interface VatCodeEntry {
  code: string;
  label: string;
  direction: VatCodeDirection;
  purpose: string;
  lifecycle: VatCodeLifecycle;
  owner: VatCodeOwner;
  rate: { value: number; basis: VatRateBasis };
  return_rows: VatCodeReturnRows;
}

export interface VatDirectoryPluginInfo {
  id: string;
  jurisdiction: string | null;
  statutory: boolean;
  note: string | null;
  capabilities: { oss: boolean; limitations: string[] };
  rateHistory?: { from: string; through: string };
}

export interface VatCodesResponse {
  plugin: VatDirectoryPluginInfo;
  /** The day the rates answer for — the server's, never a client guess. */
  as_of: string;
  codes: VatCodeEntry[];
}

/** `on` is the calendar day the rates answer for; absent = the server's today. */
export const getVatCodes = (on?: string) =>
  apiFetch<VatCodesResponse>(
    on === undefined
      ? '/api/vat-codes'
      : `/api/vat-codes?on=${encodeURIComponent(on)}`,
  );

// ── Display helpers (formatting only — never a calculation) ────────────────

/** Today as a UTC calendar day, matching the server's default `as_of`. */
export const todayIso = (): string => new Date().toISOString().slice(0, 10);

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** A real calendar day in years 0001–9999 (no Date.UTC year-1900 shifting). */
export function isCalendarDay(value: string): boolean {
  const m = ISO_DATE.exec(value);
  if (m === null) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 1 || mo < 1 || mo > 12 || d < 1) return false;
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  return d <= (mo === 2 && leap ? 29 : DAYS_IN_MONTH[mo - 1]);
}

/** The API's 0–1 rate as a percentage string. Display only: the VALUE is the
 *  API's, never derived from amounts or from a code name. */
export function formatVatRate(value: number): string {
  if (!Number.isFinite(value)) return '—';
  return `${Number((value * 100).toFixed(4))}%`;
}

/** '3 Jul 2026' from a server YYYY-MM-DD (a calendar fact, no timezone). */
const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];
export function formatDay(iso: string): string {
  if (!ISO_DATE.test(iso)) return iso;
  const [, m, d] = iso.split('-');
  return `${Number(d)} ${MONTHS[Number(m) - 1]} ${iso.slice(0, 4)}`;
}
