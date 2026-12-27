import { Module, forwardRef } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { DocumentsModule } from '../documents/documents.module';
import { EntitiesModule } from '../entities/entities.module';
import { ExpensesModule } from '../expenses/expenses.module';
import { PluginsModule } from '../plugins/plugins.module';
import { OrganizationModule } from '../organization/organization.module';
import { PostingPipelineModule } from '../ledger/pipeline/posting-pipeline.module';
import { SalesInvoicesModule } from '../sales-invoices/sales-invoices.module';
import { OcrModule } from '../triage/ocr.module';
import { AuditFindingsModule } from '../audit-findings/audit-findings.module';
import { PolicyModule } from '../policy/policy.module';
import { AgentConfigModule } from './agent-config.module';
import { CategoriesModule } from '../categories/categories.module';
import { BankModule } from '../bank/bank.module';
import { MastraService } from './mastra.service';
import { ProposeDraftService } from './propose-draft.service';
import { Pass2AgentService } from './pass2-agent.service';
import { IntakeWorkflowService } from './intake-workflow.service';
import { ProcessingGate } from './processing-gate';
import { AuditLogModule } from '../audit-log/audit-log.module';
import { TaxFactSuggestionController } from './tax-fact-suggestions/tax-fact-suggestion.controller';
import { TaxFactSuggestionService } from './tax-fact-suggestions/tax-fact-suggestion.service';

/**
 * AiModule — registers the Mastra runtime + tool layer, the Pass 2 agent
 * service, the deterministic propose-draft service, and the intake workflow
 * orchestrator.
 *
 * MastraService creates tool-free evidence/classification agents and performs
 * the read-only supplier context lookup directly between the model calls.
 *
 * Pass2AgentService runs the Mastra agent over Pass-1 markdown and emits a
 * Zod-validated TriageResult with bounded retry.
 *
 * ProposeDraftService takes a validated TriageResult and runs it through the
 * existing posting pipeline (createExpense → generateDraftVoucher → Rules →
 * Policy → post/hold).
 *
 * IntakeWorkflowService orchestrates the full intake pipeline:
 * Pass 1 (OCR) → Pass 2 (agent classify) → deterministic routing
 * (draft proposed or needs_triage finding created).
 */
import { DocumentAnalysisService } from './document-analysis/document-analysis.service';
import { DocumentPagesService } from './document-analysis/document-pages.service';

@Module({
  imports: [
    DatabaseModule,
    AgentConfigModule,
    CategoriesModule,
    DocumentsModule,
    EntitiesModule,
    ExpensesModule,
    PluginsModule,
    OrganizationModule,
    PostingPipelineModule,
    SalesInvoicesModule,
    OcrModule,
    AuditFindingsModule,
    PolicyModule,
    AuditLogModule,
    // forwardRef: BankModule imports AiModule (for MastraService); AiModule
    // imports BankModule (for BankIngestionService used in intake workflow).
    forwardRef(() => BankModule),
  ],
  controllers: [TaxFactSuggestionController],
  providers: [
    TaxFactSuggestionService,
    MastraService,
    ProposeDraftService,
    Pass2AgentService,
    IntakeWorkflowService,
    ProcessingGate,
    DocumentPagesService,
    DocumentAnalysisService,
  ],
  exports: [
    TaxFactSuggestionService,
    MastraService,
    ProposeDraftService,
    Pass2AgentService,
    IntakeWorkflowService,
    ProcessingGate,
    DocumentAnalysisService,
  ],
})
export class AiModule {}
