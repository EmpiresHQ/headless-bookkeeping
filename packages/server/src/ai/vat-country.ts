/**
 * The country a VAT number states by its own prefix (`EE101079244` → `EE`).
 * Invoices often name no country in words, and the model then returns null
 * for a supplier whose country is printed in the VAT ID.
 *
 * Only EU numbers in their exact national format count: a bare two-letter
 * prefix is not enough, since a company register number can start with the
 * same letters (a German `HRB 12345` is not Croatian).
 */
const EU_VAT_FORMATS: Record<string, RegExp> = {
  AT: /^ATU\d{8}$/,
  BE: /^BE[01]\d{9}$/,
  BG: /^BG\d{9,10}$/,
  CY: /^CY\d{8}[A-Z]$/,
  CZ: /^CZ\d{8,10}$/,
  DE: /^DE\d{9}$/,
  DK: /^DK\d{8}$/,
  EE: /^EE\d{9}$/,
  EL: /^EL\d{9}$/,
  ES: /^ES[A-Z0-9]\d{7}[A-Z0-9]$/,
  FI: /^FI\d{8}$/,
  FR: /^FR[A-HJ-NP-Z0-9]{2}\d{9}$/,
  HR: /^HR\d{11}$/,
  HU: /^HU\d{8}$/,
  IE: /^IE(\d{7}[A-W][A-I]?|\d[A-Z+*]\d{5}[A-W])$/,
  IT: /^IT\d{11}$/,
  LT: /^LT(\d{9}|\d{12})$/,
  LU: /^LU\d{8}$/,
  LV: /^LV\d{11}$/,
  MT: /^MT\d{8}$/,
  NL: /^NL\d{9}B\d{2}$/,
  PL: /^PL\d{10}$/,
  PT: /^PT\d{9}$/,
  RO: /^RO\d{2,10}$/,
  SE: /^SE\d{12}$/,
  SI: /^SI\d{8}$/,
  SK: /^SK\d{10}$/,
};

export function countryFromVatNumber(
  value: string | null | undefined,
): string | null {
  const key = (value ?? '').replace(/[\s.-]/g, '').toUpperCase();
  const prefix = key.slice(0, 2);
  if (!EU_VAT_FORMATS[prefix]?.test(key)) return null;
  // Greece prints VAT numbers with EL; its ISO country code is GR.
  return prefix === 'EL' ? 'GR' : prefix;
}
