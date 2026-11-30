import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import { Kysely } from 'kysely';
import { Database } from '../database/types';
import { PostingService } from '../ledger/posting/posting.service';
import { StatusTransitionService } from '../ledger/status/status-transition.service';
import { VoucherRepository } from '../ledger/voucher/voucher.repository';
import { VoucherLineRepository } from '../ledger/voucher/voucher-line.repository';
import { AccountService } from '../ledger/account/account.service';
import { PeriodLockService } from '../reporting-periods/period-lock.service';
import { ExpensesService } from '../expenses/expenses.service';
import { SalesInvoicesService } from '../sales-invoices/sales-invoices.service';
import { CreditNotesService } from '../credit-notes/credit-notes.service';
import {
  DraftVoucher,
  DraftVoucherLine,
  PostedVoucher,
  Voucher,
  VoucherLine,
} from '../ledger/voucher/types';
import {
  CorrectionResult,
  expenseCorrectionRequestSchema,
  salesInvoiceCorrectionRequestSchema,
  type FinancialPatch,
  type ValidatedCorrectionRequest,
} from './types';
import { CorrectionParams } from './types/correction-params.type';
import type { Expense } from '../expenses/types';
import type { SalesInvoice } from '../sales-invoices/types';

/**
 * The effective reporting target for a posted correction: the tax-point date
 * the reversal + corrected vouchers will carry, plus whether that date was
 * REDIRECTED out of a locked period into the current open one (ADR-0009).
 */
interface CorrectionTarget {
  taxPointDate: string;
  redirected: boolean;
  redirectedToPeriodId?: number;
}

/**
 * The reversal + correction Voucher pair, identified by ROLE rather than by
 * array position. {@link CorrectionsService.postReversalAndCorrection} returns
 * this so the caller never reaches for `posted[1]` — the corrected voucher is
 * named, so it cannot be confused with the reversal.
 */
interface ReversalAndCorrection {
  reversal: PostedVoucher;
  corrected: PostedVoucher;
}

/**
 * CorrectionsService — the DEEP module whose interface is "correct a posted
 * object" ({@link correctExpense} / {@link correctSalesInvoice}, both reducing
 * to {@link correctBusinessObject}). Behind that small surface live the moving
 * parts a caller must NOT have to know about:
 *
 *  1. The reversal + repost as a semantically-NAMED pair
 *     ({@link postReversalAndCorrection} → `{ reversal, corrected }`). The
 *     corrected voucher is identified by role, never by `posted[1]`.
 *  2. Locked-period REDIRECTION (ADR-0009): {@link resolveCorrectionTarget}
 *     re-dates both vouchers into the current open period when the original's
 *     tax-point date sits in a locked Reporting period, carrying the
 *     reverses / corrects_object references back.
 *  3. The reversed-marking (`posted → reversed` + `voucher_id`) through the
 *     {@link StatusTransitionService} seam, keyed to the `corrected` role.
 *  4. An explicit CORRECT-A-CORRECTION policy: an object whose live Voucher is
 *     itself a reversal or correction (or whose status is the terminal
 *     `reversed`) is REJECTED — a correction is reversed exactly once; a
 *     further change starts from the corrected object, not by re-correcting the
 *     already-superseded one (ADR-0006: `reversed` is terminal).
 */
@Injectable()
export class CorrectionsService {
  constructor(
    private readonly postingService: PostingService,
    private readonly statusTransition: StatusTransitionService,
    private readonly voucherRepository: VoucherRepository,
    private readonly voucherLineRepository: VoucherLineRepository,
    private readonly accountService: AccountService,
    private readonly periodLock: PeriodLockService,
    private readonly expensesService: ExpensesService,
    private readonly salesInvoicesService: SalesInvoicesService,
    private readonly creditNotes: CreditNotesService,
  ) {}

  /**
   * Correct an expense. `request` is deliberately `unknown`: the HTTP DTO is
   * not the only caller, so the service re-validates the exact same strict
   * schema here. Nothing is read for mutation and no voucher is built until
   * the request has passed this boundary.
   */
  async correctExpense(
    id: number,
    request: unknown,
  ): Promise<CorrectionResult> {
    const parsed = this.parseRequest(expenseCorrectionRequestSchema, request);
    const expense = await this.expensesService.getExpenseById(id);
    return this.correctBusinessObject({
      objectType: 'expense',
      objectId: id,
      status: expense.status,
      voucherId: expense.voucher_id,
      request: parsed,
      assertPatchEffective: (patch) =>
        this.assertFinancialPatchEffective(patch, expense),
      updateDraft: (patch) => this.expensesService.updateDraft(id, patch),
      generateDraftVoucher: () => this.expensesService.generateDraftVoucher(id),
      previewPatchedDraft: (patch) =>
        this.expensesService.previewPatchedDraft(id, patch),
      patchAmountsTx: (trx, patch) =>
        this.expensesService.patchAmountsTx(trx, id, patch),
    });
  }

  /** Correct a sales invoice. See {@link correctExpense} for the boundary. */
  async correctSalesInvoice(
    id: number,
    request: unknown,
  ): Promise<CorrectionResult> {
    const parsed = this.parseRequest(
      salesInvoiceCorrectionRequestSchema,
      request,
    );
    const invoice = await this.salesInvoicesService.getInvoiceById(id);
    return this.correctBusinessObject({
      objectType: 'sales_invoice',
      objectId: id,
      status: invoice.status,
      voucherId: invoice.voucher_id,
      request: parsed,
      assertPatchEffective: (patch) =>
        this.assertFinancialPatchEffective(patch, invoice),
      updateDraft: (patch) => this.salesInvoicesService.updateDraft(id, patch),
      generateDraftVoucher: () =>
        this.salesInvoicesService.generateDraftVoucher(id),
      previewPatchedDraft: (patch) =>
        this.salesInvoicesService.previewPatchedDraft(id, patch),
      patchAmountsTx: (trx, patch) =>
        this.salesInvoicesService.patchAmountsTx(trx, id, patch),
    });
  }

  /**
   * Fail-closed runtime validation shared by every caller. A Zod failure is a
   * 400 before anything is loaded or written; a caller that bypasses the HTTP
   * pipe cannot smuggle in an unsupported kind or an unknown field.
   */
  private parseRequest(
    schema:
      | typeof expenseCorrectionRequestSchema
      | typeof salesInvoiceCorrectionRequestSchema,
    request: unknown,
  ): ValidatedCorrectionRequest {
    const parsed = schema.safeParse(request);
    if (parsed.success) return parsed.data;
    const message = parsed.error.issues
      .map((issue) =>
        issue.path.length
          ? `${issue.path.join('.')}: ${issue.message}`
          : issue.message,
      )
      .join('; ');
    throw new BadRequestException(message || 'Invalid correction request');
  }

  /**
   * Reject a financial correction whose supplied fields all equal the object's
   * current facts. It would mint a reversal and a replacement for no change,
   * so it is refused BEFORE the mutation — never accepted as a no-op.
   */
  private assertFinancialPatchEffective(
    patch: FinancialPatch,
    object: Expense | SalesInvoice,
  ): void {
    const current: Record<string, unknown> = object as unknown as Record<
      string,
      unknown
    >;
    const changed = Object.entries(patch).some(
      ([key, value]) => !deepEqual(current[key], value),
    );
    if (!changed) {
      throw new BadRequestException(
        'The financial patch does not change any financial fact — ' +
          'nothing would be corrected, so no reversal or replacement was created. ' +
          'Change at least one amount or financial fact, or request a reversal.',
      );
    }
  }

  private async correctBusinessObject(
    params: CorrectionParams,
  ): Promise<CorrectionResult> {
    const { request, status, voucherId } = params;

    // 1. Credit note — delegate to CreditNotesService. The strict DTO already
    // guarantees the payload is present and well-shaped.
    if (request.kind === 'credit_note') {
      const creditNote = request.creditNote;
      if (!creditNote) {
        // Unreachable through either the DTO or parseRequest, but the service
        // stays fail-closed for any future caller.
        throw new BadRequestException(
          'A credit_note correction requires a creditNote payload',
        );
      }
      const cn = await this.creditNotes.create({
        credits_object_type: params.objectType,
        credits_object_id: params.objectId,
        ...creditNote,
      });
      return { outcome: 'credit_note_created', creditNoteId: cn.id };
    }

    // 2. Reversal-only — undo a posting with no replacement. Only a posted
    // object can be reversed: a draft has no voucher to undo (delete it), and
    // an already-`reversed` object falls through to `unsupported_status` below,
    // which is what keeps this idempotent.
    if (request.kind === 'reversal') {
      if (status === 'posted' && voucherId !== null) {
        return this.reversePostedObject(params, voucherId);
      }
      return { outcome: 'unsupported_status' };
    }

    // 2. Financial. A supplied patch must change at least one object fact; a
    // no-patch request is considered only for a posted object (below), where
    // the fresh financial/VAT projection must differ from the original.
    // A corrected object is terminal (ADR-0006). Every further financial
    // request — even one that repeats the same patch values now stored on the
    // object — returns the documented `unsupported_status` outcome and writes
    // nothing. This check deliberately precedes the no-op-patch refusal so a
    // retry keeps its historical contract.
    if (status === 'reversed') {
      return { outcome: 'unsupported_status' };
    }

    const patch = request.patch;
    if (patch) {
      // A supplied patch must change at least one object fact.
      params.assertPatchEffective(patch);
    } else if (status === 'draft' || status === 'pending') {
      // No posted projection exists to re-derive, so an empty financial
      // correction on a draft changes nothing.
      throw new BadRequestException(
        'A financial correction of a draft requires a patch — nothing would change.',
      );
    }

    // 3. Financial + draft/pending
    if (status === 'draft' || status === 'pending') {
      // The branch above guarantees `patch` here.
      await params.updateDraft(patch as FinancialPatch);
      const draft = await params.generateDraftVoucher();
      return { outcome: 'draft_edited', draftVoucher: draft };
    }

    // 4. Financial + posted
    if (status === 'posted' && voucherId !== null) {
      return this.correctPostedObject(params, voucherId);
    }

    // 5. Correct-a-correction policy (ADR-0006): a corrected object is left in
    // the terminal `reversed` state, re-pointed at its corrected Voucher. It is
    // NOT re-correctable — `reversed` has no outgoing transition. A second
    // correction request therefore lands here, and we reject it EXPLICITLY
    // rather than silently no-op-ing, so the caller gets a clear signal.
    return { outcome: 'unsupported_status' };
  }

  /**
   * Reversal-only: post the mirrored reversal of a posted Voucher and leave the
   * object terminal, WITHOUT minting a replacement. The object keeps pointing
   * at its original Voucher — unlike a `financial` correction, there is no
   * corrected voucher to re-point it at, and rewriting `voucher_id` to the
   * reversal would misread as "this expense produced the reversal".
   */
  private async reversePostedObject(
    params: CorrectionParams,
    voucherId: number,
  ): Promise<CorrectionResult> {
    const originalVoucher =
      await this.voucherRepository.getVoucherById(voucherId);
    if (!originalVoucher) {
      throw new NotFoundException(`Voucher ${voucherId} not found`);
    }

    // Same guard as the correction path: never stack a reversal on a reversal.
    if (this.isCorrectionArtifact(originalVoucher)) {
      throw new ConflictException(
        `Voucher ${voucherId} is itself a reversal/correction and cannot be reversed again`,
      );
    }

    const originalLines =
      await this.voucherLineRepository.getLinesByVoucherId(voucherId);
    const target = await this.resolveCorrectionTarget(originalVoucher);

    const reversalDraft = await this.buildReversalDraft(
      originalVoucher,
      target.taxPointDate,
      originalLines,
      params.request.reason,
    );

    const [reversal] = await this.postingService.postVouchersAtomic(
      [reversalDraft],
      {
        afterPost: (trx) =>
          this.statusTransition.transition(
            trx,
            params.objectType,
            params.objectId,
            'posted',
            'reversed',
          ),
      },
    );

    return {
      outcome: 'posted_reversal',
      reversalVoucherId: reversal.id,
      redirected: target.redirected,
      redirectedToPeriodId: target.redirectedToPeriodId,
    };
  }

  /**
   * The "correct a posted object" core: reverse the original Voucher and post
   * its corrected replacement as a single atomic unit, flipping the object to
   * `reversed` and re-pointing it at the corrected Voucher.
   */
  private async correctPostedObject(
    params: CorrectionParams,
    voucherId: number,
  ): Promise<CorrectionResult> {
    const { request } = params;

    const originalVoucher =
      await this.voucherRepository.getVoucherById(voucherId);
    if (!originalVoucher) {
      throw new NotFoundException(`Voucher ${voucherId} not found`);
    }

    // Correct-a-correction policy (ADR-0006), defensive arm: a `posted` object
    // should never point at a reversal/correction Voucher (that pairing leaves
    // the object `reversed`). If it somehow does, refuse rather than stack a
    // correction on a correction.
    if (this.isCorrectionArtifact(originalVoucher)) {
      throw new ConflictException(
        `Voucher ${voucherId} is itself a reversal/correction and cannot be corrected again`,
      );
    }

    const originalLines =
      await this.voucherLineRepository.getLinesByVoucherId(voucherId);

    const target = await this.resolveCorrectionTarget(originalVoucher);

    // Build the reversal (mirror lines) and the corrected voucher as a named
    // pair, both dated into the effective (possibly redirected) period and
    // carrying the reverses / corrects_object references back to the original.
    const reversalDraft = await this.buildReversalDraft(
      originalVoucher,
      target.taxPointDate,
      originalLines,
      request.reason,
    );

    // The corrected voucher is built from the patched-in-memory object WITHOUT
    // persisting the patch yet — all reads happen up front (the better-sqlite3
    // single connection forbids this.db reads inside the open transaction).
    const correctedDraft = await params.previewPatchedDraft(
      request.patch ?? {},
    );

    // A financial request with NO object patch is allowed only when the fresh
    // financial/VAT projection genuinely differs from the posted original
    // (legacy acquisition origin resolved, input-VAT entitlement changed). If
    // it projects to the same voucher, it is the empty correction that must be
    // rejected BEFORE any reversal/replacement mutation.
    if (request.patch === undefined) {
      const appears = await this.projectionDiffers(
        correctedDraft,
        originalVoucher,
        originalLines,
      );
      if (!appears) {
        throw new BadRequestException(
          'The financial correction produces no change — the freshly generated ' +
            'projection matches the posted voucher. Supply a financial patch or ' +
            'correct the facts it is derived from.',
        );
      }
    }

    correctedDraft.voucher_number = `${originalVoucher.voucher_number}-COR`;
    correctedDraft.tax_point_date = target.taxPointDate;
    correctedDraft.corrects_object_type = params.objectType;
    correctedDraft.corrects_object_id = params.objectId;
    correctedDraft.reason = request.reason;

    const { reversal, corrected } = await this.postReversalAndCorrection(
      { reversal: reversalDraft, corrected: correctedDraft },
      params,
    );

    return {
      outcome: 'posted_reversal_and_correction',
      reversalVoucherId: reversal.id,
      correctedVoucherId: corrected.id,
      redirected: target.redirected,
      redirectedToPeriodId: target.redirectedToPeriodId,
    };
  }

  /**
   * True iff the Voucher is itself a correction artifact — a reversal
   * (`reverses_id`) or a corrected voucher (`corrects_object_*`). Used by the
   * correct-a-correction policy.
   */
  private isCorrectionArtifact(voucher: Voucher): boolean {
    return voucher.reverses_id !== null || voucher.corrects_object_id !== null;
  }

  /**
   * Resolve which Reporting period the correction lands in (ADR-0009). If the
   * original Voucher's tax-point date is in a LOCKED period, the correction may
   * not touch it: both the reversal and corrected vouchers are REDIRECTED into
   * the current open period (re-dated to its start), and the VAT effect
   * surfaces in that period's return. Otherwise the original date stands.
   */
  private async resolveCorrectionTarget(
    originalVoucher: Voucher,
  ): Promise<CorrectionTarget> {
    const lockedPeriod = await this.periodLock.findLockedPeriod(
      originalVoucher.tax_point_date,
    );
    if (!lockedPeriod) {
      return {
        taxPointDate: originalVoucher.tax_point_date,
        redirected: false,
      };
    }

    const openPeriod = await this.periodLock.getCurrentOpenPeriod();
    if (!openPeriod) {
      throw new ConflictException(
        `Cannot correct a voucher in locked period ${lockedPeriod.name}: no open period to receive the correction`,
      );
    }

    return {
      taxPointDate: openPeriod.start_date,
      redirected: true,
      redirectedToPeriodId: openPeriod.id,
    };
  }

  /**
   * Post the reversal + corrected Voucher as one atomic unit and flip the
   * object to `reversed`, re-pointed at the CORRECTED voucher. The whole thing
   * is one transaction (all or nothing): the amount patch, both voucher
   * inserts, and the status flip.
   *
   * The corrected voucher is identified by ROLE — the helper threads the
   * `corrected` draft through and returns the matching posted voucher by name,
   * so the reversed-marking re-points the object at `corrected.id` without any
   * positional `posted[1]` indexing (a swapped order would be a type/role
   * mismatch, not a silent wrong-voucher pointer).
   */
  private async postReversalAndCorrection(
    drafts: { reversal: DraftVoucher; corrected: DraftVoucher },
    params: CorrectionParams,
  ): Promise<ReversalAndCorrection> {
    const { request } = params;

    // Fixed order: reversal first (nets the original), corrected second. We
    // keep the order local to this helper and re-derive the roles from the
    // returned vouchers by their back-references, so no caller depends on it.
    const posted = await this.postingService.postVouchersAtomic(
      [drafts.reversal, drafts.corrected],
      {
        beforePost: async (trx) => {
          if (request.patch) {
            await params.patchAmountsTx(trx, request.patch);
          }
        },
        // Flip the object posted → reversed and re-point it at the CORRECTED
        // voucher, through the single status-transition seam (ADR-0006). The
        // corrected voucher is resolved by role (its corrects_object back-ref),
        // not by array index — see resolveRoles.
        afterPost: (trx, postedVouchers) =>
          this.markReversed(trx, params, this.resolveRoles(postedVouchers)),
      },
    );

    return this.resolveRoles(posted);
  }

  /**
   * Identify the reversal and corrected vouchers from a posted pair by ROLE,
   * not by position: the reversal carries `reverses_id`, the corrected carries
   * `corrects_object_id`. This is the seam that kills the `posted[1]` magic
   * index — swap the two and this still picks the right one (and throws if the
   * roles aren't both present).
   */
  private resolveRoles(posted: PostedVoucher[]): ReversalAndCorrection {
    const reversal = posted.find((v) => v.reverses_id !== null);
    const corrected = posted.find((v) => v.corrects_object_id !== null);
    if (!reversal || !corrected) {
      throw new Error(
        'Correction post did not yield a reversal + corrected voucher pair',
      );
    }
    return { reversal, corrected };
  }

  /**
   * Flip the object posted → reversed and re-point it at the CORRECTED voucher,
   * through the StatusTransitionService seam (ADR-0006). The seam co-writes
   * voucher_id with the status flip and rejects an illegal transition.
   */
  private async markReversed(
    trx: Kysely<Database>,
    params: CorrectionParams,
    roles: ReversalAndCorrection,
  ): Promise<void> {
    await this.statusTransition.transition(
      trx,
      params.objectType,
      params.objectId,
      'posted',
      'reversed',
      { extras: { voucher_id: roles.corrected.id } },
    );
    await this.carryOverSettlements(
      trx,
      roles.reversal.reverses_id,
      roles.corrected.id,
    );
  }

  /**
   * Move the object's recorded SETTLEMENTS from the superseded Voucher onto its
   * corrected replacement, inside the correction's own transaction (issue #202).
   *
   * A correction restates an obligation; it does not un-receive the money
   * already taken against it. The cash matched, and the advance allocated, to
   * the original Voucher still settle the SAME object — whose open item now
   * lives on the corrected Voucher. Leaving them behind would re-open the
   * restated invoice at its full new amount (the payment would have to be
   * collected twice) and would strand the records on a Voucher no business
   * object points at any more, where even the counterparty behind them can no
   * longer be resolved.
   *
   * Only SETTLED money moves: `active` matches and prepayment allocations. A
   * still-`draft` match is deliberately LEFT on the superseded Voucher — it is
   * an unapproved proposal computed against the pre-correction amount, and the
   * restatement is exactly the moment a human should re-decide it. Left there
   * it can never be activated (that Voucher's outstanding is zero once it is
   * reversed), so the approver gets an explicit refusal instead of a silently
   * re-aimed settlement.
   *
   * Only the OPERATIONAL sub-ledger records move: `reconciliation_match` and
   * `prepayment_allocation`. No posted Voucher is touched — the original, its
   * reversal and the correction all stand exactly as posted (ADR-0006 /
   * ADR-0013). **Credit note**s need no move at all: they name the business
   * object, so they follow it to the corrected Voucher on their own.
   */
  private async carryOverSettlements(
    trx: Kysely<Database>,
    originalVoucherId: number | null,
    correctedVoucherId: number,
  ): Promise<void> {
    if (originalVoucherId === null) return;

    await trx
      .updateTable('reconciliation_match')
      .set({ voucher_id: correctedVoucherId })
      .where('voucher_id', '=', originalVoucherId)
      .where('status', '=', 'active')
      .execute();

    await trx
      .updateTable('prepayment_allocation')
      .set({ invoice_voucher_id: correctedVoucherId })
      .where('invoice_voucher_id', '=', originalVoucherId)
      .execute();
  }

  /**
   * True iff a freshly generated corrected draft differs from the posted
   * voucher in any financial/VAT projection fact. Used only for a financial
   * correction with NO object patch: such a request is legitimate when an
   * external fact changed the projection (supplier acquisition origin, the
   * organisation's input-VAT entitlement), and is an empty correction when it
   * reproduces the same entry.
   */
  private async projectionDiffers(
    corrected: DraftVoucher,
    original: Voucher,
    originalLines: VoucherLine[],
  ): Promise<boolean> {
    if (corrected.tax_point_date !== original.tax_point_date) return true;

    // Compare PARSED values with structural equality. Two VAT decisions whose
    // JSON keys were merely written in a different order are the same decision;
    // letting key order authorize an otherwise empty correction would be a
    // correctness hole.
    const originalDecision = original.vat_decision
      ? (JSON.parse(original.vat_decision) as unknown)
      : null;
    if (!deepEqual(corrected.vat_decision ?? null, originalDecision))
      return true;

    const draftEntitlement = corrected.input_vat_entitlement ?? null;
    const originalEntitlement =
      original.input_vat_deduction_numerator !== null &&
      original.input_vat_deduction_denominator !== null &&
      original.input_vat_entitlement_basis !== null
        ? {
            numerator: original.input_vat_deduction_numerator,
            denominator: original.input_vat_deduction_denominator,
            basis: original.input_vat_entitlement_basis,
          }
        : null;
    if (!deepEqual(draftEntitlement, originalEntitlement)) {
      return true;
    }

    const accountIds = [...new Set(originalLines.map((l) => l.account_id))];
    const accounts = await this.accountService.getAccountsByIds(accountIds);
    const codeById = new Map(accounts.map((a) => [a.id, a.code]));
    const originalSignature = originalLines
      .map((l) =>
        this.lineSignature({
          ...l,
          account_code: codeById.get(l.account_id) ?? '',
        }),
      )
      .sort();
    const correctedSignature = corrected.lines
      .map((l) => this.lineSignature(l))
      .sort();
    return (
      JSON.stringify(originalSignature) !== JSON.stringify(correctedSignature)
    );
  }

  private lineSignature(line: {
    account_code: string;
    amount: number;
    currency: string;
    base_amount: number;
    fx_rate: number;
    vat_code?: string | null;
    is_debit: boolean;
  }): string {
    return JSON.stringify([
      line.account_code,
      line.amount,
      line.currency,
      line.base_amount,
      line.fx_rate,
      line.vat_code ?? null,
      line.is_debit,
    ]);
  }

  private async buildReversalDraft(
    original: Voucher,
    taxPointDate: string,
    originalLines: VoucherLine[],
    reason: string,
  ): Promise<DraftVoucher> {
    const originalVoucherNumber = original.voucher_number;
    const accountIds = [...new Set(originalLines.map((l) => l.account_id))];
    const accounts = await this.accountService.getAccountsByIds(accountIds);
    const byId = new Map(accounts.map((a) => [a.id, a]));

    const lines: DraftVoucherLine[] = originalLines.map((l) => {
      const account = byId.get(l.account_id);
      if (!account) {
        throw new Error(`Account ${l.account_id} not found`);
      }
      return {
        account_code: account.code,
        amount: l.amount,
        currency: l.currency,
        base_amount: l.base_amount,
        fx_rate: l.fx_rate,
        // The rate's provenance mirrors the line being credited/reversed
        // (issue #203): the same evidence explains both, and a pre-#203 line's
        // NULL provenance is carried through rather than invented.
        fx_rate_date: l.fx_rate_date,
        fx_rate_source: l.fx_rate_source,
        vat_code: l.vat_code,
        is_debit: !l.is_debit,
      };
    });

    return {
      voucher_number: `${originalVoucherNumber}-REV`,
      tax_point_date: taxPointDate,
      lines,
      reverses_id: original.id,
      reason,
      // COPIED from the original, never re-resolved (issue #211). A reversal
      // takes back exactly what was posted; if the organisation's entitlement
      // has changed since, that change belongs to the replacement entry, not to
      // the undoing of the old one.
      vat_decision: original.vat_decision
        ? JSON.parse(original.vat_decision)
        : undefined,
      input_vat_entitlement:
        original.input_vat_deduction_numerator !== null &&
        original.input_vat_deduction_denominator !== null &&
        original.input_vat_entitlement_basis !== null
          ? {
              numerator: original.input_vat_deduction_numerator,
              denominator: original.input_vat_deduction_denominator,
              basis: original.input_vat_entitlement_basis,
            }
          : null,
    };
  }
}

/**
 * Structural equality for the patch-vs-current check. Object key order from a
 * JSON column must never decide whether two VAT-fact objects are "the same".
 */
function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a == null || b == null) return a == null && b == null;
  if (typeof a !== typeof b) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    return a.every((value, index) => deepEqual(value, b[index]));
  }
  if (typeof a === 'object' && typeof b === 'object') {
    const aObj = a as Record<string, unknown>;
    const bObj = b as Record<string, unknown>;
    const aKeys = Object.keys(aObj).sort();
    const bKeys = Object.keys(bObj).sort();
    if (aKeys.length !== bKeys.length) return false;
    return aKeys.every(
      (key, index) => key === bKeys[index] && deepEqual(aObj[key], bObj[key]),
    );
  }
  return false;
}
