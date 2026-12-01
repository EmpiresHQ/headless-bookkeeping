import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  ConflictException,
  BadRequestException,
  NotFoundException,
  Res,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
  HttpCode,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiParam,
  ApiConsumes,
  ApiBody,
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiOkResponse,
} from '@nestjs/swagger';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import type { Response } from 'express';
import { SalesInvoicesService } from './sales-invoices.service';
import { SalesInvoicePresentationService } from './sales-invoice-presentation.service';
import { DocumentsService } from '../documents/documents.service';
import { CurrentActor } from '../auth/current-actor.decorator';
import { PostingPipelineService } from '../ledger/pipeline/posting-pipeline.service';
import {
  CreateSalesInvoiceDto,
  PatchSalesInvoiceDraftDto,
  SalesInvoicePostOverrideDto,
} from './types';
import type { SalesInvoice } from './types';
import {
  PresentationRevisionResultDto,
  SalesInvoicePresentationDto,
  SelectPresentationRevisionDto,
  type PresentationRevisionResult,
  type SalesInvoicePresentation,
} from './presentation-types';
import { DraftVoucher } from '../ledger/voucher/types';
import {
  assertEmptyPreviewBody,
  PositiveIntPipe,
} from '../ledger/preview/tax-preview';
import type { TaxPreviewProjection } from '../ledger/preview/tax-preview.types';
import { isInvoiceNumberConflict } from './sales-invoices.service';

@ApiTags('sales-invoices')
@Controller('api/sales-invoices')
export class SalesInvoicesController {
  constructor(
    private readonly salesInvoicesService: SalesInvoicesService,
    private readonly presentation: SalesInvoicePresentationService,
    private readonly documents: DocumentsService,
    private readonly pipeline: PostingPipelineService,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'List sales invoices',
    description: 'Return all sales invoices.',
  })
  async getInvoices(): Promise<{ invoices: SalesInvoice[] }> {
    return { invoices: await this.salesInvoicesService.getInvoices() };
  }

  /** Delete a draft invoice (probe/junk cleanup). Non-draft → 409. */
  @Delete(':id')
  @ApiOperation({
    summary: 'Delete a draft sales invoice',
    description: 'Delete a draft invoice. Non-draft -> 409.',
  })
  @ApiParam({ name: 'id', description: 'Sales invoice id' })
  async deleteInvoice(@Param('id') id: string): Promise<SalesInvoice> {
    return this.salesInvoicesService.deleteDraft(Number(id));
  }

  @Post()
  @ApiOperation({
    summary: 'Create a sales invoice',
    description:
      'Create a sales invoice (draft). 409 if the invoice number already exists.',
  })
  async createInvoice(
    @Body() dto: CreateSalesInvoiceDto,
  ): Promise<SalesInvoice> {
    try {
      return await this.salesInvoicesService.createInvoice(dto);
    } catch (err) {
      if (isInvoiceNumberConflict(err)) {
        throw new ConflictException(
          `Invoice number ${dto.invoice_number} already exists`,
        );
      }
      throw err;
    }
  }

  /**
   * Correct a DRAFT invoice's facts, then post it again.
   *
   * The supported remedy for the 422 refusals a service sale can hit (issue
   * #209) — a wrongly stated `supply_type` / `service_place_rule`, or a VAT
   * amount that contradicts the resolved treatment — and for a rejection
   * (issue #247). Draft/pending only; a posted invoice is 409 (its voucher is
   * immutable — reverse it instead). Saving never posts.
   */
  @Patch(':id')
  @ApiOperation({
    summary: 'Patch a draft sales invoice',
    description:
      'Correct a draft (or pending) invoice: gross_amount, vat_amount ' +
      '(integer cents), currency, tax_point_date, due_date, supply_type, ' +
      'service_place_rule, and — only while never sent — invoice_number and ' +
      'customer_id (sent -> 409; duplicate number -> 409). A pending invoice ' +
      'returns to draft and its approval is superseded. Provenance ' +
      '(document_id) is not editable (400). Posted/reversed -> 409. Never posts.',
  })
  @ApiParam({ name: 'id', description: 'Sales invoice id' })
  async patchDraft(
    @Param('id') id: string,
    @Body() dto: PatchSalesInvoiceDraftDto,
  ): Promise<SalesInvoice> {
    try {
      return await this.salesInvoicesService.updateDraft(Number(id), dto);
    } catch (err) {
      // The UNIQUE constraint is the backstop for the service's own pre-check.
      if (isInvoiceNumberConflict(err)) {
        throw new ConflictException(
          `Invoice number ${String(dto.invoice_number)} already exists`,
        );
      }
      throw err;
    }
  }

  /**
   * Project the SAVED facts onto a draft entry — read-only (packet 09a). The
   * invoice seam deliberately accepts no overrides: it projects the stored
   * gross/VAT/currency/customer/date, not a hypothetical patch.
   *
   * Body: none (an empty object at most); unknown fields are refused. Allowed
   * side effect: a genuinely needed FX lookup may add cache rows. Nothing is
   * posted, approved, reserved, numbered or audited, and posting revalidates
   * through rules, policy, approvals and the period lock.
   */
  @HttpCode(200)
  @Post(':id/tax-preview')
  @ApiOperation({
    summary: 'Project the saved sales-invoice facts onto a draft entry',
    description:
      'Read-only projection for a draft or pending invoice, using the same ' +
      'builder posting uses. Returns status "projected" with the lines and the ' +
      'decisions the projection made, never a voucher number or identity. ' +
      'Empty body only. 404 unknown id, 400 non-positive id or any body field, ' +
      '409 posted/reversed or facts changed during the projection, 422 ' +
      'unresolved VAT facts (code/missing_facts/how_to_resolve), FX errors as-is.',
  })
  @ApiParam({ name: 'id', description: 'Sales invoice id (positive integer)' })
  async taxPreview(
    @Param('id', PositiveIntPipe) id: number,
    @Body() body: unknown,
  ): Promise<TaxPreviewProjection> {
    assertEmptyPreviewBody(body);
    return this.salesInvoicesService.previewTaxProjection(id);
  }

  @Post(':id/generate-draft')
  @ApiOperation({
    summary: 'Generate a draft voucher for a sales invoice',
    description: 'Produce a draft voucher without posting.',
  })
  @ApiParam({ name: 'id', description: 'Sales invoice id' })
  async generateDraft(
    @Param('id') id: string,
  ): Promise<{ draft: DraftVoucher }> {
    const draft = await this.salesInvoicesService.generateDraftVoucher(
      Number(id),
    );
    return { draft };
  }

  @Post(':id/send')
  @ApiOperation({
    summary: 'Send a sales invoice',
    description:
      'Mark the invoice as sent to the customer and record which presentation ' +
      'revision was sent. Sends no email; later revisions never rewrite this history.',
  })
  @ApiParam({ name: 'id', description: 'Sales invoice id' })
  async sendInvoice(
    @Param('id') id: string,
    @CurrentActor() actor: string,
  ): Promise<SalesInvoice> {
    return this.salesInvoicesService.sendInvoice(Number(id), actor);
  }

  /** Current PDF: the operative customer-facing rendition, not the original. */
  @Get(':id/file')
  @ApiOperation({
    summary: 'Download the current sales-invoice PDF',
    description:
      "Streams the invoice's current presentation revision (falling back to " +
      'its original source when no revision exists). Old revisions remain in history.',
  })
  @ApiParam({ name: 'id', description: 'Sales invoice id' })
  async getCurrentInvoiceFile(
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const invoiceId = Number(id);
    const current = await this.presentation.currentRendition(invoiceId);
    if (current.document_id === null) {
      throw new NotFoundException(
        `Sales invoice ${invoiceId} has no customer-facing PDF`,
      );
    }
    const { buffer, filename, mimeType } = await this.documents.getFile(
      current.document_id,
    );
    res.set({
      'Content-Type': mimeType,
      'Content-Disposition': `attachment; filename="${filename}"`,
    });
    return new StreamableFile(buffer);
  }

  @Get(':id/presentation')
  @ApiOperation({
    summary: "Get a sales invoice's PDF revision history",
    description:
      'Current rendition, append-only revision history (including the original) ' +
      'and recorded sent-version events. A historical send with an unknown ' +
      'version has version_known=false and a NULL revision.',
  })
  @ApiParam({ name: 'id', description: 'Sales invoice id' })
  @ApiOkResponse({ type: SalesInvoicePresentationDto })
  async getPresentation(
    @Param('id') id: string,
  ): Promise<SalesInvoicePresentation> {
    return this.presentation.getPresentation(Number(id));
  }

  @Post(':id/presentation/select')
  @ApiOperation({
    summary: 'Select an existing PDF as the invoice rendition',
    description:
      'Make an eligible stored PDF the current customer-facing rendition. ' +
      'Presentation-only: no voucher, VAT, period, amount or status changes. ' +
      'CAS fields are required (null when there is no current rendition); an ' +
      'idempotency key makes retries deterministic.',
  })
  @ApiParam({ name: 'id', description: 'Sales invoice id' })
  @ApiBody({ type: SelectPresentationRevisionDto })
  @ApiOkResponse({ type: PresentationRevisionResultDto })
  @ApiBadRequestResponse({ description: 'Invalid or non-PDF document' })
  @ApiConflictResponse({
    description:
      'Stale expected revision/document or a document used elsewhere',
  })
  async selectPresentation(
    @Param('id') id: string,
    @Body() dto: SelectPresentationRevisionDto,
    @CurrentActor() actor: string,
  ): Promise<PresentationRevisionResult> {
    return this.presentation.selectRevision(Number(id), dto, actor);
  }

  @Post(':id/presentation/upload')
  @ApiOperation({
    summary: 'Upload and apply a revised sales-invoice PDF',
    description:
      'Upload a revised customer-facing PDF and make it current. The upload is ' +
      'stored as an already-processed document (never purchase intake). ' +
      'Presentation-only: no ledger or lifecycle change. CAS fields are ' +
      'required; an idempotency key makes retries deterministic.',
  })
  @ApiParam({ name: 'id', description: 'Sales invoice id' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: [
        'file',
        'expected_revision_id',
        'expected_document_id',
        'idempotency_key',
        'reason',
      ],
      properties: {
        file: { type: 'string', format: 'binary' },
        expected_revision_id: {
          type: 'string',
          nullable: true,
          description:
            'Required; empty string means null (no current revision).',
        },
        expected_document_id: {
          type: 'string',
          nullable: true,
          description:
            'Required; empty string means null (no current document).',
        },
        idempotency_key: { type: 'string' },
        reason: { type: 'string' },
      },
    },
  })
  @ApiOkResponse({ type: PresentationRevisionResultDto })
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage() }))
  async uploadPresentation(
    @Param('id') id: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() body: Record<string, string | undefined>,
    @CurrentActor() actor: string,
  ): Promise<PresentationRevisionResult> {
    if (!file) {
      throw new BadRequestException('A PDF file is required');
    }
    const expectedRevisionId = parseMultipartRequiredNullableId(
      body,
      'expected_revision_id',
    );
    const expectedDocumentId = parseMultipartRequiredNullableId(
      body,
      'expected_document_id',
    );
    const idempotencyKey = parseMultipartRequiredText(body, 'idempotency_key');
    const reason = parseMultipartRequiredText(body, 'reason');

    return this.presentation.uploadRevision(
      Number(id),
      {
        buffer: file.buffer,
        filename: file.originalname,
        mimeType: file.mimetype,
        expected_revision_id: expectedRevisionId,
        expected_document_id: expectedDocumentId,
        idempotency_key: idempotencyKey,
        reason,
      },
      actor,
    );
  }

  /**
   * Full pipeline endpoint: draft → Rules → Policy → post or hold.
   *
   * Idempotent: if the invoice is not in 'draft' status, returns 409
   * without double-posting (AC-9).
   */
  @Post(':id/post')
  @ApiOperation({
    summary: 'Post a sales invoice',
    description: 'Post the invoice to the ledger. 409 if the period is locked.',
  })
  @ApiParam({ name: 'id', description: 'Sales invoice id' })
  async postInvoice(
    @Param('id') id: string,
    @Body() override?: SalesInvoicePostOverrideDto,
  ) {
    const invoiceId = Number(id);

    // Taken BEFORE the draft is generated: whatever changes from here on — the
    // invoice's amounts or supply facts, the customer's country or tax status —
    // makes the prepared entry stale, and the pipeline refuses inside its own
    // transaction rather than posting facts nobody holds any more (issue #209).
    const factsAtDraftTime =
      await this.salesInvoicesService.draftFactsFingerprint(invoiceId);

    const result = await this.pipeline.runPipeline({
      businessObjectId: invoiceId,
      businessObjectType: 'sales_invoice',
      draftGenerator: () =>
        this.salesInvoicesService.generateDraftVoucher(invoiceId),
      assertFactsUnchanged: (trx) =>
        this.salesInvoicesService.assertDraftFactsUnchangedTx(
          trx,
          invoiceId,
          factsAtDraftTime,
        ),
      category: 'revenue',
      refetch: () => this.salesInvoicesService.getInvoiceById(invoiceId),
      override:
        override?.ruleType && override?.reason
          ? { ruleType: override.ruleType, reason: override.reason }
          : undefined,
    });

    // Preserve original API response shape
    return {
      invoice: result.businessObject,
      voucher: result.voucher,
      policy: result.policy,
    };
  }
}

function requireMultipartField(
  body: Record<string, string | undefined>,
  field: string,
): string {
  const raw = body[field];
  if (raw === undefined) {
    throw new BadRequestException(
      `Multipart field '${field}' is required (send an empty value for null).`,
    );
  }
  return raw;
}

function parseMultipartRequiredText(
  body: Record<string, string | undefined>,
  field: string,
): string {
  const raw = requireMultipartField(body, field).trim();
  if (raw.length === 0) {
    throw new BadRequestException(
      `Multipart field '${field}' must not be empty.`,
    );
  }
  return raw;
}

function parseMultipartRequiredNullableId(
  body: Record<string, string | undefined>,
  field: string,
): number | null {
  const raw = requireMultipartField(body, field).trim();
  if (raw === '') return null;
  if (!/^[1-9]\d*$/.test(raw)) {
    throw new BadRequestException(
      `Multipart field '${field}' must be a positive integer or empty for null.`,
    );
  }
  return Number(raw);
}
