import { reconcileClassification } from './classification-reconciliation';
import {
  TriageResult,
  triageResultSchema,
  SupplierProposal,
} from '../triage/types';
import { TriageContext, TriageEvidence } from './triage-context';

const classification = (p: Partial<TriageResult> = {}): TriageResult =>
  triageResultSchema.parse({
    kind: 'new_expense',
    gross_amount: 18468,
    vat_amount: 0,
    tax_point_date: '2026-11-03',
    category: 'software',
    document_type: 'invoice',
    ...p,
  });

const evidence = (
  p: Partial<TriageEvidence['evidence']> = {},
  kind: TriageEvidence['kind'] = 'new_expense',
): TriageEvidence => ({
  kind,
  category: null,
  evidence: {
    registrationKey: 'IE4143435AH',
    name: 'OpenAI',
    country: 'IE',
    goodsVsServices: 'unknown',
    ...p,
  },
});

const context = (supplier: TriageContext['supplier']): TriageContext => ({
  supplier,
  classificationMemory: [],
});

const matched = context({
  resolution: 'matched',
  matchEntityId: 7,
  name: 'X',
  country: 'IE',
});
const unmatched = context({ resolution: 'unmatched' });

const createProposal = (
  registrationKey: string,
  country = 'IE',
): SupplierProposal => ({
  mode: 'create',
  create_name: 'X',
  create_country: country,
  create_registration_key: registrationKey,
  create_email: null,
  create_phone: null,
  create_address: null,
});

describe('reconcileClassification', () => {
  it('clears every accounting proposal of a not_a_document answer', () => {
    const result = classification({
      kind: 'not_a_document',
      gross_amount: 1000,
      vat_amount: 100,
      supplier_proposal: createProposal('IE4143435AH'),
      customer_proposal: createProposal('EE102983355', 'EE'),
    });

    expect(reconcileClassification(result, evidence(), unmatched)).toBeNull();
    expect(result.gross_amount).toBe(0);
    expect(result.vat_amount).toBe(0);
    expect(result.category).toBe('');
    expect(result.supplier_proposal).toBeUndefined();
    expect(result.customer_proposal).toBeUndefined();
  });

  it('rejects a purchase classification without purchase evidence', () => {
    expect(
      reconcileClassification(
        classification(),
        evidence({}, 'correction'),
        unmatched,
      ),
    ).toBe('Expense classification has no purchase evidence context');
  });

  it('replaces the model proposal with the deterministic match', () => {
    const result = classification({
      supplier_proposal: createProposal('IE4143435AH'),
    });

    expect(reconcileClassification(result, evidence(), matched)).toBeNull();
    expect(result.supplier_proposal).toEqual({
      mode: 'match',
      match_entity_id: 7,
      observed_country: 'IE',
      observed_registration_key: 'IE4143435AH',
    });
  });

  it('rejects a proposal whose key contradicts the matched lookup', () => {
    expect(
      reconcileClassification(
        classification({
          supplier_proposal: createProposal('IE9999999'),
        }),
        evidence(),
        matched,
      ),
    ).toBe('Final supplier evidence contradicts deterministic lookup');
  });

  it('rejects an existing-supplier proposal without a deterministic match', () => {
    expect(
      reconcileClassification(
        classification({
          supplier_proposal: {
            mode: 'match',
            match_entity_id: 5,
            observed_country: 'IE',
            observed_registration_key: 'IE4143435AH',
          },
        }),
        evidence(),
        unmatched,
      ),
    ).toBe('Model proposed an existing supplier without a deterministic match');
  });

  it('rejects a new supplier whose key contradicts the extracted evidence', () => {
    expect(
      reconcileClassification(
        classification({
          supplier_proposal: createProposal('IE9999999'),
        }),
        evidence(),
        unmatched,
      ),
    ).toBe('New supplier identifiers contradict extracted evidence');
  });

  it('accepts a new supplier that agrees with the extracted evidence', () => {
    const result = classification({
      supplier_proposal: createProposal('IE4143435AH'),
    });

    expect(reconcileClassification(result, evidence(), unmatched)).toBeNull();
    expect(result.supplier_proposal).toEqual(createProposal('IE4143435AH'));
  });

  it('rejects a customer id, which only the model can have invented', () => {
    expect(
      reconcileClassification(
        classification({
          kind: 'new_sales_invoice',
          customer_proposal: { mode: 'match', match_entity_id: 12 },
        }),
        evidence({}, 'new_sales_invoice'),
        unmatched,
      ),
    ).toBe(
      'Model proposed an existing customer, but no customer lookup exists',
    );
  });
});
