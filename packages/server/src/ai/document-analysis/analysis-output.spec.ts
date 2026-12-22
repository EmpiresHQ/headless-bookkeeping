import { z } from 'zod';
import {
  DocumentClass,
  documentExtractionOutputSchema,
  documentExtractionWireSchema,
  normalizeExtraction,
  documentTriageOutputSchema,
  earlyExit,
  MAX_LINES,
} from './analysis-output';

type JsonSchema = Record<string, unknown>;

/** Every object node of a JSON Schema, with its path. */
function walk(
  node: unknown,
  visit: (n: JsonSchema, path: string) => void,
  path = '$',
): void {
  if (Array.isArray(node)) {
    node.forEach((n, i) => walk(n, visit, `${path}[${i}]`));
    return;
  }
  if (typeof node !== 'object' || node === null) return;
  visit(node as JsonSchema, path);
  for (const [key, value] of Object.entries(node)) {
    walk(value, visit, `${path}.${key}`);
  }
}

// Required, null when not printed: the facts every booking needs.
const ALWAYS_WRITTEN = [
  'document_number',
  'issue_date',
  'tax_point_date',
  'currency',
  'vat_marking',
  'gross',
  'vat',
  'net',
];

// The schemas sent to the model as response_format.
const schemas = {
  triage: documentTriageOutputSchema,
  extraction: documentExtractionWireSchema,
};

describe.each(Object.entries(schemas))(
  '%s output schema is fit for grammar-constrained decoding',
  (_name, schema) => {
    const json = z.toJSONSchema(schema) as JsonSchema;

    it('forbids extra properties and offers null only for always-written facts', () => {
      walk(json, (node, path) => {
        const allowed = ALWAYS_WRITTEN.some((field) =>
          path.includes(`.properties.${field}.`),
        );
        if (!allowed) {
          expect({ path, nullable: node.type === 'null' }).toEqual({
            path,
            nullable: false,
          });
        }
        if (node.type !== 'object' || !node.properties) return;
        expect({ path, additional: node.additionalProperties }).toEqual({
          path,
          additional: false,
        });
      });
    });

    it('uses no regex patterns or string formats', () => {
      walk(json, (node, path) => {
        expect({ path, pattern: node.pattern, format: node.format }).toEqual({
          path,
          pattern: undefined,
          format: undefined,
        });
      });
    });

    it('bounds every array', () => {
      walk(json, (node, path) => {
        if (node.type === 'array') {
          expect({ path, bounded: typeof node.maxItems === 'number' }).toEqual({
            path,
            bounded: true,
          });
        }
      });
    });
  },
);

const party = {
  name: 'Mobile Trade OÜ',
  registration_number: '10107924',
  vat_number: 'EE101079244',
  country: 'EE',
  address: 'Aia 7, Tallinn',
  iban: null,
  email: null,
  phone: null,
};
const noParty = Object.fromEntries(Object.keys(party).map((k) => [k, null]));

const extraction = {
  document_type: 'invoice',
  document_number: '123',
  issue_date: '2026-07-15',
  tax_point_date: null,
  due_date: '2026-07-29',
  currency: 'EUR',
  order_reference: 'W45',
  original_invoice_number: null,
  vat_marking: null,
  seller: party,
  buyer: noParty,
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
};

describe('document extraction output', () => {
  it('accepts a complete answer with explicit nulls', () => {
    expect(documentExtractionOutputSchema.parse(extraction)).toEqual(
      extraction,
    );
  });

  it('rejects a missing key instead of treating it as unknown', () => {
    const { due_date: _omitted, ...missing } = extraction;
    expect(documentExtractionOutputSchema.safeParse(missing).success).toBe(
      false,
    );
  });

  it('rejects decimal amounts — amounts are integer minor units', () => {
    expect(
      documentExtractionOutputSchema.safeParse({
        ...extraction,
        totals: { ...extraction.totals, gross: 52.0 + 0.5 },
      }).success,
    ).toBe(false);
  });

  it('rejects more lines than the bound', () => {
    expect(
      documentExtractionOutputSchema.safeParse({
        ...extraction,
        lines: Array(MAX_LINES + 1).fill(extraction.lines[0]),
      }).success,
    ).toBe(false);
  });
});

const HEADER = {
  document_number: null,
  issue_date: null,
  tax_point_date: null,
  currency: null,
  vat_marking: null,
};

describe('extraction wire answer', () => {
  it('lets the model leave out every field the document does not print', () => {
    const minimal = {
      document_type: 'receipt',
      ...HEADER,
      seller: { name: 'ISD-BAR' },
      buyer: {},
      lines: [{ description: 'Coca Cola', net: null, gross: 400 }],
      totals: { gross: 8000, vat: null },
      payment: { status: 'paid' },
    };
    expect(documentExtractionWireSchema.safeParse(minimal).success).toBe(true);
  });

  it('requires the header facts, null when not printed', () => {
    expect(
      documentExtractionWireSchema.safeParse({
        document_type: 'receipt',
        seller: {},
        buyer: {},
        lines: [],
        totals: { gross: 1, vat: null },
        payment: { status: 'unknown' },
      }).success,
    ).toBe(false);
  });

  it('accepts the same answer without the offending field (control)', () => {
    expect(
      documentExtractionWireSchema.safeParse({
        document_type: 'receipt',
        ...HEADER,
        seller: {},
        buyer: {},
        lines: [],
        totals: { gross: 1, vat: null },
        payment: { status: 'unknown' },
      }).success,
    ).toBe(true);
  });

  it('refuses a null anywhere else: an absent value is a left-out key', () => {
    expect(
      documentExtractionWireSchema.safeParse({
        document_type: 'receipt',
        ...HEADER,
        due_date: null,
        seller: {},
        buyer: {},
        lines: [],
        totals: { gross: 1, vat: null },
        payment: { status: 'unknown' },
      }).success,
    ).toBe(false);
  });

  it('no longer has a "missing" issue: absent fields are read from the nulls', () => {
    expect(
      documentExtractionWireSchema.safeParse({
        document_type: 'receipt',
        seller: {},
        buyer: {},
        lines: [],
        totals: { gross: 1, vat: null },
        payment: { status: 'unknown' },
        ...HEADER,
        issues: [{ kind: 'missing', field: 'totals.net', message: 'm' }],
      }).success,
    ).toBe(false);
  });

  it('normalizes to the full shape, absent → null', () => {
    const out = normalizeExtraction(
      documentExtractionWireSchema.parse({
        document_type: 'receipt',
        ...HEADER,
        issue_date: '2026-09-07',
        seller: { name: 'ISD-BAR', phone: '+355 4 2247353' },
        buyer: {},
        lines: [
          {
            description: 'Coca Cola',
            quantity: 2,
            net: null,
            gross: 400,
            page: 1,
          },
        ],
        totals: { gross: 8000, vat: null },
        payment: { status: 'paid' },
      }),
    );
    expect(documentExtractionOutputSchema.parse(out)).toEqual(out);
    expect(out).toMatchObject({
      document_number: null,
      currency: null,
      seller: { name: 'ISD-BAR', vat_number: null, country: null },
      buyer: { name: null },
      lines: [
        {
          description: 'Coca Cola',
          quantity: 2,
          gross: 400,
          vat: null,
          page: 1,
        },
      ],
      totals: { gross: 8000, net: null, vat_breakdown: [] },
      issues: [],
    });
  });
});

describe('early exit after triage', () => {
  const triage = (document_class: DocumentClass, concerns_us = 'yes') =>
    documentTriageOutputSchema.parse({
      document_class,
      concerns_us,
      reason: 'r',
    });

  it.each([
    ['not_business', 'not_business'],
    ['contract', 'contract'],
    ['bundle', 'bundle'],
    ['bank_statement', 'bank_statement'],
    ['unreadable', 'unreadable'],
  ] as const)('exits on an explicit %s answer', (cls, reason) => {
    expect(earlyExit(triage(cls))).toEqual({ exit: true, reason });
  });

  it('exits when the document explicitly does not concern us', () => {
    expect(earlyExit(triage('invoice', 'no'))).toEqual({
      exit: true,
      reason: 'not_ours',
    });
  });

  it.each(['proforma', 'order', 'quote', 'delivery_note'] as const)(
    'never treats a preliminary %s as junk — it continues to its own hold (#406)',
    (cls) => {
      expect(earlyExit(triage(cls))).toEqual({ exit: false });
    },
  );

  it('continues when it is unclear whether the document concerns us', () => {
    expect(earlyExit(triage('invoice', 'unclear'))).toEqual({ exit: false });
  });
});
