import { BadRequestException, ConflictException } from '@nestjs/common';
import type { DraftVoucher } from '../voucher/types';
import {
  assertEmptyPreviewBody,
  assertPreviewable,
  buildTaxPreview,
  PositiveIntPipe,
  TAX_PREVIEW_NOTICE,
  withTaxPreviewGuard,
} from './tax-preview';
import type { TaxPreviewSnapshot } from './tax-preview.types';

const snapshot = (
  over: Partial<TaxPreviewSnapshot> = {},
): TaxPreviewSnapshot => ({
  status: 'draft',
  voucherId: null,
  factsFingerprint: 'facts-a',
  orgCountry: 'EE',
  orgBaseCurrency: 'EUR',
  counterpartyId: 7,
  ...over,
});

const draft = (over: Partial<DraftVoucher> = {}): DraftVoucher => ({
  voucher_number: 'PENDING',
  tax_point_date: '2026-11-28',
  lines: [
    {
      account_code: 'EXPENSE_SOFTWARE',
      amount: 10000,
      currency: 'EUR',
      base_amount: 10000,
      fx_rate: 1,
      fx_rate_date: '2026-11-28',
      fx_rate_source: 'identity',
      vat_code: 'EE_INPUT_24',
      is_debit: true,
    },
    {
      account_code: 'VAT_RECEIVABLE',
      amount: 2400,
      currency: 'EUR',
      base_amount: 2400,
      fx_rate: 1,
      fx_rate_date: '2026-11-28',
      fx_rate_source: 'identity',
      vat_code: 'EE_INPUT_24',
      is_debit: true,
    },
    {
      account_code: 'AP',
      amount: 12400,
      currency: 'EUR',
      base_amount: 12400,
      fx_rate: 1,
      fx_rate_date: '2026-11-28',
      fx_rate_source: 'identity',
      vat_code: null,
      is_debit: false,
    },
  ],
  input_vat_entitlement: { numerator: 1, denominator: 1, basis: 'full' },
  bank_settlement: { bankTransactionId: 55, statementId: 4 },
  ...over,
});

describe('tax preview seam (packet 09a)', () => {
  describe('PositiveIntPipe', () => {
    it('accepts a positive integer and refuses everything else', () => {
      const pipe = new PositiveIntPipe();
      expect(pipe.transform('1')).toBe(1);
      expect(pipe.transform('42')).toBe(42);
      for (const bad of ['0', 'abc', '1.5', '-1', '', ' 1', '1e3', 'NaN']) {
        expect(() => pipe.transform(bad)).toThrow(BadRequestException);
      }
    });
  });

  describe('assertEmptyPreviewBody', () => {
    it('accepts no body or an empty object only', () => {
      expect(() => assertEmptyPreviewBody(undefined)).not.toThrow();
      expect(() => assertEmptyPreviewBody(null)).not.toThrow();
      expect(() => assertEmptyPreviewBody({})).not.toThrow();
    });

    it('refuses unknown input instead of ignoring it', () => {
      for (const body of [
        { gross_amount: 1 },
        { status: 'posted' },
        { nested: { a: 1 } },
        [],
        'facts',
        42,
      ]) {
        expect(() => assertEmptyPreviewBody(body)).toThrow(BadRequestException);
      }
    });
  });

  describe('assertPreviewable', () => {
    it('projects draft and pending only', () => {
      expect(() => assertPreviewable(snapshot(), 1)).not.toThrow();
      expect(() =>
        assertPreviewable(snapshot({ status: 'pending' }), 1),
      ).not.toThrow();
      for (const status of ['posted', 'reversed', 'cancelled']) {
        expect(() => assertPreviewable(snapshot({ status }), 1)).toThrow(
          ConflictException,
        );
      }
    });
  });

  describe('withTaxPreviewGuard', () => {
    it('returns the projection when the facts hold still', async () => {
      const out = await withTaxPreviewGuard(
        12,
        async () => snapshot(),
        async () => draft(),
      );
      expect(out.draft.lines).toHaveLength(3);
      expect(out.before.status).toBe('draft');
    });

    it('refuses a projection whose facts moved while it was computed', async () => {
      // A DELAYED projection: the row is edited "mid-flight", exactly the
      // window a real async projection opens.
      let facts = 'facts-a';
      await expect(
        withTaxPreviewGuard(
          12,
          async () => snapshot({ factsFingerprint: facts }),
          async () => {
            facts = 'facts-b';
            return draft();
          },
        ),
      ).rejects.toThrow(/changed while the projection was being computed/);
    });

    it('refuses a projection whose eligible status moved mid-flight', async () => {
      let status = 'draft';
      await expect(
        withTaxPreviewGuard(
          12,
          async () => snapshot({ status }),
          async () => {
            status = 'posted';
            return draft();
          },
        ),
      ).rejects.toThrow(ConflictException);
    });

    it('refuses when the organisation context moved mid-flight', async () => {
      let orgCountry = 'EE';
      await expect(
        withTaxPreviewGuard(
          12,
          async () => snapshot({ orgCountry }),
          async () => {
            orgCountry = 'IE';
            return draft();
          },
        ),
      ).rejects.toThrow(ConflictException);
    });

    it('never retries on its own — one moved read is a refusal', async () => {
      const read = jest.fn(async () =>
        snapshot({ factsFingerprint: `${Math.random()}` }),
      );
      await expect(
        withTaxPreviewGuard(12, read, async () => draft()),
      ).rejects.toThrow(ConflictException);
      // before + after: exactly two reads, no repeat.
      expect(read).toHaveBeenCalledTimes(2);
    });

    it('a not-found object never reaches the projection', async () => {
      const project = jest.fn(async () => draft());
      await expect(
        withTaxPreviewGuard(
          12,
          async () => {
            throw new Error('not found');
          },
          project,
        ),
      ).rejects.toThrow('not found');
      expect(project).not.toHaveBeenCalled();
    });
  });

  describe('buildTaxPreview', () => {
    it('projects without a voucher number or identity', () => {
      const out = buildTaxPreview({
        type: 'expense',
        id: 12,
        before: snapshot(),
        draft: draft(),
      });
      expect(out.status).toBe('projected');
      expect(out).not.toHaveProperty('voucher_number');
      expect(JSON.stringify(out)).not.toContain('PENDING');
      expect(out.notice).toBe(TAX_PREVIEW_NOTICE);
      expect(out.notice).toMatch(/Nothing was posted, approved, reserved/);
      expect(out.provisional).toBe(true);
      expect(out.object).toEqual({ type: 'expense', id: 12, status: 'draft' });
      expect(out.lines).toEqual(draft().lines);
      expect(out.input_vat_entitlement).toEqual({
        numerator: 1,
        denominator: 1,
        basis: 'full',
      });
    });

    it('reports only the rate facts the builder used — no invented metadata', () => {
      const out = buildTaxPreview({
        type: 'expense',
        id: 1,
        before: snapshot(),
        draft: draft(),
      });
      expect(out.fx).toEqual({
        rate: 1,
        rate_date: '2026-11-28',
        source: 'identity',
      });
      // The projection's provisionality is a top-level fact, not per-rate.
      expect(out.provisional).toBe(true);
      expect(out.fx).not.toHaveProperty('provisional');
    });

    it('states the existing no-counterparty fallback as an assumption only', () => {
      const out = buildTaxPreview({
        type: 'expense',
        id: 1,
        before: snapshot({ counterpartyId: null }),
        draft: draft(),
      });
      expect(out.assumptions).toEqual(['no_counterparty_treated_as_domestic']);
      const withCp = buildTaxPreview({
        type: 'expense',
        id: 1,
        before: snapshot(),
        draft: draft(),
      });
      expect(withCp.assumptions).toEqual([]);
    });

    it('exposes the settlement evidence but claims nothing', () => {
      const out = buildTaxPreview({
        type: 'expense',
        id: 1,
        before: snapshot(),
        draft: draft(),
      });
      expect(out.bank_settlement).toEqual({
        bank_transaction_id: 55,
        statement_id: 4,
        claimed: false,
      });
      const noLink = buildTaxPreview({
        type: 'sales_invoice',
        id: 2,
        before: snapshot(),
        draft: draft({ bank_settlement: undefined }),
      });
      expect(noLink.bank_settlement).toBeNull();
    });

    it('fingerprints the compared facts opaquely and stably', () => {
      const build = (facts: string) =>
        buildTaxPreview({
          type: 'expense',
          id: 12,
          before: snapshot({ factsFingerprint: facts }),
          draft: draft(),
        });
      const a = build('facts-a');
      const again = build('facts-a');
      const b = build('facts-b');
      expect(a.facts_fingerprint).toMatch(/^[0-9a-f]{64}$/);
      expect(again.facts_fingerprint).toBe(a.facts_fingerprint);
      expect(b.facts_fingerprint).not.toBe(a.facts_fingerprint);
      // Opaque: the underlying facts (amounts, supplier) never appear.
      expect(a.facts_fingerprint).not.toContain('facts-a');
    });
  });
});
