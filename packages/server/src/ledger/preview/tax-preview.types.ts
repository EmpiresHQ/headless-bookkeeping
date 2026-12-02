import type { EuVatDecision } from '../../plugins/eu-vat';
import type { DraftVoucher, DraftVoucherLine } from '../voucher/types';
import type { OrganizationBasisRow } from '../../organization/ledger-basis';

/** The business objects a tax projection exists for (ADR-0044/0045). */
export type TaxPreviewObjectType = 'expense' | 'sales_invoice';

/**
 * A projection of the CURRENT saved facts onto a draft voucher — never a
 * posting, a reservation or an approval (ADR-0045). The object's own identity
 * facts are named so a caller can drop the answer if the object moved on.
 */
export interface TaxPreviewProjection {
  status: 'projected';
  object: { type: TaxPreviewObjectType; id: number; status: string };
  /** Always true: this is a projection. Posting revalidates everything. */
  provisional: true;
  /** Plain statement of what the projection is NOT. */
  notice: string;
  /** Opaque hash of the facts compared around the projection. Identifies the
   *  answer only — posting never accepts it as authorization. */
  facts_fingerprint: string;
  /** Factual assumptions the existing projection made (never new tax rules). */
  assumptions: string[];
  tax_point_date: string;
  /** Actual currency of base_amount, resolved by the captured projection. */
  base_currency: string | null;
  lines: DraftVoucherLine[];
  vat_decision?: EuVatDecision;
  input_vat_entitlement?: DraftVoucher['input_vat_entitlement'];
  measured_basis?: OrganizationBasisRow;
  /** The settlement line the projection would value against — claimed: false,
   *  because a projection reserves nothing. */
  bank_settlement: {
    bank_transaction_id: number;
    statement_id: number | null;
    claimed: false;
  } | null;
  /**
   * The exchange-rate facts the builder actually used, as its lines carry
   * them: rate, publication date and source. Nothing is added here — the
   * projection's provisionality is stated once, at the top level.
   */
  fx: {
    rate: number;
    rate_date: string | null;
    source: string | null;
  } | null;
}

/**
 * The facts compared immediately before and after a projection. The object's
 * own draft fingerprint covers its facts + counterparty + organisation VAT
 * settings; `status` is separate because the fingerprint does not include it,
 * and `orgCountry`/`orgBaseCurrency` are added because a projection's plugin
 * choice and base-currency measurement read them even where the existing
 * fingerprint does not.
 */
export interface TaxPreviewSnapshot {
  status: string;
  voucherId: number | null;
  factsFingerprint: string;
  orgCountry: string | null;
  orgBaseCurrency: string | null;
  /** The recorded counterparty id (supplier/customer), for the fallback note. */
  counterpartyId: number | null;
}
