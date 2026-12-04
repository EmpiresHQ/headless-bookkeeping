import { apiFetch } from '../auth';
import type { ExpenseDetail } from '../api';
import type { EuVatFacts } from './taxFacts';
export type SuggestedTaxField =
  | 'recipientStatus'
  | 'receivingEstablishmentCountry'
  | 'supplyType';
export type TaxFactSuggestion = {
  [K in SuggestedTaxField]: {
    field: K;
    value: Exclude<EuVatFacts[K], undefined | 'unknown'>;
    reason: string;
    evidence: { source: 'document' | 'organization'; reference: string }[];
  };
}[SuggestedTaxField];
export interface TaxSuggestions {
  suggestions: TaxFactSuggestion[];
  expenseContext?: Pick<
    ExpenseDetail,
    | 'id'
    | 'document_id'
    | 'supplier_id'
    | 'category'
    | 'gross_amount'
    | 'vat_amount'
    | 'currency'
    | 'tax_point_date'
    | 'status'
    | 'service_place_rule'
    | 'place_of_supply_country'
    | 'eu_vat_facts'
  >;
  unavailableReason?: string;
  organizationEvidence?: Record<string, string | boolean>;
}
export const suggestExpenseTaxFacts = (id: number): Promise<TaxSuggestions> =>
  apiFetch(`/api/expenses/${id}/tax-suggestions`, { method: 'POST' });
