import { Body, Controller, HttpCode, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import {
  PositiveIntPipe,
  assertEmptyPreviewBody,
} from '../../ledger/preview/tax-preview';
import type { TaxFactSuggestionResponse } from './tax-fact-suggestion.schema';
import { TaxFactSuggestionService } from './tax-fact-suggestion.service';

/**
 * POST /api/expenses/:id/tax-suggestions — READ-ONLY AI suggestions for the
 * missing tax facts of a saved draft/pending expense.
 *
 * It accepts no body (the saved facts are the input) and writes nothing: the
 * operator reviews every suggestion and records a fact through the normal
 * PATCH workflow. The answer is suggestions + their evidence, or an
 * unavailableReason; it is never a treatment decision.
 */
@ApiTags('expenses')
@Controller('api/expenses')
export class TaxFactSuggestionController {
  constructor(private readonly service: TaxFactSuggestionService) {}

  @Post(':id/tax-suggestions')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Suggest missing tax facts for a saved expense',
    description:
      'Read-only AI suggestions grounded in the persisted document text and ' +
      'the organization context. Empty body only; positive integer id. ' +
      '404 unknown expense, 409 non-draft/pending or facts changed while ' +
      'suggesting, 502 invalid/refused/failed model output, 504 timeout. ' +
      'Nothing is recorded or posted; every suggestion needs human confirmation.',
  })
  @ApiParam({ name: 'id', description: 'Expense id (positive integer)' })
  async suggest(
    @Param('id', PositiveIntPipe) id: number,
    @Body() body: unknown,
  ): Promise<TaxFactSuggestionResponse> {
    assertEmptyPreviewBody(body);
    return this.service.suggest(id);
  }
}
