import { apiFetch } from '../auth';

/**
 * Posted-entry reads (ADR-0045: the accountant may inspect the resulting
 * books). Pure read: GET /api/vouchers/:id returns an IMMUTABLE entry, and
 * nothing here posts, edits or recalculates it.
 */

export interface PostedEntryLine {
  id: number;
  voucher_id: number;
  /** Chart row id; resolve through GET /api/accounts for code and name. */
  account_id: number;
  amount: number;
  currency: string;
  base_amount: number;
  fx_rate: number;
  fx_rate_date: string | null;
  fx_rate_source: string | null;
  vat_code: string | null;
  is_debit: boolean;
}

/** The posted entry a business object names through its read-only voucher_id. */
export interface PostedEntry {
  id: number;
  voucher_number: string;
  tax_point_date: string;
  posted_at: number | null;
  previous_hash: string | null;
  /** A reversal names the entry it reverses — a SEPARATE identity. */
  reverses_id: number | null;
  corrects_object_type: string | null;
  corrects_object_id: number | null;
  reason: string | null;
  vat_decision?: string | null;
  input_vat_entitlement_basis: string | null;
  input_vat_deduction_numerator: number | null;
  input_vat_deduction_denominator: number | null;
  lines: PostedEntryLine[];
}

export const postedEntryKeys = {
  one: (id: number) => ['posted-entry', id] as const,
};

export const getPostedEntry = (id: number) =>
  apiFetch<PostedEntry>(`/api/vouchers/${id}`);
