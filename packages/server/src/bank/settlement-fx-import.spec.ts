import { applyRules } from './apply-rules';
import { MappingRuleset } from './bank-mapping.types';
import { paidDkkPurchases } from '../../test/settlement-fx/fixtures';

// This boundary accepts mapped description evidence. The fixture intentionally
// does not prescribe a new LLM mapping DSL or a provider-specific CSV parser.
const mapping: MappingRuleset = {
  account_code: 'BANK_EUR',
  date_column: 'Date',
  date_format: 'YYYY-MM-DD',
  amount: { mode: 'signed', column: 'Amount' },
  currency_column: 'Currency',
  default_currency: 'EUR',
  description_column: 'Description',
  counterparty_descriptor_column: 'Merchant',
  counterparty_iban_column: null,
  reference_column: 'Reference',
};
function parse(description: string, debit = '-8.11') {
  const csv = `Date,Amount,Currency,Merchant,Reference,Description\n2026-06-19,${debit},EUR,Next House Copenhagen,FX-403,"${description}"`;
  return applyRules(mapping, csv).transactions[0];
}

describe('statement settlement FX (#403 RED)', () => {
  it.each(paidDkkPurchases)(
    'retains original money for $merchant / $source DKK cents',
    (purchase) => {
      const description =
        `Original amount DKK ${(Math.abs(purchase.source) / 100).toFixed(2)}; conversion fee EUR ${(purchase.fee / 100).toFixed(2)}` +
        (purchase.rate === null ? '' : `; bank rate ${purchase.rate} EUR/DKK`) +
        (purchase.referenceRate === null
          ? ''
          : `; ECB reference rate ${purchase.referenceRate} EUR/DKK`);
      const csv = `Date,Amount,Currency,Merchant,Reference,Description\n${purchase.date},${(purchase.debit / 100).toFixed(2)},EUR,${purchase.merchant},FX-403,"${description}"`;
      const transaction = applyRules(mapping, csv).transactions[0];
      expect(transaction).toMatchObject({
        amount: purchase.debit,
        currency: 'EUR',
        source_currency: 'DKK',
        source_amount: purchase.source,
        description,
      });
      // Independent worked example: 24.50 DKK -> 3.28 EUR, excluding 0.03 fee.
      expect(transaction.fx_rate).toBeCloseTo(
        purchase.rate ?? 0.13387755102040816,
        10,
      );
    },
  );

  it('retains the explicit fee, principal, reference rate and booking date separately', () => {
    const description =
      'Original amount DKK 60.00; conversion fee EUR 0.08; bank rate 0.1338333 EUR/DKK; ECB reference rate 0.1337864 EUR/DKK; booking date 2026-06-22';
    // Proposed additive transaction fields: all amounts below are account cents.
    expect(parse(description)).toMatchObject({
      amount: -811,
      principal_amount: 803,
      conversion_fee_amount: 8,
      bank_reference_rate: 0.1337864,
      transaction_date: '2026-06-19',
      booking_date: '2026-06-22',
      description,
    });
  });

  it('normalizes an explicitly inverse rate to EUR per DKK', () => {
    expect(
      parse(
        'Original amount DKK 60.00; conversion fee EUR 0.08; bank rate 7.4719800747198 DKK/EUR',
      ).fx_rate,
    ).toBeCloseTo(0.13383333333333333, 10);
  });

  it.each([
    [
      'inconsistent explicit rate',
      'Original amount DKK 60.00; conversion fee EUR 0.08; bank rate 0.2 EUR/DKK',
    ],
    [
      'zero original amount',
      'Original amount DKK 0.00; conversion fee EUR 0.08',
    ],
    ['fee exceeds debit', 'Original amount DKK 60.00; conversion fee EUR 9.00'],
    [
      'ambiguous original currencies',
      'Original amount DKK 60.00; Original amount SEK 60.00; conversion fee EUR 0.08',
    ],
  ])(
    'surfaces %s instead of accepting incomplete financial data',
    (_name, description) => {
      // Import's current public error channel is a thrown validation error.
      expect(() => parse(description)).toThrow(/FX|currency|amount|fee|rate/i);
    },
  );

  it('does not invent foreign money or a fee from a plain EUR card purchase', () => {
    const transaction = parse('Card purchase at Next House Copenhagen');
    expect(transaction.source_currency ?? null).toBeNull();
    expect(transaction.source_amount ?? null).toBeNull();
    expect(transaction.fx_rate ?? null).toBeNull();
  });

  it('retains a refund direction instead of turning it into a purchase debit', () => {
    expect(
      parse(
        'Refund; Original amount DKK 60.00; conversion fee EUR 0.00; bank rate 0.1338333 EUR/DKK',
        '8.03',
      ),
    ).toMatchObject({
      amount: 803,
      source_currency: 'DKK',
      source_amount: 6000,
    });
  });
});
