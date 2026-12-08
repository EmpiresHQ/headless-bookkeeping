import { z } from 'zod';
import {
  buildLineClassificationOutputSchema,
  DocumentClass,
  documentExtractionOutputSchema,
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

const schemas = {
  triage: documentTriageOutputSchema,
  extraction: documentExtractionOutputSchema,
  classification: buildLineClassificationOutputSchema(['software', 'other']),
};

describe.each(Object.entries(schemas))(
  '%s output schema is fit for grammar-constrained decoding',
  (_name, schema) => {
    const json = z.toJSONSchema(schema) as JsonSchema;

    it('requires every property and forbids extra ones (null, never a missing key)', () => {
      walk(json, (node, path) => {
        if (node.type !== 'object' || !node.properties) return;
        const keys = Object.keys(node.properties as object).sort();
        expect({
          path,
          required: [...((node.required as string[]) ?? [])].sort(),
        }).toEqual({
          path,
          required: keys,
        });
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

describe('line classification output', () => {
  const schema = buildLineClassificationOutputSchema(['software', 'other']);
  const answer = {
    supplier: {
      resolution: 'new',
      matched_entity_id: null,
      reason: 'No lookup hit',
    },
    lines: [
      {
        line_index: 0,
        category: 'software',
        confidence: 0.9,
        explanation: 'SaaS',
      },
    ],
    issues: [],
  };

  it('accepts a Category from the supplied list', () => {
    expect(schema.parse(answer)).toEqual(answer);
  });

  it('rejects an invented Category at the schema level', () => {
    expect(
      schema.safeParse({
        ...answer,
        lines: [{ ...answer.lines[0], category: 'it_equipment' }],
      }).success,
    ).toBe(false);
  });

  it('keeps the Category list in the schema, not in the prompt', () => {
    const json = JSON.stringify(z.toJSONSchema(schema));
    expect(json).toContain('"software"');
    expect(json).toContain('"other"');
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
