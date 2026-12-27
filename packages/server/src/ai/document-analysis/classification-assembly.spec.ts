import {
  assembleClassification,
  AssemblyInput,
  classificationJudgementSchema,
  documentKind,
} from './classification-assembly';
import { DocumentExtractionOutput, Party } from './analysis-output';

const party = (p: Partial<Party> = {}): Party => ({
  name: null,
  registration_number: null,
  vat_number: null,
  country: null,
  address: null,
  iban: null,
  email: null,
  phone: null,
  ...p,
});

const extraction = (
  p: Partial<DocumentExtractionOutput> = {},
): DocumentExtractionOutput => ({
  document_type: 'invoice',
  document_number: 'A-7',
  issue_date: '2026-11-03',
  tax_point_date: null,
  due_date: null,
  currency: 'EUR',
  order_reference: null,
  original_invoice_number: null,
  vat_marking: null,
  seller: party({ name: 'Seller AS', vat_number: 'EE100', country: 'EE' }),
  buyer: party({
    name: 'Override OÜ',
    vat_number: 'EE102983355',
    country: 'EE',
  }),
  lines: [],
  totals: {
    net: 1000,
    vat: 240,
    gross: 1240,
    prepaid: null,
    amount_due: 1240,
    vat_breakdown: [],
  },
  payment: { iban: null, reference: null, status: 'unknown' },
  issues: [],
  ...p,
});

const input = (p: Partial<AssemblyInput> = {}): AssemblyInput => ({
  documentClass: 'invoice',
  kind: 'new_expense',
  direction: 'incoming',
  extraction: extraction(),
  context: { supplier: { resolution: 'unmatched' }, classificationMemory: [] },
  judgement: {
    category: 'software',
    confidence: 0.8,
    service_place_rule: null,
    place_of_supply_country: null,
    eu_vat_facts: null,
    line_categories: [],
  },
  org: {
    name: 'Override OÜ',
    vat_registration_number: 'EE102983355',
    registry_code: '16000000',
    iban: null,
  },
  ...p,
});

const candidate = (p: Partial<AssemblyInput> = {}) => {
  const out = assembleClassification(input(p));
  if (!out.ok) throw new Error(`not assembled: ${JSON.stringify(out)}`);
  return out.candidate;
};

describe('documentKind', () => {
  it.each([
    ['invoice', 'incoming', 'new_expense'],
    ['receipt', 'incoming', 'new_expense'],
    ['invoice', 'outgoing', 'new_sales_invoice'],
    ['credit_note', 'incoming', 'correction'],
    ['credit_note', 'outgoing', 'correction'],
    ['proforma', 'incoming', 'not_a_document'],
    ['order', 'incoming', 'not_a_document'],
    ['quote', 'outgoing', 'not_a_document'],
    ['delivery_note', 'incoming', 'not_a_document'],
  ] as const)('%s %s → %s', (cls, direction, kind) => {
    expect(documentKind(cls, direction)).toBe(kind);
  });
});

describe('assembleClassification', () => {
  it('copies amounts, date, number, currency and the VAT note from the extraction', () => {
    expect(
      candidate({
        extraction: extraction({
          vat_marking: 'Pöördmaksustamine',
          tax_point_date: '2026-11-01',
        }),
      }),
    ).toMatchObject({
      kind: 'new_expense',
      document_type: 'invoice',
      gross_amount: 1240,
      vat_amount: 240,
      currency: 'EUR',
      tax_point_date: '2026-11-01',
      supplier_invoice_number: 'A-7',
      document_vat_marking: 'Pöördmaksustamine',
      category: 'software',
      confidence: 0.8,
    });
  });

  it('falls back to the issue date and to the VAT breakdown, never to line sums for the total', () => {
    const c = candidate({
      extraction: extraction({
        totals: {
          net: 1000,
          vat: null,
          gross: 1240,
          prepaid: null,
          amount_due: null,
          vat_breakdown: [{ rate_percent: 24, net: 1000, vat: 240 }],
        },
      }),
    });
    expect(c).toMatchObject({ vat_amount: 240, tax_point_date: '2026-11-03' });
  });

  it('reports a missing total instead of adding up the lines', () => {
    const x = extraction();
    const out = assembleClassification(
      input({
        extraction: {
          ...x,
          totals: { ...x.totals, gross: null },
          lines: [
            {
              description: 'item',
              quantity: 1,
              unit: null,
              unit_price: 1240,
              discount: null,
              net: 1000,
              vat_rate_percent: 24,
              vat: 240,
              gross: 1240,
              page: 1,
            },
          ],
        },
      }),
    );
    expect(out).toEqual({ ok: false, missing: 'total' });
  });

  it('reports a missing date on a bookable document', () => {
    expect(
      assembleClassification(
        input({ extraction: extraction({ issue_date: null }) }),
      ),
    ).toEqual({ ok: false, missing: 'date' });
  });

  it('asks for a category when a purchase has none', () => {
    const out = assembleClassification(
      input({ judgement: { ...input().judgement, category: null } }),
    );
    expect(out).toMatchObject({
      ok: false,
      reason: expect.stringContaining('category'),
    });
  });

  it('proposes a new supplier from the seller as printed', () => {
    expect(candidate().supplier_proposal).toEqual({
      mode: 'create',
      create_name: 'Seller AS',
      create_country: 'EE',
      create_registration_key: 'EE100',
      create_email: null,
      create_phone: null,
      create_address: null,
    });
  });

  it('proposes no supplier when the seller country is not printed', () => {
    const c = candidate({
      extraction: extraction({ seller: party({ name: 'Bar' }) }),
    });
    expect(c.supplier_proposal).toBeUndefined();
  });

  it('proposes the matched supplier with what the document prints', () => {
    expect(
      candidate({
        context: {
          supplier: {
            resolution: 'matched',
            matchEntityId: 9,
            name: 'Seller AS',
            country: 'EE',
          },
          classificationMemory: [],
        },
      }).supplier_proposal,
    ).toEqual({
      mode: 'match',
      match_entity_id: 9,
      observed_country: 'EE',
      observed_registration_key: 'EE100',
    });
  });

  it('proposes the buyer as the customer of an outgoing invoice', () => {
    const c = candidate({
      kind: 'new_sales_invoice',
      direction: 'outgoing',
      judgement: { ...input().judgement, category: null },
      extraction: extraction({
        seller: party({ name: 'Override OÜ', vat_number: 'EE102983355' }),
        buyer: party({ name: 'Client GmbH', country: 'DE', vat_number: 'DE1' }),
      }),
    });
    expect(c).toMatchObject({
      kind: 'new_sales_invoice',
      category: '',
      customer_proposal: { mode: 'create', create_name: 'Client GmbH' },
      outgoing_signals: {
        org_name_is_issuer: true,
        org_vat_is_issuer: true,
        has_buyer_block: true,
        self_identifies_as_invoice: true,
      },
    });
    expect(c.supplier_proposal).toBeUndefined();
  });

  it('zeroes a document that is not booked', () => {
    expect(
      candidate({
        documentClass: 'proforma',
        kind: 'not_a_document',
        extraction: extraction({ issue_date: null }),
      }),
    ).toMatchObject({
      kind: 'not_a_document',
      document_type: 'proforma',
      gross_amount: 0,
      vat_amount: 0,
      tax_point_date: '',
      category: '',
    });
  });

  it.each([
    [party({ name: 'OVERRIDE OÜ' }), true],
    [party({ name: 'Someone Else' }), false],
    [party({ vat_number: 'EE 102983355' }), true],
    [party(), null],
  ])('company_addressed_receipt for buyer %j is %s', (buyer, expected) => {
    expect(
      candidate({ extraction: extraction({ buyer }) })
        .company_addressed_receipt,
    ).toBe(expected);
  });

  it('defaults an unprinted or malformed currency to EUR', () => {
    expect(
      candidate({ extraction: extraction({ currency: '€' }) }).currency,
    ).toBe('EUR');
    expect(
      candidate({ extraction: extraction({ currency: 'usd' }) }).currency,
    ).toBe('USD');
  });
});

describe('classificationJudgementSchema', () => {
  it('accepts only the given category keys', () => {
    const schema = classificationJudgementSchema(['software', 'meals']);
    const base = input().judgement;
    expect(schema.safeParse(base).success).toBe(true);
    expect(schema.safeParse({ ...base, category: 'snacks' }).success).toBe(
      false,
    );
    expect(schema.safeParse({ ...base, gross_amount: 1 }).success).toBe(false);
  });
});
