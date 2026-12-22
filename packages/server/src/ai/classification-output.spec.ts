import { parseClassificationOutput } from './classification-output';

const expense = {
  kind: 'new_expense',
  gross_amount: 1234,
  vat_amount: 0,
  tax_point_date: '2026-11-03',
  category: 'software',
  document_type: 'invoice',
  currency: 'EUR',
  document_vat_marking: null,
  supplier_invoice_number: 'A-1',
  confidence: 0.9,
};

describe('parseClassificationOutput', () => {
  it('reads a null customer_proposal on an expense as no proposal', () => {
    const parsed = parseClassificationOutput({
      ...expense,
      customer_proposal: null,
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data && 'customer_proposal' in parsed.data).toBe(false);
  });

  it('reads a null supplier_proposal on an outgoing invoice as no proposal', () => {
    const parsed = parseClassificationOutput({
      ...expense,
      kind: 'new_sales_invoice',
      supplier_proposal: null,
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data && 'supplier_proposal' in parsed.data).toBe(false);
  });

  it('gives not_a_document an empty date when it has none', () => {
    const parsed = parseClassificationOutput({
      ...expense,
      kind: 'not_a_document',
      tax_point_date: null,
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data?.tax_point_date).toBe('');
  });

  it('keeps a missing date on a purchase an error', () => {
    expect(
      parseClassificationOutput({ ...expense, tax_point_date: null }).success,
    ).toBe(false);
  });

  it('rejects a non-object', () => {
    expect(parseClassificationOutput(null).success).toBe(false);
  });
});
