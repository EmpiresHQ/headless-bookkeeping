import { Test, TestingModule } from '@nestjs/testing';
import { CorrectionsService } from './corrections.service';
import { PostingService } from '../ledger/posting/posting.service';
import { StatusTransitionService } from '../ledger/status/status-transition.service';
import { VoucherRepository } from '../ledger/voucher/voucher.repository';
import { VoucherLineRepository } from '../ledger/voucher/voucher-line.repository';
import { AccountService } from '../ledger/account/account.service';
import { PeriodLockService } from '../reporting-periods/period-lock.service';
import { ExpensesService } from '../expenses/expenses.service';
import { SalesInvoicesService } from '../sales-invoices/sales-invoices.service';
import { CreditNotesService } from '../credit-notes/credit-notes.service';
import { CorrectionRequest } from './types';
import { DraftVoucher, PostedVoucher } from '../ledger/voucher/types';

describe('CorrectionsService (unit)', () => {
  let service: CorrectionsService;

  const mockPostingService = {
    postVouchersAtomic: jest.fn(),
  };

  const mockStatusTransition = {
    transition: jest.fn(),
  };

  const mockPeriodLock = {
    findLockedPeriod: jest.fn(),
    getCurrentOpenPeriod: jest.fn(),
  };

  const mockVoucherRepository = {
    getVoucherById: jest.fn(),
  };

  const mockVoucherLineRepository = {
    getLinesByVoucherId: jest.fn(),
  };

  const mockAccountService = {
    getAccountsByIds: jest.fn(),
  };

  const mockExpensesService = {
    getExpenseById: jest.fn(),
    updateDraft: jest.fn(),
    generateDraftVoucher: jest.fn(),
    previewPatchedDraft: jest.fn(),
    patchAmountsTx: jest.fn(),
  };

  const mockSalesInvoicesService = {
    getInvoiceById: jest.fn(),
    updateDraft: jest.fn(),
    generateDraftVoucher: jest.fn(),
    previewPatchedDraft: jest.fn(),
    patchAmountsTx: jest.fn(),
  };

  const mockCreditNotesService = {
    create: jest.fn(),
  };

  let creditNotesService: { create: jest.Mock };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CorrectionsService,
        { provide: PostingService, useValue: mockPostingService },
        {
          provide: StatusTransitionService,
          useValue: mockStatusTransition,
        },
        { provide: VoucherRepository, useValue: mockVoucherRepository },
        { provide: VoucherLineRepository, useValue: mockVoucherLineRepository },
        { provide: AccountService, useValue: mockAccountService },
        { provide: PeriodLockService, useValue: mockPeriodLock },
        { provide: ExpensesService, useValue: mockExpensesService },
        { provide: SalesInvoicesService, useValue: mockSalesInvoicesService },
        { provide: CreditNotesService, useValue: mockCreditNotesService },
      ],
    }).compile();

    service = module.get(CorrectionsService);
    creditNotesService = module.get(CreditNotesService);
  });

  describe('branch selection', () => {
    it('retired cosmetic kind is rejected before any read or write', async () => {
      const request = {
        kind: 'cosmetic',
        reason: 'Better scan uploaded',
      } as unknown as CorrectionRequest;

      await expect(service.correctExpense(1, request)).rejects.toThrow(/kind/i);
      expect(mockExpensesService.getExpenseById).not.toHaveBeenCalled();
      expect(mockPostingService.postVouchersAtomic).not.toHaveBeenCalled();
    });

    it('unsupported metadata kind with a document_id patch is rejected before mutation', async () => {
      const request = {
        kind: 'metadata',
        reason: 'Replace the customer-facing PDF only',
        patch: { document_id: 456 },
      };

      await expect(service.correctExpense(1, request)).rejects.toThrow(
        /kind|document_id/i,
      );
      expect(mockExpensesService.getExpenseById).not.toHaveBeenCalled();
      expect(mockPostingService.postVouchersAtomic).not.toHaveBeenCalled();
    });

    it('delegates a credit_note correction request to CreditNotesService', async () => {
      mockSalesInvoicesService.getInvoiceById.mockResolvedValue({
        id: 123,
        status: 'posted',
        voucher_id: 10,
      });

      const spy = jest
        .spyOn(creditNotesService, 'create')
        .mockResolvedValue({ id: 7 } as any);

      const res = await service.correctSalesInvoice(123, {
        kind: 'credit_note',
        reason: 'customer returned goods',
        creditNote: {
          credit_note_number: 'CN-9',
          gross_amount: 10000,
          vat_amount: 2400,
          tax_point_date: '2026-05-20',
        },
      } as any);

      expect(spy).toHaveBeenCalledWith(
        expect.objectContaining({
          credits_object_type: 'sales_invoice',
          credits_object_id: 123,
          credit_note_number: 'CN-9',
          gross_amount: 10000,
        }),
      );
      expect(res).toEqual({ outcome: 'credit_note_created', creditNoteId: 7 });
    });

    it('financial + draft → draft_edited', async () => {
      mockExpensesService.getExpenseById.mockResolvedValue({
        id: 1,
        status: 'draft',
        voucher_id: null,
      });

      const draft: DraftVoucher = {
        voucher_number: 'DRAFT-EXP-1-123',
        tax_point_date: '2026-03-15',
        lines: [],
      };
      mockExpensesService.generateDraftVoucher.mockResolvedValue(draft);

      const request: CorrectionRequest = {
        kind: 'financial',
        reason: 'Wrong amount',
        patch: { gross_amount: 15000 },
      };

      const result = await service.correctExpense(1, request);
      expect(result.outcome).toBe('draft_edited');
      expect(mockExpensesService.updateDraft).toHaveBeenCalledWith(1, {
        gross_amount: 15000,
      });
      expect(mockExpensesService.generateDraftVoucher).toHaveBeenCalledWith(1);
    });

    it('financial + pending → draft_edited', async () => {
      mockExpensesService.getExpenseById.mockResolvedValue({
        id: 1,
        status: 'pending',
        voucher_id: null,
      });

      const draft: DraftVoucher = {
        voucher_number: 'DRAFT-EXP-1-123',
        tax_point_date: '2026-03-15',
        lines: [],
      };
      mockExpensesService.generateDraftVoucher.mockResolvedValue(draft);

      const request: CorrectionRequest = {
        kind: 'financial',
        reason: 'Wrong VAT',
        patch: { vat_amount: 3000 },
      };

      const result = await service.correctExpense(1, request);
      expect(result.outcome).toBe('draft_edited');
    });

    it('financial + posted → posted_reversal_and_correction', async () => {
      mockExpensesService.getExpenseById.mockResolvedValue({
        id: 1,
        status: 'posted',
        voucher_id: 10,
      });

      mockVoucherRepository.getVoucherById.mockResolvedValue({
        id: 10,
        voucher_number: 'V-2026-001',
        tax_point_date: '2026-03-15',
        posted_at: 1710000000,
        previous_hash: 'abc',
        reverses_id: null,
        corrects_object_type: null,
        corrects_object_id: null,
        input_vat_entitlement_basis: null,
        input_vat_deduction_numerator: null,
        input_vat_deduction_denominator: null,
        reason: null,
      });

      mockVoucherLineRepository.getLinesByVoucherId.mockResolvedValue([
        {
          id: 100,
          voucher_id: 10,
          account_id: 1,
          amount: 10000,
          currency: 'EUR',
          base_amount: 10000,
          fx_rate: 1,
          vat_code: 'IE_INPUT_23',
          is_debit: true,
        },
        {
          id: 101,
          voucher_id: 10,
          account_id: 2,
          amount: 10000,
          currency: 'EUR',
          base_amount: 10000,
          fx_rate: 1,
          vat_code: null,
          is_debit: false,
        },
      ]);

      mockAccountService.getAccountsByIds.mockResolvedValue([
        {
          id: 1,
          code: 'EXPENSE_SOFTWARE',
          name: 'Software',
          type: 'expense',
          currency: null,
          parent_id: null,
          is_system: true,
        },
        {
          id: 2,
          code: 'CASH',
          name: 'Cash',
          type: 'asset',
          currency: null,
          parent_id: null,
          is_system: true,
        },
      ]);

      const reversalVoucher: PostedVoucher = {
        id: 20,
        voucher_number: 'V-2026-001-REV',
        tax_point_date: '2026-03-15',
        posted_at: 1710000001,
        previous_hash: 'def',
        reverses_id: 10,
        corrects_object_type: null,
        corrects_object_id: null,
        input_vat_entitlement_basis: null,
        input_vat_deduction_numerator: null,
        input_vat_deduction_denominator: null,
        reason: 'Wrong amount',
        lines: [],
      };

      const correctedVoucher: PostedVoucher = {
        id: 21,
        voucher_number: 'V-2026-001-COR',
        tax_point_date: '2026-03-15',
        posted_at: 1710000002,
        previous_hash: 'ghi',
        reverses_id: null,
        corrects_object_type: 'expense',
        corrects_object_id: 1,
        input_vat_entitlement_basis: null,
        input_vat_deduction_numerator: null,
        input_vat_deduction_denominator: null,
        reason: 'Wrong amount',
        lines: [],
      };

      mockPostingService.postVouchersAtomic.mockResolvedValue([
        reversalVoucher,
        correctedVoucher,
      ]);

      const correctedDraft: DraftVoucher = {
        voucher_number: 'DRAFT-EXP-1-456',
        tax_point_date: '2026-03-15',
        lines: [
          {
            account_code: 'EXPENSE_SOFTWARE',
            amount: 15000,
            currency: 'EUR',
            base_amount: 15000,
            fx_rate: 1,
            is_debit: true,
          },
          {
            account_code: 'CASH',
            amount: 15000,
            currency: 'EUR',
            base_amount: 15000,
            fx_rate: 1,
            is_debit: false,
          },
        ],
      };
      mockExpensesService.previewPatchedDraft.mockResolvedValue(correctedDraft);

      const request: CorrectionRequest = {
        kind: 'financial',
        reason: 'Wrong amount',
        patch: { gross_amount: 15000 },
      };

      const result = await service.correctExpense(1, request);
      expect(result.outcome).toBe('posted_reversal_and_correction');
      expect(result.reversalVoucherId).toBe(20);
      expect(result.correctedVoucherId).toBe(21);

      // Both vouchers are posted atomically in a single call: [reversal, corrected].
      const atomicCall = (
        mockPostingService.postVouchersAtomic.mock.calls as unknown as Array<
          [
            [
              {
                voucher_number: string;
                reverses_id?: number;
                corrects_object_type?: string;
                corrects_object_id?: number;
                reason: string;
                lines: Array<{ is_debit: boolean }>;
              },
              {
                voucher_number: string;
                corrects_object_type?: string;
                corrects_object_id?: number;
                reason: string;
              },
            ],
          ]
        >
      )[0][0];
      const [reversalArg, correctedArg] = atomicCall;

      // Verify reversal draft was built correctly
      expect(reversalArg.reverses_id).toBe(10);
      expect(reversalArg.reason).toBe('Wrong amount');
      expect(reversalArg.lines).toHaveLength(2);
      expect(reversalArg.lines[0].is_debit).toBe(false); // flipped
      expect(reversalArg.lines[1].is_debit).toBe(true); // flipped

      // Verify corrected draft
      expect(correctedArg.corrects_object_type).toBe('expense');
      expect(correctedArg.corrects_object_id).toBe(1);
      expect(correctedArg.reason).toBe('Wrong amount');

      // The patch + status flip ride inside the posting transaction via hooks
      // (exercised end-to-end in the integration spec, where the real
      // postVouchersAtomic runs them).
    });

    it('reversed status → unsupported_status', async () => {
      mockExpensesService.getExpenseById.mockResolvedValue({
        id: 1,
        status: 'reversed',
        voucher_id: 10,
      });

      const request: CorrectionRequest = {
        kind: 'financial',
        reason: 'Try again',
        patch: { gross_amount: 20000 },
      };

      const result = await service.correctExpense(1, request);
      expect(result.outcome).toBe('unsupported_status');
    });
  });

  describe('corrected voucher identified by ROLE, not position', () => {
    // Shared posted-correction fixture: a posted expense whose original voucher
    // has two mirrored lines.
    function arrangePostedExpense(): void {
      mockExpensesService.getExpenseById.mockResolvedValue({
        id: 1,
        status: 'posted',
        voucher_id: 10,
      });
      mockVoucherRepository.getVoucherById.mockResolvedValue({
        id: 10,
        voucher_number: 'V-2026-001',
        tax_point_date: '2026-03-15',
        posted_at: 1710000000,
        previous_hash: 'abc',
        reverses_id: null,
        corrects_object_type: null,
        corrects_object_id: null,
        input_vat_entitlement_basis: null,
        input_vat_deduction_numerator: null,
        input_vat_deduction_denominator: null,
        reason: null,
      });
      mockVoucherLineRepository.getLinesByVoucherId.mockResolvedValue([
        {
          id: 100,
          voucher_id: 10,
          account_id: 1,
          amount: 10000,
          currency: 'EUR',
          base_amount: 10000,
          fx_rate: 1,
          vat_code: 'IE_INPUT_23',
          is_debit: true,
        },
        {
          id: 101,
          voucher_id: 10,
          account_id: 2,
          amount: 10000,
          currency: 'EUR',
          base_amount: 10000,
          fx_rate: 1,
          vat_code: null,
          is_debit: false,
        },
      ]);
      mockAccountService.getAccountsByIds.mockResolvedValue([
        { id: 1, code: 'EXPENSE_SOFTWARE', currency: null },
        { id: 2, code: 'CASH', currency: null },
      ]);
      mockPeriodLock.findLockedPeriod.mockResolvedValue(null);
      mockExpensesService.previewPatchedDraft.mockResolvedValue({
        voucher_number: 'DRAFT',
        tax_point_date: '2026-03-15',
        lines: [],
      });
    }

    it('re-points the object at the CORRECTED voucher even when the posted pair is returned in swapped (corrected-first) order', async () => {
      arrangePostedExpense();

      // The REVERSAL carries reverses_id; the CORRECTED carries corrects_object_id.
      const reversalVoucher: PostedVoucher = {
        id: 20,
        voucher_number: 'V-2026-001-REV',
        tax_point_date: '2026-03-15',
        posted_at: 1710000001,
        previous_hash: 'def',
        reverses_id: 10,
        corrects_object_type: null,
        corrects_object_id: null,
        input_vat_entitlement_basis: null,
        input_vat_deduction_numerator: null,
        input_vat_deduction_denominator: null,
        reason: 'Wrong amount',
        lines: [],
      };
      const correctedVoucher: PostedVoucher = {
        id: 21,
        voucher_number: 'V-2026-001-COR',
        tax_point_date: '2026-03-15',
        posted_at: 1710000002,
        previous_hash: 'ghi',
        reverses_id: null,
        corrects_object_type: 'expense',
        corrects_object_id: 1,
        input_vat_entitlement_basis: null,
        input_vat_deduction_numerator: null,
        input_vat_deduction_denominator: null,
        reason: 'Wrong amount',
        lines: [],
      };

      // Posting returns the pair SWAPPED: corrected first, reversal second. A
      // positional `posted[1]` would now re-point the object at the REVERSAL
      // (id 20). Role-based resolution must still pick the corrected (id 21).
      const swapped = [correctedVoucher, reversalVoucher];
      // The correction also CARRIES OVER the object's settlements from the
      // superseded voucher to the corrected one (issue #202), so the fake
      // transaction records those sub-ledger updates instead of ignoring them.
      const carriedOver: { table: string; set: unknown; where: unknown }[] = [];
      const fakeTrx = {
        updateTable: (table: string) => ({
          set: (values: unknown) => ({
            where: (_column: string, _op: string, value: unknown) => {
              const step = {
                where: () => step,
                execute: () => {
                  carriedOver.push({ table, set: values, where: value });
                  return Promise.resolve([]);
                },
              };
              return step;
            },
          }),
        }),
      } as unknown;
      mockPostingService.postVouchersAtomic.mockImplementation(
        async (
          _drafts: unknown,
          hooks: {
            beforePost?: (trx: unknown) => Promise<void>;
            afterPost?: (
              trx: unknown,
              posted: PostedVoucher[],
            ) => Promise<void>;
          },
        ) => {
          if (hooks.beforePost) await hooks.beforePost(fakeTrx);
          if (hooks.afterPost) await hooks.afterPost(fakeTrx, swapped);
          return swapped;
        },
      );

      const result = await service.correctExpense(1, {
        kind: 'financial',
        reason: 'Wrong amount',
        patch: { gross_amount: 15000 },
      });

      expect(result.outcome).toBe('posted_reversal_and_correction');
      // Result fields resolved by role, not position.
      expect(result.reversalVoucherId).toBe(20);
      expect(result.correctedVoucherId).toBe(21);

      // Both sub-ledger settlement records move from the superseded voucher
      // (10) to the corrected one (21) — no posted voucher is touched.
      expect(carriedOver).toEqual([
        {
          table: 'reconciliation_match',
          set: { voucher_id: 21 },
          where: 10,
        },
        {
          table: 'prepayment_allocation',
          set: { invoice_voucher_id: 21 },
          where: 10,
        },
      ]);

      // The status flip re-points the object at the CORRECTED voucher (21),
      // NOT at posted[1] (which is the reversal, 20, in this swapped pair).
      expect(mockStatusTransition.transition).toHaveBeenCalledTimes(1);
      const transitionCall = mockStatusTransition.transition.mock
        .calls[0] as unknown as [
        unknown,
        string,
        number,
        string,
        string,
        { extras: { voucher_id: number } },
      ];
      expect(transitionCall[1]).toBe('expense');
      expect(transitionCall[2]).toBe(1);
      expect(transitionCall[3]).toBe('posted');
      expect(transitionCall[4]).toBe('reversed');
      expect(transitionCall[5].extras.voucher_id).toBe(21);
    });

    it('rejects correcting a correction: a posted object whose live voucher is itself a reversal/correction artifact', async () => {
      mockExpensesService.getExpenseById.mockResolvedValue({
        id: 1,
        status: 'posted',
        voucher_id: 10,
      });
      // The live voucher is itself a corrected voucher (carries corrects_object).
      mockVoucherRepository.getVoucherById.mockResolvedValue({
        id: 10,
        voucher_number: 'V-2026-001-COR',
        tax_point_date: '2026-03-15',
        posted_at: 1710000000,
        previous_hash: 'abc',
        reverses_id: null,
        corrects_object_type: 'expense',
        corrects_object_id: 1,
        input_vat_entitlement_basis: null,
        input_vat_deduction_numerator: null,
        input_vat_deduction_denominator: null,
        reason: 'Earlier correction',
      });

      await expect(
        service.correctExpense(1, {
          kind: 'financial',
          reason: 'Correct the correction',
          patch: { gross_amount: 20000 },
        }),
      ).rejects.toThrow(/reversal\/correction and cannot be corrected again/i);

      expect(mockPostingService.postVouchersAtomic).not.toHaveBeenCalled();
    });
  });
  describe('financial correction with NO object patch', () => {
    const originalLines = [
      {
        id: 100,
        voucher_id: 10,
        account_id: 1,
        amount: 10000,
        currency: 'EUR',
        base_amount: 10000,
        fx_rate: 1,
        fx_rate_date: null,
        fx_rate_source: null,
        vat_code: 'EE_INPUT_24',
        is_debit: true,
      },
      {
        id: 101,
        voucher_id: 10,
        account_id: 2,
        amount: 10000,
        currency: 'EUR',
        base_amount: 10000,
        fx_rate: 1,
        fx_rate_date: null,
        fx_rate_source: null,
        vat_code: null,
        is_debit: false,
      },
    ];

    function arrangePostedExpense(
      originalVatDecision: string | null,
      correctedVatDecision: unknown,
    ): void {
      mockExpensesService.getExpenseById.mockResolvedValue({
        id: 1,
        status: 'posted',
        voucher_id: 10,
      });
      mockVoucherRepository.getVoucherById.mockResolvedValue({
        id: 10,
        voucher_number: 'V-2026-001',
        tax_point_date: '2026-03-15',
        posted_at: 1710000000,
        previous_hash: 'abc',
        reverses_id: null,
        corrects_object_type: null,
        corrects_object_id: null,
        vat_decision: originalVatDecision,
        input_vat_entitlement_basis: null,
        input_vat_deduction_numerator: null,
        input_vat_deduction_denominator: null,
        reason: null,
      });
      mockVoucherLineRepository.getLinesByVoucherId.mockResolvedValue(
        originalLines,
      );
      mockAccountService.getAccountsByIds.mockResolvedValue([
        { id: 1, code: 'EXPENSE_SOFTWARE' },
        { id: 2, code: 'AP' },
      ]);
      mockPeriodLock.findLockedPeriod.mockResolvedValue(null);
      mockExpensesService.previewPatchedDraft.mockResolvedValue({
        tax_point_date: '2026-03-15',
        vat_decision: correctedVatDecision,
        lines: originalLines.map((line) => ({
          account_code: line.account_id === 1 ? 'EXPENSE_SOFTWARE' : 'AP',
          amount: line.amount,
          currency: line.currency,
          base_amount: line.base_amount,
          fx_rate: line.fx_rate,
          vat_code: line.vat_code,
          is_debit: line.is_debit,
        })),
      } as DraftVoucher);
    }

    it('rejects an identical freshly generated projection before posting', async () => {
      arrangePostedExpense(null, undefined);

      await expect(
        service.correctExpense(1, {
          kind: 'financial',
          reason: 'nothing actually changed',
        }),
      ).rejects.toThrow(/produces no change/i);
      expect(mockPostingService.postVouchersAtomic).not.toHaveBeenCalled();
    });

    it('rejects a decision that differs only by JSON key order', async () => {
      arrangePostedExpense(JSON.stringify({ b: 2, a: 1 }), { a: 1, b: 2 });

      await expect(
        service.correctExpense(1, {
          kind: 'financial',
          reason: 'key order is not a correction',
        }),
      ).rejects.toThrow(/produces no change/i);
      expect(mockPostingService.postVouchersAtomic).not.toHaveBeenCalled();
    });
  });
});
