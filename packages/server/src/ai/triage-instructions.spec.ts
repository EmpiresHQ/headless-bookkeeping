import {
  withDocumentHints,
  orgIdentityLine,
  directionGuidance,
} from './triage-instructions';

describe('withDocumentHints', () => {
  it('appends non-empty hints', () => {
    const out = withDocumentHints('BASE', 'HINTBLOCK');
    expect(out).toContain('BASE');
    expect(out).toContain('HINTBLOCK');
  });

  it('returns the base unchanged for empty hints', () => {
    expect(withDocumentHints('BASE', '')).toBe('BASE');
    expect(withDocumentHints('BASE', '   ')).toBe('BASE');
  });
});

describe('orgIdentityLine', () => {
  it('states the identity only — no per-document direction', () => {
    const line = orgIdentityLine({
      name: 'Acme OÜ',
      vatNumber: 'EE123456789',
      iban: 'EE382200221020145685',
    });
    expect(line).toBe(
      'YOUR ORGANIZATION: name="Acme OÜ", VAT="EE123456789", IBAN="EE382200221020145685".',
    );
  });

  it('substitutes "unknown" for null fields', () => {
    expect(orgIdentityLine({ name: null, vatNumber: null, iban: null })).toBe(
      'YOUR ORGANIZATION: name="unknown", VAT="unknown", IBAN="unknown".',
    );
  });
});

describe('directionGuidance', () => {
  it('directs an outgoing document to the sales-invoice fields', () => {
    const text = directionGuidance('outgoing');
    expect(text).toContain('direction="outgoing"');
    expect(text).toContain('new_sales_invoice');
    expect(text).toContain('customer_proposal');
    expect(text).toContain('outgoing_signals');
  });

  it('keeps an incoming document on the supplier_proposal path', () => {
    const text = directionGuidance('incoming');
    expect(text).toContain('direction="incoming"');
    expect(text).toContain('new_expense');
    expect(text).toContain('supplier_proposal');
  });
});
