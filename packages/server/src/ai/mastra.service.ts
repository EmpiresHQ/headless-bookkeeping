import { Injectable } from '@nestjs/common';
import { Agent } from '@mastra/core/agent';
import { EntitiesService } from '../entities/entities.service';
import { ExpensesService } from '../expenses/expenses.service';
import { PluginLoader } from '../plugins/plugin-loader.service';
import { OrganizationService } from '../organization/organization.service';
import {
  AGENT_DEFAULT_OPTIONS,
  AgentConfigService,
} from './agent-config.service';
import { TAX_FACT_SUGGESTION_INSTRUCTIONS } from './tax-fact-suggestions/tax-fact-suggestion.schema';
import { CategoryService } from '../categories/category.service';
import {
  withCategoryList,
  withDocumentHints,
  withOrgIdentity,
  OrgIdentityContext,
} from './triage-instructions';
import { normalizeIdentifier } from '../entities/identifier-normalization';
import { analysisSystemPrompt } from './document-analysis/session-messages';
import {
  EVIDENCE_CONTRACT,
  CLASSIFICATION_CONTEXT_CONTRACT,
  RELEVANCE_GATE_CONTRACT,
  TriageEvidence,
  TriageContext,
  triageContextSchema,
} from './triage-context';

/**
 * MastraService — factory for the kernel's @mastra/core agents.
 *
 * Agents are built ON DEMAND (one per call), NOT cached at boot. Every build
 * re-resolves the model + instructions from AgentConfigService (the settings
 * table), so operator changes to the inference endpoint / model / prompt in
 * Settings take effect on the very next classification or import — no process
 * restart required. (A boot-time singleton froze the config at startup, which
 * meant settings saved after boot were silently ignored.)
 *
 * Automatic triage uses tool-free evidence extraction and classification.
 * Supplier context is retrieved by the application between those calls. No
 * agent can write business objects or choose whether to execute the lookup.
 *
 * The @mastra/* packages are real ESM dependencies, statically imported here and
 * resolved via `require(esm)` at runtime on Node 24. Jest's CJS runtime cannot
 * load them, so the test suite maps the package specifiers to a stub module (see
 * `test/mastra-stub.ts` + the `moduleNameMapper` entries in `package.json` and
 * `test/jest-e2e.json`).
 */
@Injectable()
export class MastraService {
  constructor(
    private readonly entitiesService: EntitiesService,
    private readonly expensesService: ExpensesService,
    private readonly pluginLoader: PluginLoader,
    private readonly organizationService: OrganizationService,
    private readonly config: AgentConfigService,
    private readonly categoryService: CategoryService,
  ) {}

  /** Application-owned lookup. No agent loop and no VAT treatment guessed here. */
  async resolveTriageContext(input: TriageEvidence): Promise<TriageContext> {
    const empty: TriageContext = {
      supplier: { resolution: 'unmatched' },
      classificationMemory: [],
    };
    if (input.kind !== 'new_expense') return empty;
    if (
      !input.category ||
      !(await this.categoryService.isValid(input.category))
    ) {
      throw new Error('Unknown candidate category');
    }
    return this.resolveSupplierContext(input.evidence);
  }

  /**
   * Deterministic supplier lookup from identity read off a document: the
   * seller's registration key (VAT or registry number) and country. Shared by
   * Pass 2 and the vision document-analysis session (ADR-0046). Unmatched when
   * the key is absent or unknown; throws when the stored supplier's country
   * contradicts the observed one, which is never read as "no supplier".
   */
  async resolveSupplierContext(observed: {
    registrationKey: string | null;
    country: string | null;
  }): Promise<TriageContext> {
    const empty: TriageContext = {
      supplier: { resolution: 'unmatched' },
      classificationMemory: [],
    };
    const key = observed.registrationKey;
    if (!key) return empty;
    const normalizedKey = normalizeIdentifier('registration_key', key);
    if (!normalizedKey) return empty;
    const entity = await this.entitiesService.resolveByIdentifier(
      'registration_key',
      normalizedKey,
    );
    if (!entity) return empty;
    if (observed.country && observed.country !== entity.country) {
      throw new Error('Supplier country contradicts observed evidence');
    }
    return triageContextSchema.parse({
      supplier: {
        resolution: 'matched',
        matchEntityId: entity.id,
        name: entity.name,
        country: entity.country,
      },
      classificationMemory: await this.expensesService.getPostedCategoryHistory(
        entity.id,
      ),
    });
  }

  /**
   * Build the cheap application-owned relevance-gate agent (issue #406):
   * tool-less, tiny structured output, reusing the operator's classification
   * MODEL choice only. The PROMPT is deliberately NOT the classification
   * prompt: that prompt demands the full TriageResult shape and pre-judges
   * preliminary documents, which contradicts the gate's kind-only contract.
   * The gate carries only compatible context: the org identity line (so it can
   * recognize the org's own outgoing invoices) and RELEVANCE_GATE_CONTRACT —
   * no category list, no country document-type guidance, no direction-based
   * field instructions.
   */
  async buildTriageRelevanceAgent(
    orgContext?: OrgIdentityContext,
  ): Promise<Agent> {
    const model = await this.config.resolveAgentModel('triage_classification');
    const base =
      'You are the relevance gate of a bookkeeping system. ' +
      'Answer with ONE enum value — nothing else. ' +
      'Do not extract fields, do not pick a document type, do not propose anything.';
    const orgIdentity = orgContext
      ? `\n\nYOUR ORGANIZATION: name="${orgContext.name ?? 'unknown'}", VAT="${orgContext.vatNumber ?? 'unknown'}", IBAN="${orgContext.iban ?? 'unknown'}".` +
        '\nBusiness documents ISSUED by this organization (its outgoing invoices) are business_document.'
      : '';

    return new Agent({
      id: 'triage-relevance-agent',
      name: 'Triage Relevance Agent',
      instructions: base + orgIdentity + '\n\n' + RELEVANCE_GATE_CONTRACT,
      model,
      defaultOptions: AGENT_DEFAULT_OPTIONS,
    });
  }

  async buildTriageEnrichmentAgent(
    orgContext?: OrgIdentityContext,
  ): Promise<Agent> {
    const instructions =
      await this.config.resolveInstructions('triage_enrichment');
    const model = await this.config.resolveAgentModel('triage_enrichment');
    const categories = await this.categoryService.list();
    const org = await this.organizationService.getOrganization();
    const plugin = this.pluginLoader.resolve(org.country);
    const withHints = withDocumentHints(
      withCategoryList(instructions, categories),
      plugin.getDocumentClassificationHints(),
    );
    const finalInstructions = orgContext
      ? withOrgIdentity(withHints, orgContext)
      : withHints;

    return new Agent({
      id: 'triage-enrichment-agent',
      name: 'Triage Enrichment Agent',
      instructions: finalInstructions + '\n\n' + EVIDENCE_CONTRACT,
      model,
      defaultOptions: AGENT_DEFAULT_OPTIONS,
    });
  }

  async buildTriageClassificationAgent(
    orgContext?: OrgIdentityContext,
  ): Promise<Agent> {
    const instructions = await this.config.resolveInstructions(
      'triage_classification',
    );
    const model = await this.config.resolveAgentModel('triage_classification');
    const categories = await this.categoryService.list();
    const org = await this.organizationService.getOrganization();
    const plugin = this.pluginLoader.resolve(org.country);
    const withHints = withDocumentHints(
      withCategoryList(instructions, categories),
      plugin.getDocumentClassificationHints(),
    );
    const finalInstructions = orgContext
      ? withOrgIdentity(withHints, orgContext)
      : withHints;

    return new Agent({
      id: 'triage-classification-agent',
      name: 'Triage Classification Agent',
      instructions:
        finalInstructions + '\n\n' + CLASSIFICATION_CONTEXT_CONTRACT,
      model,
      defaultOptions: AGENT_DEFAULT_OPTIONS,
    });
  }

  /**
   * The vision document-analysis session's agent (ADR-0046). Its instructions
   * are the session's system prompt: the operator's instruction and the
   * organization's identity, identical for every document and step, so the
   * server can cache it. Step rules travel in the steps.
   */
  async buildDocumentAnalysisAgent(): Promise<Agent> {
    const instruction =
      await this.config.resolveInstructions('document_analysis');
    const model = await this.config.resolveAgentModel('document_analysis');
    const org = await this.organizationService.getOrganization();
    const categories = await this.categoryService.list();
    return new Agent({
      id: 'document-analysis-agent',
      name: 'Document Analysis Agent',
      instructions: analysisSystemPrompt(
        instruction,
        {
          name: org.name,
          vatNumber: org.vat_registration_number,
          registrationNumber: org.registry_code,
          iban: org.iban,
        },
        categories,
      ),
      model,
      defaultOptions: AGENT_DEFAULT_OPTIONS,
    });
  }

  /** The category keys the analysis session's answers must use. */
  async documentAnalysisCategoryKeys(): Promise<string[]> {
    return (await this.categoryService.list()).map((c) => c.key);
  }

  /**
   * Build the tax-fact SUGGESTION agent fresh from current settings.
   *
   * Tool-less and read-only: it only PROPOSES EuVatFacts observations for a
   * human to confirm. It reuses the operator's `triage_classification` model
   * choice (the same inference endpoint/model as triage) but NOT that agent's
   * prompt, which demands a full booking classification.
   */
  async buildTaxFactSuggestionAgent(): Promise<Agent> {
    const model = await this.config.resolveAgentModel(
      'triage_classification',
    );
    return new Agent({
      id: 'tax-fact-suggestion-agent',
      name: 'Tax Fact Suggestion Agent',
      instructions: TAX_FACT_SUGGESTION_INSTRUCTIONS,
      model,
      defaultOptions: AGENT_DEFAULT_OPTIONS,
    });
  }

  /**
   * Build the bank-statement CSV-mapping agent fresh from current settings.
   * Tool-less and standalone (it only emits a structured mapping ruleset).
   */
  async buildBankMappingAgent(): Promise<Agent> {
    const instructions = await this.config.resolveInstructions('bank_mapping');
    const model = await this.config.resolveAgentModel('bank_mapping');
    return new Agent({
      id: 'bank-mapping-agent',
      name: 'Bank Mapping Agent',
      instructions,
      model,
      defaultOptions: AGENT_DEFAULT_OPTIONS,
    });
  }
}
