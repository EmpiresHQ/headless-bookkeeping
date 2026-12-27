import { countryFromVatNumber } from './vat-country';

describe('countryFromVatNumber', () => {
  it.each([
    ['EE101079244', 'EE'],
    ['ee 101 079 244', 'EE'],
    ['DK45960617', 'DK'],
    ['EL123456789', 'GR'],
    ['IE6388047V', 'IE'],
    ['NL123456789B01', 'NL'],
  ])('reads %s as %s', (input, country) => {
    expect(countryFromVatNumber(input)).toBe(country);
  });

  it.each([
    'HRB12345', // German register number, not a Croatian VAT ID
    '11027195', // company register number
    'EE12345', // wrong length
    'EU372041333', // non-Union OSS: no country
    'US123456789',
    '',
    null,
  ])('gives no country for %s', (input) => {
    expect(countryFromVatNumber(input)).toBeNull();
  });
});
