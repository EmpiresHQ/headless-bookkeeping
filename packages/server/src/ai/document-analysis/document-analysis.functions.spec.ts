import { DocumentKind } from './classification-assembly';
import {
  DocumentExtractionOutput,
  documentExtractionOutputSchema,
  Party,
} from './analysis-output';
import {
  evidenceFromExtraction,
  sellerIsOrganization,
} from './document-analysis.service';
import { triageEvidenceSchema } from '../triage-context';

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

const org = {
  vat_registration_number: 'EE102983355',
  registry_code: '16000000',
  iban: 'EE38 2200 2210 2014 5685',
};

const noOrg = {
  vat_registration_number: null,
  registry_code: null,
  iban: null,
};

describe('sellerIsOrganization', () => {
  it('recognizes our own VAT number through formatting (case and spaces)', () => {
    expect(
      sellerIsOrganization(party({ vat_number: 'ee 102 983 355' }), org),
    ).toBe(true);
  });

  it('recognizes our own registry code', () => {
    expect(
      sellerIsOrganization(party({ registration_number: '16000000' }), org),
    ).toBe(true);
  });

  it('recognizes our own IBAN with the spaces removed', () => {
    expect(
      sellerIsOrganization(party({ iban: 'EE382200221020145685' }), org),
    ).toBe(true);
  });

  it('does not recognize a seller with a different VAT number', () => {
    expect(
      sellerIsOrganization(party({ vat_number: 'IE4143435AH' }), org),
    ).toBe(false);
  });

  it('does not recognize a seller without identifiers', () => {
    expect(sellerIsOrganization(party(), org)).toBe(false);
  });

  it('does not recognize anything when the organization has no identifiers', () => {
    expect(sellerIsOrganization(party(), noOrg)).toBe(false);
  });

  it('never matches two blank identifiers', () => {
    expect(
      sellerIsOrganization(party({ vat_number: '   ' }), {
        vat_registration_number: ' ',
        registry_code: null,
        iban: null,
      }),
    ).toBe(false);
  });
});

/** The valid extraction fixture of analysis-output.spec.ts, seller overridable. */
const BASE_EXTRACTION = {
  document_type: 'invoice',
  document_number: '123',
  issue_date: '2026-07-15',
  tax_point_date: null,
  due_date: '2026-07-29',
  currency: 'EUR',
  order_reference: 'W45',
  original_invoice_number: null,
  vat_marking: null,
  seller: {
    name: 'Mobile Trade OÜ',
    registration_number: '10107924',
    vat_number: 'EE101079244',
    country: 'EE',
    address: 'Aia 7, Tallinn',
    iban: null,
    email: null,
    phone: null,
  },
  buyer: {
    name: null,
    registration_number: null,
    vat_number: null,
    country: null,
    address: null,
    iban: null,
    email: null,
    phone: null,
  },
  lines: [
    {
      description: 'Keyboard',
      quantity: 1,
      unit: 'pcs',
      unit_price: 4194,
      discount: null,
      net: 4194,
      vat_rate_percent: 24,
      vat: 1006,
      gross: 5200,
      page: 1,
    },
  ],
  totals: {
    net: 4194,
    vat: 1006,
    gross: 5200,
    prepaid: null,
    amount_due: 5200,
    vat_breakdown: [{ rate_percent: 24, net: 4194, vat: 1006 }],
  },
  payment: { iban: null, reference: null, status: 'unknown' },
  issues: [],
} as const;

const extraction = (
  seller: Partial<Party> = {},
  documentType: DocumentExtractionOutput['document_type'] = 'invoice',
): DocumentExtractionOutput =>
  documentExtractionOutputSchema.parse({
    ...BASE_EXTRACTION,
    document_type: documentType,
    seller: { ...BASE_EXTRACTION.seller, ...seller },
  });

const openAiSeller: Partial<Party> = {
  name: 'OpenAI',
  registration_number: '123',
  vat_number: 'IE4143435AH',
  country: 'IE',
};

describe('evidenceFromExtraction', () => {
  it('keys a purchase by the seller VAT number', () => {
    expect(
      evidenceFromExtraction(extraction(openAiSeller), 'new_expense'),
    ).toEqual({
      kind: 'new_expense',
      category: null,
      evidence: {
        registrationKey: 'IE4143435AH',
        name: 'OpenAI',
        country: 'IE',
        goodsVsServices: 'unknown',
      },
    });
  });

  it('falls back to the registry number when the seller prints no VAT number', () => {
    const evidence = evidenceFromExtraction(
      extraction({ ...openAiSeller, vat_number: null }),
      'new_expense',
    );

    expect(evidence.evidence.registrationKey).toBe('123');
  });

  it('ignores a whitespace-only VAT number in favour of the registry number', () => {
    const evidence = evidenceFromExtraction(
      extraction({ ...openAiSeller, vat_number: '  ' }),
      'new_expense',
    );

    expect(evidence.evidence.registrationKey).toBe('123');
  });

  it('gives a correction no supplier evidence', () => {
    expect(
      evidenceFromExtraction(
        extraction(openAiSeller, 'credit_note'),
        'correction',
      ),
    ).toEqual({
      kind: 'correction',
      category: null,
      evidence: {
        registrationKey: null,
        name: null,
        country: null,
        goodsVsServices: 'unknown',
      },
    });
  });

  it('gives a sales invoice no supplier evidence', () => {
    expect(
      evidenceFromExtraction(extraction(openAiSeller), 'new_sales_invoice'),
    ).toEqual({
      kind: 'new_sales_invoice',
      category: null,
      evidence: {
        registrationKey: null,
        name: null,
        country: null,
        goodsVsServices: 'unknown',
      },
    });
  });

  const cases = (): Array<[DocumentExtractionOutput, DocumentKind]> => [
    [extraction(openAiSeller), 'new_expense'],
    [extraction({ ...openAiSeller, vat_number: null }), 'new_expense'],
    [extraction(openAiSeller, 'credit_note'), 'correction'],
    [extraction(openAiSeller), 'new_sales_invoice'],
    [extraction(openAiSeller), 'not_a_document'],
  ];

  it.each(cases())(
    'produces evidence the shared triage contract accepts (%#)',
    (source, kind) => {
      const evidence = evidenceFromExtraction(source, kind);

      expect(triageEvidenceSchema.parse(evidence)).toEqual(evidence);
    },
  );
});
