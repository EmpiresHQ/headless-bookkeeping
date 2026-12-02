import { apiFetch } from '../auth';
import type { AccountType } from '../reference/api';

/**
 * The saved-facts tax projection contract (packet 09a/09b).
 *
 * The response is a PROJECTION of the stored facts, computed by the server
 * with the same builder posting uses. It is not a Voucher, not a reservation
 * and not an approval; the client only displays it. No amount, rate or line is
 * ever computed here.
 */

export type TaxPreviewDirection =
  | 'output'
  | 'input'
  | 'reverse_charge'
  | 'none';
export type TaxPreviewLifecycle = 'current' | 'legacy';
export type TaxRateBasis = 'dated' | 'static';
export type TaxCodeOwner = 'plugin' | 'kernel';

export interface TaxPreviewLine {
  account_code: string;
  amount: number;
  currency: string;
  base_amount: number;
  fx_rate: number;
  fx_rate_date?: string | null;
  fx_rate_source?: string | null;
  vat_code?: string | null;
  is_debit: boolean;
  metadata?: Record<string, unknown>;
}

export interface TaxPreviewDecision {
  ruleId?: string;
  jurisdiction?: string;
  nationalRate?: number;
  liability?: string;
  [key: string]: unknown;
}

export interface TaxPreviewProjection {
  status: 'projected';
  object: { type: 'expense' | 'sales_invoice'; id: number; status: string };
  provisional: true;
  notice: string;
  facts_fingerprint: string;
  assumptions: string[];
  tax_point_date: string;
  /**
   * The base currency the projection's `base_amount`s were measured in,
   * captured by the server at projection time (optional for compatibility;
   * null = it could not be stated).
   */
  base_currency?: string | null;
  lines: TaxPreviewLine[];
  vat_decision?: TaxPreviewDecision;
  input_vat_entitlement?: {
    numerator: number;
    denominator: number;
    basis: string;
  } | null;
  measured_basis?: {
    country: string;
    /** The organisation's base currency, or null when it inherits the plugin's. */
    base_currency: string | null;
  };
  bank_settlement: {
    bank_transaction_id: number;
    statement_id: number | null;
    claimed: false;
  } | null;
  /** The rate facts the BUILDER used — no provisional flag is invented. */
  fx: {
    rate: number;
    rate_date: string | null;
    source: string | null;
  } | null;
}

export type TaxPreviewObjectType = 'expense' | 'sales_invoice';

const previewPath = (type: TaxPreviewObjectType) =>
  type === 'expense'
    ? `/api/expenses/{id}/tax-preview`
    : `/api/sales-invoices/{id}/tax-preview`;

/**
 * POST the explicit preview action. It sends NO body (the server refuses
 * fields: this projects the SAVED facts, it is not a what-if editor).
 */
export const previewTaxEntries = (
  type: TaxPreviewObjectType,
  id: number,
): Promise<TaxPreviewProjection> =>
  apiFetch<TaxPreviewProjection>(
    previewPath(type).replace('{id}', String(id)),
    { method: 'POST' },
  );

/** The returned `object.type` a projection is for. */
export const previewTypeOf = (type: TaxPreviewObjectType) =>
  type === 'expense' ? 'expense' : 'sales_invoice';

/**
 * The identifier a projection belongs to: business object identity + the
 * SAVED-facts version. Any change to either one invalidates a shown result
 * (same id included); a different session invalidates it too.
 */
export interface PreviewFence {
  identity: string;
  version: string;
}

export const fenceOf = (
  type: TaxPreviewObjectType,
  id: number,
  version: unknown,
): PreviewFence => ({
  identity: `${type}:${id}`,
  version: JSON.stringify(version),
});

/** The chart row type as the accounts directory reports it. */
export type AccountKind = AccountType;
