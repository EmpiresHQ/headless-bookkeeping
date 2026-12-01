import { BadRequestException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { FxRateService } from '../../fx/fx-rate.service';
import { fxTestProviders } from '../../../test/fx-fixtures';
import { OrganizationService } from '../../organization/organization.service';
import { EstoniaCountryPlugin } from '../estonia-country.plugin';
import { NullCountryPlugin } from '../null-country.plugin';
import { PluginLoader } from '../plugin-loader.service';
import {
  parseOn,
  parseOnQuery,
  VatDirectoryController,
} from './vat-directory.controller';

const ORG = { country: 'EE' } as Awaited<
  ReturnType<OrganizationService['getOrganization']>
>;

describe('VatDirectoryController', () => {
  let controller: VatDirectoryController;
  let estonia: EstoniaCountryPlugin;
  let orgCountry: string;

  beforeAll(async () => {
    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        EstoniaCountryPlugin,
        NullCountryPlugin,
        PluginLoader,
        VatDirectoryController,
        {
          provide: OrganizationService,
          useValue: {
            getOrganization: () =>
              Promise.resolve({ ...ORG, country: orgCountry }),
          },
        },
        ...fxTestProviders(),
      ],
    }).compile();
    controller = moduleRef.get(VatDirectoryController);
    estonia = moduleRef.get(EstoniaCountryPlugin);
    expect(moduleRef.get(FxRateService)).toBeDefined();
  });

  beforeEach(() => {
    orgCountry = 'EE';
  });

  it('defaults to today and reports the requested day', async () => {
    const res = await controller.getVatCodes({});
    expect(res.as_of).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(res.as_of).toBe(new Date().toISOString().slice(0, 10));
    expect((await controller.getVatCodes({ on: '2024-06-01' })).as_of).toBe(
      '2024-06-01',
    );
  });

  it('takes EVERY rate from the plugin for the requested day — no table here', async () => {
    for (const on of ['2024-06-01', '2025-08-01']) {
      const res = await controller.getVatCodes({ on });
      expect(res.codes).toHaveLength(estonia.getVATCodes().length);
      for (const code of res.codes) {
        expect(code.rate.value).toBe(estonia.getVatRate(code.code, on));
        expect(code.return_rows).toEqual(estonia.classifyKmd(code.code));
      }
      // Date boundaries are the plugin's own: 22% → 24%.
      const rateOf = (code: string) =>
        res.codes.find((c) => c.code === code)?.rate.value;
      if (on === '2024-06-01') expect(rateOf('EE_OUTPUT_24')).toBe(0.22);
      if (on === '2025-08-01') expect(rateOf('EE_OUTPUT_24')).toBe(0.24);
      expect(res.codes.find((c) => c.code === 'EE_OUTPUT_24')?.rate.basis).toBe(
        'dated',
      );
      expect(res.codes.find((c) => c.code === 'EE_OUTPUT_13')?.rate.basis).toBe(
        'static',
      );
    }
  });

  it('marks the legacy and kernel-owned codes without inventing a treatment', async () => {
    const res = await controller.getVatCodes({ on: '2026-12-01' });
    expect(res.plugin).toMatchObject({
      id: 'EE',
      jurisdiction: 'EE',
      statutory: true,
      note: null,
      capabilities: { oss: false },
    });
    expect(res.codes.find((c) => c.code === 'EE_REVERSE_CHARGE')).toMatchObject(
      { lifecycle: 'legacy', owner: 'plugin' },
    );
    expect(res.codes.find((c) => c.code === 'NULL_STANDARD')).toMatchObject({
      owner: 'kernel',
      direction: 'none',
    });
    // The description never becomes a rate.
    for (const code of res.codes) expect(code.label).not.toMatch(/%|\d/);
  });

  it('distinguishes recognized codes from automatically assigned treatments', async () => {
    const res = await controller.getVatCodes({ on: '2024-06-01' });
    for (const code of [
      'EE_OUTPUT_13',
      'EE_INPUT_13',
      'EE_OUTPUT_9',
      'EE_INPUT_9',
      'EE_ZERO',
    ]) {
      expect(res.codes.find((entry) => entry.code === code)?.lifecycle).toBe(
        'recognized',
      );
    }
  });

  it('refuses dates outside the plugin declared directory coverage', async () => {
    for (const on of ['0001-01-01', '2005-01-01', '2023-12-31', '9999-12-31']) {
      await expect(controller.getVatCodes({ on })).rejects.toThrow(
        /outside that coverage/,
      );
    }
  });

  it('reports a neutral fallback honestly when no statutory plugin is active', async () => {
    orgCountry = 'IE';
    const res = await controller.getVatCodes({ on: '2026-12-01' });
    expect(res.plugin).toMatchObject({
      id: 'null',
      jurisdiction: null,
      statutory: false,
    });
    expect(res.plugin.note).toMatch(/neutral fallback/i);
    expect(res.plugin.capabilities.oss).toBe(false);
    expect(JSON.stringify(res)).not.toMatch(/ireland|irish/i);
    expect(JSON.stringify(res)).not.toMatch(/test[- ]only|test scaffold/i);
  });

  it('refuses anything but a single real calendar day', () => {
    for (const bad of [
      '2024-6-1',
      '2024-02-30',
      '0000-01-01',
      'today',
      '2024-13-01',
      '',
      ['2024-06-01', '2024-06-02'],
      { x: '2024-06-01' },
      42,
      null,
    ]) {
      expect(() => parseOn(bad)).toThrow(BadRequestException);
    }
    expect(parseOn('2024-02-29')).toBe('2024-02-29');
    // Years 1–99 are not shifted to the 1900s by a Date.UTC round-trip.
    expect(parseOn('0001-01-01')).toBe('0001-01-01');
    expect(parseOn('0099-12-31')).toBe('0099-12-31');
    expect(parseOn(undefined)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('reads only an ABSENT or single-string "on" from the query', () => {
    expect(parseOnQuery({})).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(parseOnQuery({ on: '2024-06-01' })).toBe('2024-06-01');
    expect(parseOnQuery({ on: '0001-01-01' })).toBe('0001-01-01');
    for (const query of [
      { date: '2024-06-01' },
      { as_of: '2024-06-01' },
      { 'on[x]': '2024-06-01' },
      { 'on[]': '2024-06-01' },
      { 'on.x': '2024-06-01' },
      { on: '' },
      { on: ['2024-06-01', '2024-07-01'] },
      { on: { x: '2024-06-01' } },
      { on: 20240601 },
      { on: null },
    ]) {
      expect(() => parseOnQuery(query as Record<string, unknown>)).toThrow(
        BadRequestException,
      );
    }
  });
});
