import { z } from 'zod';
import { normalizeIdentifier } from '../../entities/identifier-normalization';
import { Organization } from '../../organization/types';
import { euVatFactsSchema } from '../../plugins/eu-vat';
import { triageResultSchema } from '../../triage/types';
import { COUNTRY_CODES, TriageContext } from '../triage-context';
import {
  DocumentClass,
  DocumentExtractionOutput,
  MAX_LINES,
  Party,
} from './analysis-output';

/**
 * The classification step of the session asks the model only for what needs
 * judgement: the expense category of the document and of each line, and the
 * EU place-of-supply facts. Everything else in the Pass 2 result shape (kind,
 * amounts, dates, number, counterparty proposal, signals) is assembled here
 * from the triage and extraction answers, the application's direction and its
 * supplier lookup (ADR-0046). The assembled result then passes the same
 * parseClassificationOutput and reconcileClassification as Pass 2's.
 */

const serviceRuleSchema = triageResultSchema.shape.service_place_rule
  .unwrap()
  .unwrap();

export const lineCategorySchema = (categoryKeys: string[]) =>
  z
    .object({
      line_index: z.number().int().min(0),
      category: categoryEnum(categoryKeys),
      confidence: z.number().min(0).max(1),
      explanation: z.string().max(300),
    })
    .strict();

function categoryEnum(categoryKeys: string[]) {
  return categoryKeys.length
    ? z.enum(categoryKeys as [string, ...string[]])
    : z.string().min(1);
}

export const classificationJudgementSchema = (categoryKeys: string[]) =>
  z
    .object({
      category: categoryEnum(categoryKeys).nullable(),
      confidence: z.number().min(0).max(1),
      service_place_rule: serviceRuleSchema.nullable(),
      place_of_supply_country: z.enum(COUNTRY_CODES).nullable(),
      eu_vat_facts: euVatFactsSchema.nullable(),
      line_categories: z.array(lineCategorySchema(categoryKeys)).max(MAX_LINES),
    })
    .strict();
export type ClassificationJudgement = z.infer<
  ReturnType<typeof classificationJudgementSchema>
>;
export type LineCategory = ClassificationJudgement['line_categories'][number];

export type DocumentKind =
  | 'new_expense'
  | 'new_sales_invoice'
  | 'correction'
  | 'not_a_document';

/**
 * What the document is for the books, from the triage class and the
 * application's direction. Preliminary documents (proforma, order, quote,
 * delivery note) carry no payment obligation yet: not booked.
 */
export function documentKind(
  documentClass: DocumentClass,
  direction: 'incoming' | 'outgoing',
): DocumentKind {
  switch (documentClass) {
    case 'invoice':
    case 'receipt':
      return direction === 'outgoing' ? 'new_sales_invoice' : 'new_expense';
    case 'credit_note':
      return 'correction';
    default:
      return 'not_a_document';
  }
}

const DOCUMENT_TYPE: Partial<Record<DocumentClass, string>> = {
  invoice: 'invoice',
  receipt: 'receipt',
  credit_note: 'credit_note',
  proforma: 'proforma',
  order: 'order_confirmation',
};

export interface AssemblyInput {
  documentClass: DocumentClass;
  kind: DocumentKind;
  direction: 'incoming' | 'outgoing';
  extraction: DocumentExtractionOutput;
  context: TriageContext;
  judgement: ClassificationJudgement;
  org: Pick<
    Organization,
    'name' | 'vat_registration_number' | 'registry_code' | 'iban'
  >;
}

export type AssemblyOutcome =
  | { ok: true; candidate: Record<string, unknown> }
  /** The document lacks a fact the books need: no model retry fixes it. */
  | { ok: false; missing: 'total' | 'date' }
  /** The model's judgement is incomplete: worth a retry with the reason. */
  | { ok: false; reason: string };

/**
 * Builds the Pass 2 result candidate. Never invents a value: a missing total
 * or date on a bookable document is reported, not defaulted.
 */
export function assembleClassification(input: AssemblyInput): AssemblyOutcome {
  const { extraction: x, kind, judgement: j } = input;
  const booked = kind !== 'not_a_document';

  // Lines may be read incompletely: their sum never stands in for the total.
  const gross = x.totals.gross;
  const vat =
    x.totals.vat ??
    sum(x.totals.vat_breakdown.map((b) => b.vat)) ??
    sum(x.lines.map((l) => l.vat)) ??
    0;
  const date = x.tax_point_date ?? x.issue_date;
  if (booked && gross == null) return { ok: false, missing: 'total' };
  if (booked && !date) return { ok: false, missing: 'date' };
  if (kind === 'new_expense' && !j.category) {
    return {
      ok: false,
      reason:
        'category is null, but this is a purchase by our organization: choose the closest category',
    };
  }

  const seller = x.seller;
  const buyer = x.buyer;
  const candidate: Record<string, unknown> = {
    kind,
    document_type: DOCUMENT_TYPE[input.documentClass] ?? 'other',
    gross_amount: booked ? gross : 0,
    vat_amount: booked ? vat : 0,
    currency: validCurrency(x.currency) ?? 'EUR',
    tax_point_date: booked ? date : '',
    category: kind === 'new_expense' ? j.category : '',
    document_vat_marking: x.vat_marking,
    supplier_invoice_number: x.document_number,
    confidence: j.confidence,
    outgoing_signals: {
      org_name_is_issuer: input.direction === 'outgoing',
      org_vat_is_issuer:
        input.direction === 'outgoing' &&
        sameKey(seller.vat_number, input.org.vat_registration_number),
      has_buyer_block: buyer.name != null,
      self_identifies_as_invoice: input.documentClass === 'invoice',
    },
  };
  if (kind === 'new_expense' || kind === 'correction') {
    const proposal = supplierProposal(seller, input.context);
    if (proposal) candidate.supplier_proposal = proposal;
    candidate.company_addressed_receipt = addressedToUs(buyer, input.org);
    candidate.service_place_rule = j.service_place_rule;
    candidate.place_of_supply_country = j.place_of_supply_country;
    candidate.eu_vat_facts = j.eu_vat_facts;
  }
  if (kind === 'new_sales_invoice') {
    const proposal = newParty(buyer);
    if (proposal) candidate.customer_proposal = proposal;
  }
  return { ok: true, candidate };
}

function supplierProposal(seller: Party, context: TriageContext) {
  if (context.supplier.resolution === 'matched') {
    return {
      mode: 'match' as const,
      match_entity_id: context.supplier.matchEntityId,
      observed_country: seller.country,
      observed_registration_key: registrationKey(seller),
    };
  }
  return newParty(seller);
}

/** A party to create; none when its name or country is not printed. */
function newParty(party: Party) {
  if (!party.name || !party.country) return null;
  return {
    mode: 'create' as const,
    create_name: party.name,
    create_country: party.country,
    create_registration_key: registrationKey(party),
    create_email: party.email,
    create_phone: party.phone,
    create_address: party.address,
  };
}

/** The VAT number when printed, else the registry number (Pass 2's rule). */
export function registrationKey(party: Party): string | null {
  return nonBlank(party.vat_number) ?? nonBlank(party.registration_number);
}

/**
 * Is the buyer block our organization? true when an identifier or the name
 * matches, false when it names someone else, null when no buyer is printed (a
 * till receipt): Pass 2's company_addressed_receipt.
 */
function addressedToUs(
  buyer: Party,
  org: AssemblyInput['org'],
): boolean | null {
  if (!buyer.name && !buyer.vat_number && !buyer.registration_number) {
    return null;
  }
  return (
    sameKey(buyer.vat_number, org.vat_registration_number) ||
    sameKey(buyer.registration_number, org.registry_code) ||
    (!!buyer.name &&
      !!org.name &&
      plainName(buyer.name) === plainName(org.name))
  );
}

function sameKey(a: string | null, b: string | null): boolean {
  const na = a ? normalizeIdentifier('registration_key', a) : null;
  const nb = b ? normalizeIdentifier('registration_key', b) : null;
  return na != null && na === nb;
}

function plainName(name: string): string {
  return name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

function sum(values: (number | null)[]): number | null {
  const present = values.filter((v): v is number => v != null);
  return present.length ? present.reduce((a, b) => a + b, 0) : null;
}

function validCurrency(code: string | null): string | null {
  const c = code?.trim().toUpperCase();
  return c && /^[A-Z]{3}$/.test(c) ? c : null;
}

function nonBlank(value: string | null): string | null {
  return value != null && value.trim() !== '' ? value : null;
}
