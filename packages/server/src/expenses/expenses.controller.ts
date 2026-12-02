import {
  Controller,
  Get,
  Post,
  Delete,
  Patch,
  Param,
  Body,
  ParseIntPipe,
  Query,
  Headers,
  HttpCode,
} from '@nestjs/common';
import {
  ApiQuery,
  ApiHeader,
  ApiTags,
  ApiOperation,
  ApiParam,
  ApiOkResponse,
} from '@nestjs/swagger';
import { ExpensesService } from './expenses.service';
import { PostingPipelineService } from '../ledger/pipeline/posting-pipeline.service';
import { FixedAssetRegistrarService } from '../fixed-assets/fixed-asset-registrar.service';
import {
  CreateExpenseDto,
  PatchExpenseDraftDto,
  PostOverrideDto,
  SettlementFxSelectionDto,
} from './types';
import type { Expense } from './types';
import type { DraftVoucher } from '../ledger/voucher/types';
import {
  assertEmptyPreviewBody,
  PositiveIntPipe,
} from '../ledger/preview/tax-preview';
import type { TaxPreviewProjection } from '../ledger/preview/tax-preview.types';
import {
  expenseResponseSchema,
  expensesListResponseSchema,
} from '../openapi-response-schemas';

@ApiTags('expenses')
@Controller('api/expenses')
export class ExpensesController {
  constructor(
    private readonly expensesService: ExpensesService,
    private readonly pipeline: PostingPipelineService,
    private readonly registrar: FixedAssetRegistrarService,
  ) {}

  @Post()
  @ApiOperation({
    summary: 'Create an expense',
    description:
      'Creates a draft expense. Optional Idempotency-Key replays the original create response for the same facts; different facts with that key return 409. Posting is a separate action.',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description:
      'One create operation; 1–128 ASCII letters/digits or ._:-. Reuse only with the same facts.',
  })
  async createExpense(
    @Body() dto: CreateExpenseDto,
    @Headers('idempotency-key') operationKey?: string,
  ): Promise<Expense> {
    return this.expensesService.createExpense(dto, operationKey);
  }

  @Get()
  @ApiOperation({
    summary: 'List expenses',
    description:
      'Return active expenses with effective amounts; include_cancelled=1 includes cancelled history. No pagination.',
  })
  @ApiOkResponse({ schema: expensesListResponseSchema })
  @ApiQuery({ name: 'include_cancelled', required: false, type: Boolean })
  async getExpenses(@Query('include_cancelled') includeCancelled?: string) {
    return {
      expenses: await this.expensesService.listExpenses(
        includeCancelled === '1' || includeCancelled === 'true',
      ),
    };
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Get an expense by id',
    description: 'Fetch a single expense.',
  })
  @ApiParam({ name: 'id', description: 'Expense id' })
  @ApiOkResponse({ schema: expenseResponseSchema })
  async getExpense(@Param('id') id: string): Promise<Expense> {
    return this.expensesService.getExpenseById(Number(id));
  }

  /** Delete a draft expense (probe/junk cleanup). Non-draft → 409. */
  @Delete(':id')
  @ApiOperation({
    summary: 'Delete a draft expense',
    description:
      'Delete a draft expense (probe/junk cleanup). Non-draft -> 409.',
  })
  @ApiParam({ name: 'id', description: 'Expense id' })
  async deleteExpense(@Param('id') id: string): Promise<Expense> {
    return this.expensesService.deleteDraft(Number(id));
  }

  /**
   * Edit a DRAFT expense's facts in place, then submit it again (issue #247).
   *
   * The remedy a rejection or a posting refusal points at: the SAME expense
   * keeps its source document, AI facts and approval history. Draft/pending
   * only; a posted/reversed expense is 409 (its voucher is immutable — use
   * POST /api/expenses/:id/correct). Saving never posts.
   */
  @Patch(':id')
  @ApiOperation({
    summary: 'Edit a draft expense',
    description:
      'Edit a draft (or pending) expense: category, supplier_id, gross_amount, ' +
      'vat_amount (integer cents), currency, tax_point_date, ' +
      'supplier_invoice_number, claimant_id, company_addressed_receipt. A ' +
      'pending expense returns to draft and its approval is superseded. ' +
      'Provenance (document_id, AI facts) is not editable (400). Changing the ' +
      'duplicate key onto another expense is 409 unless allow_duplicate. ' +
      'Posted/reversed -> 409. Never posts.',
  })
  @ApiParam({ name: 'id', description: 'Expense id' })
  @ApiOkResponse({ schema: expenseResponseSchema })
  async patchDraft(
    @Param('id') id: string,
    @Body() dto: PatchExpenseDraftDto,
  ): Promise<Expense> {
    return this.expensesService.updateDraft(Number(id), dto);
  }

  /**
   * Set opaque document metadata on a posted expense. No ledger impact.
   * Rejected (400) when the expense's reporting period is locked.
   */
  @Patch(':id/document-metadata')
  @ApiOperation({
    summary: 'Set document metadata on an expense',
    description:
      'Set opaque document metadata on a posted expense. No ledger impact. 400 if the reporting period is locked.',
  })
  @ApiParam({ name: 'id', description: 'Expense id' })
  setDocumentMetadata(
    @Param('id') id: string,
    @Body() body: { supplier_invoice_number?: string | null },
  ) {
    return this.expensesService.setDocumentMetadata(Number(id), body);
  }

  /**
   * Project the SAVED facts onto a draft entry — read-only (packet 09a).
   *
   * Body: none (an empty object at most). Unknown fields are refused, not
   * ignored: this is not a what-if editor. Allowed side effect: a genuinely
   * needed FX lookup may add its reference rate/probe rows to the existing
   * cache. Nothing is posted, approved, reserved, numbered or audited, and the
   * answer is provisional — posting revalidates through rules, policy,
   * approvals and the period lock.
   */
  @HttpCode(200)
  @Post(':id/tax-preview')
  @ApiOperation({
    summary: 'Project the saved expense facts onto a draft entry',
    description:
      'Read-only projection for a draft or pending expense, using the same ' +
      'builder posting uses. Returns status "projected" with the lines and the ' +
      'decisions the projection made, never a voucher number or identity. ' +
      'Empty body only. 404 for an unknown id, 400 for a non-positive id or ' +
      'any body field, 409 for a posted/reversed object or when its facts ' +
      'change during the projection, 422 for unresolved VAT facts (with code/' +
      'missing_facts/how_to_resolve) and the FX error as-is.',
  })
  @ApiParam({ name: 'id', description: 'Expense id (positive integer)' })
  async taxPreview(
    @Param('id', PositiveIntPipe) id: number,
    @Body() body: unknown,
  ): Promise<TaxPreviewProjection> {
    assertEmptyPreviewBody(body);
    return this.expensesService.previewTaxProjection(id);
  }

  @Post(':id/generate-draft')
  @ApiOperation({
    summary: 'Generate a draft voucher for an expense',
    description: 'Produce a draft voucher for the expense without posting it.',
  })
  @ApiParam({ name: 'id', description: 'Expense id' })
  async generateDraft(@Param('id') id: string): Promise<DraftVoucher> {
    return this.expensesService.generateDraftVoucher(Number(id));
  }

  /**
   * The operator's EXPLICIT settlement-line selection (issue #403's
   * ambiguity recovery): when several same-day bank lines share the exact
   * merchant, original currency and original amount, this says WHICH line
   * settled THIS held purchase. A resolution, not a bypass — every
   * automatic-link validation re-runs at selection, and the valuation goes
   * through the normal draft generation and Rules → Policy → approval flow.
   */
  @Post(':id/settlement-fx')
  @ApiOperation({
    summary: 'Select the bank settlement line for a held draft',
    description:
      'Resolve an ambiguous settlement link by explicitly selecting the ' +
      'bank transaction that settled this purchase. The expense keeps its ' +
      'amount, currency and attachments; nothing is posted here — post the ' +
      'expense again to value it on the selected line.',
  })
  @ApiParam({ name: 'id', description: 'Expense id' })
  async selectSettlementFx(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: SettlementFxSelectionDto,
  ): Promise<{ expense_id: number; bank_transaction_id: number }> {
    return this.expensesService.selectSettlementFx(
      id,
      body.bank_transaction_id,
    );
  }

  /**
   * Full pipeline endpoint: draft → Rules → Policy → post or hold.
   *
   * Idempotent: if the expense is not in 'draft' status, returns 409
   * without double-posting (AC-9).
   */
  @Post(':id/post')
  @ApiOperation({
    summary: 'Post an expense',
    description:
      'Post the expense to the ledger (creates a posted voucher). 409 if the period is locked.',
  })
  @ApiParam({ name: 'id', description: 'Expense id' })
  async postExpense(
    @Param('id') id: string,
    @Body() override?: PostOverrideDto,
  ) {
    const expenseId = Number(id);
    const expense = await this.expensesService.getExpenseById(expenseId);

    // Taken BEFORE the draft is generated: whatever changes from here on — the
    // expense's amounts or category, the supplier's country or tax status —
    // makes the prepared entry stale, and the pipeline refuses inside its own
    // transaction rather than posting facts nobody holds any more. The supplier
    // facts decide the acquisition's KMD row (issue #210), so the same
    // protection the sales side got in #209 belongs here.
    const factsAtDraftTime =
      await this.expensesService.draftFactsFingerprint(expenseId);

    const result = await this.pipeline.runPipeline({
      businessObjectId: expenseId,
      businessObjectType: 'expense',
      draftGenerator: () =>
        this.expensesService.generateDraftVoucher(expenseId),
      assertFactsUnchanged: (trx, draft) =>
        this.expensesService.assertDraftFactsUnchangedTx(
          trx,
          expenseId,
          factsAtDraftTime,
          draft,
        ),
      category: expense.category,
      refetch: () => this.expensesService.getExpenseById(expenseId),
      override:
        override?.ruleType && override?.reason
          ? { ruleType: override.ruleType, reason: override.reason }
          : undefined,
      afterPost: (trx, voucher) =>
        this.registrar.registerFromVoucher(trx, voucher, expenseId),
    });

    // Preserve original API response shape
    return {
      expense: result.businessObject,
      voucher: result.voucher,
      policy: result.policy,
    };
  }
}
