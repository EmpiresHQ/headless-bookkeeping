import { Test, TestingModule } from '@nestjs/testing';
import {
  NULL_STANDARD_VAT_DESCRIPTION,
  NULL_VAT_CODE,
} from '../../ledger/posting/vat-constants';
import { FxRateService } from '../../fx/fx-rate.service';
import { fxTestProviders } from '../../../test/fx-fixtures';
import { EstoniaCountryPlugin } from '../estonia-country.plugin';
import { NullCountryPlugin } from '../null-country.plugin';
import { StrictTestPlugin, STRICT_REJECTED_VAT } from '../strict-test.plugin';
import type { VatCodeDirectory } from '../vat-directory.types';

/** Every described code is recognized, and every recognized code described. */
function expectClosed(directory: VatCodeDirectory, codes: string[]) {
  const described = directory.codes.map((c) => c.code);
  expect(new Set(described)).toEqual(new Set(codes));
  expect(described).toHaveLength(codes.length);
  for (const entry of directory.codes) {
    expect(entry.label.trim()).not.toBe('');
    expect(entry.purpose.trim()).not.toBe('');
    // A label must not become a rate: the number comes from getVatRate.
    expect(entry.label).not.toMatch(/%|\d/);
  }
}

describe('plugin-owned VAT directory (ADR-0044)', () => {
  let estonia: EstoniaCountryPlugin;
  let neutral: NullCountryPlugin;
  let strict: StrictTestPlugin;

  beforeAll(async () => {
    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        EstoniaCountryPlugin,
        NullCountryPlugin,
        StrictTestPlugin,
        ...fxTestProviders(),
      ],
    }).compile();
    estonia = moduleRef.get(EstoniaCountryPlugin);
    neutral = moduleRef.get(NullCountryPlugin);
    strict = moduleRef.get(StrictTestPlugin);
    // Fail loudly rather than silently booting the real FX source.
    expect(moduleRef.get(FxRateService)).toBeDefined();
  });

  it('EE describes exactly the codes it validates', () => {
    expectClosed(estonia.getVatCodeDirectory(), estonia.getVATCodes());
  });

  it('EE keeps the legacy and kernel-owned codes honest', () => {
    const codes = new Map(
      estonia.getVatCodeDirectory().codes.map((c) => [c.code, c]),
    );
    // Pre-#210 code: readable for documents that carry it, never proposed.
    expect(codes.get('EE_REVERSE_CHARGE')).toMatchObject({
      lifecycle: 'legacy',
      owner: 'plugin',
      direction: 'reverse_charge',
    });
    expect(codes.get('EE_REVERSE_CHARGE')?.purpose).toMatch(/origin/i);
    // The kernel sentinel is not an Estonian regime, and its description is
    // the kernel's single source.
    expect(codes.get(NULL_VAT_CODE)).toMatchObject(
      NULL_STANDARD_VAT_DESCRIPTION,
    );
    // The plugin states what it does NOT implement, itself.
    const dir = estonia.getVatCodeDirectory();
    expect(dir.plugin.capabilities.oss).toBe(false);
    expect(dir.plugin.capabilities.limitations.length).toBeGreaterThan(0);
    expect(dir.plugin.capabilities.limitations.join(' ')).toMatch(
      /one stop shop/i,
    );
    // No directory entry pretends to be an OSS treatment.
    expect(
      dir.codes.filter((c) => /one stop shop|\boss\b/i.test(c.label)),
    ).toEqual([]);

    // Standard-rate codes do not claim dated history they lack.
    expect(codes.get('EE_OUTPUT_24')?.rateBasis).toBe('dated');
    expect(codes.get('EE_REVERSE_CHARGE_EU')?.rateBasis).toBe('dated');
    // Reduced rates are static — no claim that past periods are implemented.
    expect(codes.get('EE_OUTPUT_13')?.rateBasis).toBe('static');
    expect(codes.get('EE_OUTPUT_13')?.purpose).toMatch(
      /not evidence for a past/i,
    );
  });

  it('the neutral fallback declares itself non-statutory, without a jurisdiction claim', () => {
    const dir = neutral.getVatCodeDirectory();
    expectClosed(dir, neutral.getVATCodes());
    expect(dir.plugin).toMatchObject({
      id: 'null',
      jurisdiction: null,
      statutory: false,
    });
    expect(dir.plugin.note).toMatch(/neutral fallback/i);
    expect(dir.plugin.capabilities.oss).toBe(false);
    expect(dir.plugin.capabilities.limitations.join(' ')).toMatch(
      /neutral fallback/i,
    );
    // Real deployments run on this fallback: it is not described as test-only.
    expect(JSON.stringify(dir)).not.toMatch(/test[- ]only|test scaffold/i);
    // No country compliance is claimed.
    expect(JSON.stringify(dir)).not.toMatch(/ireland|irish/i);
    expect(dir.codes.find((c) => c.code === NULL_VAT_CODE)?.owner).toBe(
      'kernel',
    );
    // The single-source sentinel description is what both plugins report.
    expect(dir.codes.find((c) => c.code === NULL_VAT_CODE)).toMatchObject(
      NULL_STANDARD_VAT_DESCRIPTION,
    );
  });

  it('the strict test plugin describes its extra rejected code', () => {
    const dir = strict.getVatCodeDirectory();
    expectClosed(dir, strict.getVATCodes());
    expect(dir.plugin.id).toBe('strict-test');
    expect(dir.plugin.statutory).toBe(false);
    expect(dir.codes.find((c) => c.code === STRICT_REJECTED_VAT)).toMatchObject(
      {
        lifecycle: 'legacy',
        direction: 'none',
        owner: 'plugin',
      },
    );
  });
});
