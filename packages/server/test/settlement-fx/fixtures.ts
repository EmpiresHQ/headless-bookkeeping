/** Issue #403 amounts; synthetic descriptions, NOT verbatim production CSVs.
 * Amounts are signed minor units. Rates are EUR per DKK; fees are EUR cents.
 */
export const paidDkkPurchases = [
  {
    merchant: 'Next House Copenhagen',
    date: '2026-06-19',
    source: -6000,
    debit: -811,
    principal: 803,
    fee: 8,
    rate: 0.1338333,
    referenceRate: 0.1337864,
  },
  {
    merchant: 'Circle K',
    date: '2026-06-18',
    source: -3900,
    debit: -527,
    principal: 522,
    fee: 5,
    rate: 0.1338461,
    referenceRate: 0.1337846,
  },
  {
    merchant: 'Caffeine',
    date: '2026-06-19',
    source: -4900,
    debit: -663,
    principal: 656,
    fee: 7,
    rate: 0.1338775,
    referenceRate: null,
  },
  {
    merchant: 'Circle K',
    date: '2026-06-18',
    source: -2450,
    debit: -331,
    principal: 328,
    fee: 3,
    rate: null,
    referenceRate: null,
  },
];
