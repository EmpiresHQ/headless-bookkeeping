/** Recorded expense facts accepted by the backend euVatFactsSchema.
 * These are observations, never a browser tax decision or deduction default. */
export interface EuVatFacts {
  specialCase?: 'margin_scheme' | 'use_and_enjoyment' | 'transitional_rate';
  supplyType?: 'goods' | 'services';
  recipientStatus?: 'taxable_business' | 'non_taxable' | 'unknown';
  receivingEstablishmentCountry?: string;
  supplierEstablishmentCountry?: string;
  supplierNonEstablishedInPlace?: boolean;
  route?: { from: string; to: string; distanceKm?: number }[];
  transportDistanceByCountry?: { country: string; distanceKm: number }[];
  hireDays?: number;
  vehicleKind?: 'vessel' | 'other';
  attendance?: 'physical' | 'virtual';
  onboard?: boolean;
  onboardIntraCommunity?: boolean;
  departureCountry?: string;
  transportMode?: 'ship' | 'aircraft' | 'train';
  internationalJourney?: boolean;
  goodsMovement?: 'domestic' | 'intra_community' | 'import';
  goodsDestinationCountry?: string;
  importVatEvidence?: boolean;
  documentTaxTreatment?:
    | 'foreign_vat'
    | 'zero_rated'
    | 'exempt'
    | 'outside_scope';
  businessPurpose?: boolean;
  buyerEvidence?: boolean;
  evidence?: {
    fact: string;
    reference: string;
    source: 'document' | 'human' | 'registry';
    confirmedBy?: string;
    confirmedAt?: string;
  }[];
}
