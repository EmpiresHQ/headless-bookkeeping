import { Controller, Post, Param, Body } from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiParam,
  ApiBody,
  ApiBadRequestResponse,
} from '@nestjs/swagger';
import { CorrectionsService } from './corrections.service';
import {
  CorrectExpenseDto,
  CorrectSalesInvoiceDto,
  type CorrectionResult,
} from './types';

/**
 * Financial corrections only. Presentation-only document revisions live at
 * `POST /api/sales-invoices/:id/presentation/...`; `cosmetic` and any other
 * metadata-shaped request are refused by the strict DTO before the service is
 * called, so they can never mint a reversal/replacement voucher.
 */
@ApiTags('corrections')
@Controller()
export class CorrectionsController {
  constructor(private readonly correctionsService: CorrectionsService) {}

  @Post('api/expenses/:id/correct')
  @ApiOperation({
    summary: 'Correct an expense',
    description:
      'Reverse a posted expense and post the corrected figures, edit a draft, ' +
      'reverse without a replacement, or create a credit note. Requests are ' +
      'strict: unsupported kinds, unknown fields and no-op financial patches ' +
      'are rejected before anything changes.',
  })
  @ApiParam({ name: 'id', description: 'Expense id' })
  @ApiBody({ type: CorrectExpenseDto })
  @ApiBadRequestResponse({
    description:
      'Unsupported kind, unknown field, empty patch, or a financial patch that changes nothing.',
  })
  async correctExpense(
    @Param('id') id: string,
    @Body() request: CorrectExpenseDto,
  ): Promise<CorrectionResult> {
    return this.correctionsService.correctExpense(Number(id), request);
  }

  @Post('api/sales-invoices/:id/correct')
  @ApiOperation({
    summary: 'Correct a sales invoice financially',
    description:
      'Reverse a posted invoice and post corrected gross/VAT, edit a draft, ' +
      'reverse without a replacement, or create a credit note. This is NOT a ' +
      'PDF-replacement operation: use the presentation revision endpoints. ' +
      'Strict requests reject unsupported kinds, purchase-VAT fields, unknown ' +
      'fields and no-op patches before anything changes.',
  })
  @ApiParam({ name: 'id', description: 'Sales invoice id' })
  @ApiBody({ type: CorrectSalesInvoiceDto })
  @ApiBadRequestResponse({
    description:
      'Unsupported kind (including cosmetic/metadata), unknown field, or no-op financial patch.',
  })
  async correctSalesInvoice(
    @Param('id') id: string,
    @Body() request: CorrectSalesInvoiceDto,
  ): Promise<CorrectionResult> {
    return this.correctionsService.correctSalesInvoice(Number(id), request);
  }
}
