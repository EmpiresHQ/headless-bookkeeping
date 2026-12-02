import {
  BadGatewayException,
  ConflictException,
  GatewayTimeoutException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { Kysely } from 'kysely';
import { createHash } from 'crypto';
import { Database } from '../../database/types';
import { toBool } from '../../database/helpers';
import { OcrService } from '../../triage/ocr.service';
import { euVatFactsSchema, type EuVatFacts } from '../../plugins/eu-vat';
import { MastraService } from '../mastra.service';
import { TAX_SUGGESTION_TIMEOUT_MS } from '../generation-limits';
import type { Agent } from '@mastra/core/agent';
import {
  ORGANIZATION_EVIDENCE_FIELDS,
  taxFactSuggestionsSchema,
  type OrganizationEvidenceField,
  type TaxFactSuggestion,
  type TaxFactSuggestionResponse,
  type TaxFactSuggestions,
} from './tax-fact-suggestion.schema';

/** Statuses whose saved facts may still be completed (mirrors tax-preview). */
const SUGGESTABLE = new Set(['draft', 'pending']);

/** How many suggestions the API will ever return (the field set is three). */
const MAX_SUGGESTIONS = 3;

/** What the model is shown about the organization (no secrets, no IBAN). */
interface ModelOrganization {
  country: string;
  name: string | null;
  vat_registered: boolean;
  vat_registration_kind: string;
  vat_registration_number: string | null;
  registry_code: string | null;
  org_type: string;
}

/** The fields this service reads off a Mastra `generate` answer. */
interface ModelResponse {
  object?: unknown;
  finishReason?: unknown;
  error?: unknown;
}

interface LoadedContext {
  expense: {
    id: number;
    document_id: number | null;
    supplier_id: number | null;
    category: string;
    gross_amount: number;
    vat_amount: number;
    currency: string;
    tax_point_date: string;
    status: string;
    service_place_rule: string | null;
    place_of_supply_country: string | null;
    eu_vat_facts: EuVatFacts | null;
    /** The stored row revision — part of the compared identity. */
    updated_at: number;
  };
  organization: ModelOrganization;
  supplier: {
    country: string;
    name: string;
    goods_vs_services: string | null;
    tax_status: string | null;
  } | null;
  /** Persisted intake evidence; null when the expense has no readable source. */
  documentText: string | null;
  /** Why the source text is unavailable (only when it is). */
  documentUnavailableReason: string | null;
}

/** The facts a suggestion's answer depends on, compared before/after. */
interface Fingerprint {
  hash: string;
}

/**
 * POST /api/expenses/:id/tax-suggestions — the AI PROPOSES missing tax facts
 * from the saved expense, the operator's own organization and the PERSISTED
 * OCR evidence. It is strictly read-only: no fact is recorded, nothing is
 * posted, and no intake/AI artifact is written.
 *
 * The model is a tool-less Mastra agent using the existing
 * `triage_classification` model configuration (the operator's choice, resolved
 * on every call). Its output is Zod-validated (typed per field, at most three
 * unique fields, a nonempty reason and evidence), and the service verifies
 * EVERY evidence item against the real sources: a document quote must appear
 * verbatim in the persisted OCR, an organization reference must be an
 * allowlisted field with a recorded value. Recorded concrete fields are
 * filtered out. Facts are fingerprinted before and after the model call; a
 * concurrent change refuses the answer (409) instead of mixing states.
 */
@Injectable()
export class TaxFactSuggestionService {
  private readonly logger = new Logger(TaxFactSuggestionService.name);
  /**
   * Concurrent callers for the SAME expense share one model call. The entry is
   * only the in-flight promise and is removed in `finally` — no answer is
   * cached, so a later request always reads the then-current facts.
   */
  private readonly inflight = new Map<
    number,
    Promise<TaxFactSuggestionResponse>
  >();

  constructor(
    @InjectKysely() private readonly db: Kysely<Database>,
    private readonly ocrService: OcrService,
    private readonly mastraService: MastraService,
  ) {}

  async suggest(expenseId: number): Promise<TaxFactSuggestionResponse> {
    const running = this.inflight.get(expenseId);
    if (running !== undefined) return running;
    const started = this.runSuggest(expenseId).finally(() => {
      this.inflight.delete(expenseId);
    });
    this.inflight.set(expenseId, started);
    return started;
  }

  private async runSuggest(
    expenseId: number,
  ): Promise<TaxFactSuggestionResponse> {
    const before = await this.loadContext(expenseId);
    this.assertSuggestable(before, expenseId);
    if (before.documentText === null) {
      // No persisted evidence means no document-grounded suggestion exists;
      // an org-only guess would be a recorded fact invented from context.
      return {
        suggestions: [],
        unavailableReason:
          before.documentUnavailableReason ??
          'The source document text is unavailable, so no suggestion can be grounded.',
        expenseContext: this.expenseContextOf(before),
      };
    }

    const fingerprintBefore = this.fingerprint(before);
    const agent = await this.buildAgent();
    const output = await this.generate(agent, before);
    const suggestions = this.validateSuggestions(output, before);

    const after = await this.loadContext(expenseId);
    if (this.fingerprint(after).hash !== fingerprintBefore.hash) {
      throw new ConflictException({
        statusCode: 409,
        code: 'tax_suggestions_facts_moved',
        retryable: true,
        message:
          `Expense ${expenseId} changed while the suggestions were being ` +
          `computed (its own facts, the organization, the supplier or the ` +
          `source document). Nothing was recorded — request the suggestions again.`,
      });
    }
    return this.withOrganizationEvidence(
      suggestions,
      before.organization,
      this.expenseContextOf(before),
    );
  }

  /** The saved facts the answer is about (no revision stamp). */
  private expenseContextOf(context: LoadedContext) {
    return {
      id: context.expense.id,
      document_id: context.expense.document_id,
      supplier_id: context.expense.supplier_id,
      category: context.expense.category,
      gross_amount: context.expense.gross_amount,
      vat_amount: context.expense.vat_amount,
      currency: context.expense.currency,
      tax_point_date: context.expense.tax_point_date,
      status: context.expense.status,
      service_place_rule: context.expense.service_place_rule,
      place_of_supply_country: context.expense.place_of_supply_country,
      eu_vat_facts: context.expense.eu_vat_facts,
    };
  }

  // ── Reading ──────────────────────────────────────────────────────────────

  private async loadContext(expenseId: number): Promise<LoadedContext> {
    const expenseRow = await this.db
      .selectFrom('expense')
      .select([
        'id',
        'document_id',
        'supplier_id',
        'category',
        'gross_amount',
        'vat_amount',
        'currency',
        'tax_point_date',
        'status',
        'service_place_rule',
        'place_of_supply_country',
        'eu_vat_facts',
        'updated_at',
      ])
      .where('id', '=', expenseId)
      .executeTakeFirst();
    if (!expenseRow) {
      throw new NotFoundException(`Expense ${expenseId} not found`);
    }

    const orgRow = await this.db
      .selectFrom('organization')
      .select([
        'country',
        'name',
        'vat_registered',
        'vat_registration_kind',
        'vat_registration_number',
        'registry_code',
        'org_type',
      ])
      .executeTakeFirst();
    if (!orgRow) {
      throw new NotFoundException('Organization not found');
    }

    const supplier =
      expenseRow.supplier_id === null
        ? null
        : ((await this.db
            .selectFrom('entity')
            .select(['country', 'name', 'goods_vs_services', 'tax_status'])
            .where('id', '=', expenseRow.supplier_id)
            .executeTakeFirst()) ?? null);

    let documentText: string | null = null;
    let documentUnavailableReason: string | null = null;
    if (expenseRow.document_id === null) {
      documentUnavailableReason =
        'No source document is attached, so no suggestion can be grounded in the document.';
    } else {
      const persisted = await this.ocrService.readPersistedMarkdown(
        expenseRow.document_id,
      );
      if (persisted.ok) documentText = persisted.markdown;
      else {
        documentUnavailableReason = `This document's persisted OCR evidence is ${persisted.reason}, so no suggestion can be grounded in it.`;
      }
    }

    let parsedFacts: EuVatFacts | null = null;
    if (expenseRow.eu_vat_facts !== null) {
      let raw: unknown;
      try {
        raw = JSON.parse(expenseRow.eu_vat_facts);
      } catch {
        throw this.storedFactsInvalid(expenseId);
      }
      const parsed = euVatFactsSchema.safeParse(raw);
      // Never fall back to {}: an unreadable saved fact set must be fixed,
      // not silently treated as absent (which would re-suggest recorded
      // facts and hide corruption).
      if (!parsed.success) throw this.storedFactsInvalid(expenseId);
      parsedFacts = parsed.data;
    }

    return {
      expense: {
        id: expenseRow.id,
        document_id: expenseRow.document_id,
        supplier_id: expenseRow.supplier_id,
        category: expenseRow.category,
        gross_amount: expenseRow.gross_amount,
        vat_amount: expenseRow.vat_amount,
        currency: expenseRow.currency,
        tax_point_date: expenseRow.tax_point_date,
        status: expenseRow.status,
        service_place_rule: expenseRow.service_place_rule,
        place_of_supply_country: expenseRow.place_of_supply_country,
        eu_vat_facts: parsedFacts,
        updated_at: expenseRow.updated_at,
      },
      organization: {
        country: orgRow.country,
        name: orgRow.name,
        vat_registered: toBool(orgRow.vat_registered),
        vat_registration_kind: orgRow.vat_registration_kind,
        vat_registration_number: orgRow.vat_registration_number,
        registry_code: orgRow.registry_code,
        org_type: orgRow.org_type,
      },
      supplier,
      documentText,
      documentUnavailableReason,
    };
  }

  private storedFactsInvalid(expenseId: number): ConflictException {
    return new ConflictException({
      statusCode: 409,
      code: 'tax_suggestions_stored_facts_invalid',
      retryable: false,
      message:
        `Expense ${expenseId} has saved tax facts that cannot be read. ` +
        `Correct the recorded facts before asking for suggestions — nothing was changed.`,
    });
  }

  private assertSuggestable(context: LoadedContext, expenseId: number): void {
    if (SUGGESTABLE.has(context.expense.status)) return;
    throw new ConflictException({
      statusCode: 409,
      code: 'tax_suggestions_status_unsupported',
      retryable: false,
      message:
        `Expense ${expenseId} is ${context.expense.status}; suggestions exist ` +
        `only for a draft or pending expense. A posted entry is immutable — ` +
        `use its correction flow.`,
    });
  }

  /** Exact captured-context fingerprint of everything a suggestion reads. */
  private fingerprint(context: LoadedContext): Fingerprint {
    const hash = createHash('sha256')
      .update(
        JSON.stringify([
          context.expense,
          context.organization,
          context.supplier,
          context.documentText,
        ]),
      )
      .digest('hex');
    return { hash };
  }

  // ── Model ────────────────────────────────────────────────────────────────

  private async buildAgent(): Promise<Agent> {
    return this.mastraService.buildTaxFactSuggestionAgent();
  }

  private async generate(
    agent: Agent,
    context: LoadedContext,
  ): Promise<TaxFactSuggestions> {
    const signal = AbortSignal.timeout(TAX_SUGGESTION_TIMEOUT_MS);
    const input = JSON.stringify({
      organization: context.organization,
      expense: {
        saved_facts: context.expense.eu_vat_facts,
        category: context.expense.category,
        gross_amount: context.expense.gross_amount,
        vat_amount: context.expense.vat_amount,
        currency: context.expense.currency,
        tax_point_date: context.expense.tax_point_date,
        service_place_rule: context.expense.service_place_rule,
        place_of_supply_country: context.expense.place_of_supply_country,
        supplier: context.supplier,
      },
      document_text: context.documentText,
    });
    let response: ModelResponse;
    try {
      response = (await agent.generate(input, {
        structuredOutput: { schema: taxFactSuggestionsSchema },
        modelSettings: { temperature: 0, maxOutputTokens: 2048 },
        abortSignal: signal,
      })) as ModelResponse;
    } catch (error) {
      if (signal.aborted) throw this.timeoutError();
      // Processor/provider failures are typed, never a fabricated answer.
      // Never log the provider's raw message: it can carry request details
      // (including credentials) from the inference endpoint.
      this.logger.warn(
        `Tax-fact suggestion generation failed (${
          error instanceof Error ? error.name : 'non-error'
        })`,
      );
      throw new BadGatewayException({
        statusCode: 502,
        code: 'tax_suggestions_model_failed',
        retryable: true,
        message:
          'The suggestion model could not answer. Nothing was recorded — try again later.',
      });
    }
    if (signal.aborted) throw this.timeoutError();
    if (response.finishReason === 'content-filter') {
      throw new BadGatewayException({
        statusCode: 502,
        code: 'tax_suggestions_model_refused',
        retryable: false,
        message:
          'The AI model declined to read this document. Nothing was recorded.',
      });
    }
    if (response.finishReason === 'tripwire' || response.error) {
      this.logger.warn(
        `Tax-fact suggestion processing stopped (finishReason=${String(
          response.finishReason,
        )})`,
      );
      throw new BadGatewayException({
        statusCode: 502,
        code: 'tax_suggestions_model_failed',
        retryable: true,
        message:
          'AI processing stopped before an answer. Nothing was recorded — try again later.',
      });
    }
    const parsed = taxFactSuggestionsSchema.safeParse(response.object);
    if (!parsed.success) {
      this.logger.warn(
        `Tax-fact suggestion output failed validation: ${parsed.error.message}`,
      );
      throw new BadGatewayException({
        statusCode: 502,
        code: 'tax_suggestions_invalid_output',
        retryable: true,
        message:
          'The suggestion model returned an answer that does not match the contract. Nothing was recorded.',
      });
    }
    return parsed.data;
  }

  private timeoutError(): GatewayTimeoutException {
    return new GatewayTimeoutException({
      statusCode: 504,
      code: 'tax_suggestions_timeout',
      retryable: true,
      message:
        'The suggestion model did not answer in time. Nothing was recorded — try again.',
    });
  }

  // ── Verification ─────────────────────────────────────────────────────────

  /**
   * Verify and filter the validated output:
   * - a document reference must match the persisted OCR after layout normalization;
   * - an organization reference must be an allowlisted field with a recorded
   *   (non-null) value;
   * - recipient suggestions must also cite a document quote identifying the organization;
   * - a concrete recorded fact is dropped (an "unknown" recipient is not
   *   concrete).
   */
  private validateSuggestions(
    output: TaxFactSuggestions,
    context: LoadedContext,
  ): TaxFactSuggestions {
    const text = context.documentText ?? '';
    const recorded = context.expense.eu_vat_facts ?? {};
    const kept: TaxFactSuggestion[] = [];
    let unverifiable = 0;
    let alreadyRecorded = 0;
    for (const suggestion of output.suggestions) {
      if (
        !this.suggestionIsVerifiable(suggestion, text, context.organization)
      ) {
        // An unverifiable suggestion is OMITTED: one bad quote must not cost
        // the operator the valid ones, and a retry at temperature 0 would
        // return it again.
        unverifiable += 1;
        continue;
      }
      if (this.isRecorded(recorded, suggestion.field)) {
        alreadyRecorded += 1;
        continue;
      }
      kept.push(suggestion);
    }
    if (kept.length === 0) {
      return {
        suggestions: [],
        unavailableReason:
          unverifiable > 0
            ? 'The proposed facts could not be verified against this document and organization. Nothing was recorded — review the facts directly.'
            : alreadyRecorded > 0
              ? 'Every proposed fact is already recorded, so there is nothing to confirm.'
              : 'No suggestion could be grounded in this document and organization.',
      };
    }
    if (kept.length > MAX_SUGGESTIONS) {
      // Defensive: the schema already caps the array at the field count.
      throw new BadGatewayException({
        statusCode: 502,
        code: 'tax_suggestions_invalid_output',
        retryable: true,
        message: 'The suggestion model returned too many suggestions.',
      });
    }
    return { suggestions: kept };
  }

  /**
   * Grounding rules for one suggestion:
   * - every cited document quote must appear in the persisted OCR after
   *   whitespace/markdown normalization and be substantive;
   * - every cited organization field must be allowlisted with a real value;
   * - recipientStatus / receivingEstablishmentCountry need a document quote
   *   that identifies OUR organization as the buyer (name, VAT number or
   *   registry code); organization facts alone are not buyer evidence;
   * - a proposed country that cites organization.country must equal it.
   */
  private suggestionIsVerifiable(
    suggestion: TaxFactSuggestion,
    text: string,
    org: ModelOrganization,
  ): boolean {
    const documentEvidence = suggestion.evidence.filter(
      (e) => e.source === 'document',
    );
    const organizationEvidence = suggestion.evidence.filter(
      (e) => e.source === 'organization',
    );
    if (!this.organizationReferencesAreReal(organizationEvidence, org)) {
      return false;
    }
    if (
      !this.documentQuotesAreReal(
        documentEvidence.map((e) => e.reference),
        text,
      )
    ) {
      return false;
    }
    if (
      suggestion.field === 'recipientStatus' ||
      suggestion.field === 'receivingEstablishmentCountry'
    ) {
      // Buyer attribution: at least one quote must carry our identity.
      if (
        !documentEvidence.some((e) =>
          this.quoteIdentifiesOrganization(e.reference, org),
        )
      ) {
        return false;
      }
      if (
        suggestion.field === 'receivingEstablishmentCountry' &&
        organizationEvidence.some((e) => e.reference === 'country') &&
        suggestion.value !== org.country
      ) {
        return false;
      }
    }
    return true;
  }

  /**
   * Normalize markdown/whitespace for comparison ONLY: emphasis markers, table
   * separators and line breaks are layout, not substance. Substantive
   * characters (letters, digits, punctuation) are preserved.
   */
  private normalizeQuote(value: string): string {
    return value
      .normalize('NFKC')
      .replace(/[*_`~]+/g, ' ')
      .replace(/\|/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  private documentQuotesAreReal(quotes: string[], text: string): boolean {
    const normalizedText = this.normalizeQuote(text);
    return quotes.every((quote) => {
      const normalizedQuote = this.normalizeQuote(quote);
      return (
        normalizedQuote.length >= 8 && normalizedText.includes(normalizedQuote)
      );
    });
  }

  private organizationReferencesAreReal(
    evidence: { reference: OrganizationEvidenceField }[],
    org: ModelOrganization,
  ): boolean {
    return evidence.every(({ reference }) => {
      if (
        !(ORGANIZATION_EVIDENCE_FIELDS as readonly string[]).includes(reference)
      ) {
        return false;
      }
      const value = org[reference];
      return value !== null && value !== undefined && value !== '';
    });
  }

  /**
   * Does this document quote show OUR organization as the buyer? The identity
   * token is the organization's name or its VAT / registry identifier,
   * compared after NFKC + case folding with non-alphanumerics removed.
   */
  private quoteIdentifiesOrganization(
    quote: string,
    org: ModelOrganization,
  ): boolean {
    const identity = [
      ...this.identityTokens(org.name),
      ...this.identityTokens(org.vat_registration_number),
      ...this.identityTokens(org.registry_code),
    ];
    if (identity.length === 0) return false;
    const haystack = this.alphanumeric(quote);
    return identity.some((token) => haystack.includes(token));
  }

  private identityTokens(value: string | null): string[] {
    if (value === null) return [];
    const token = this.alphanumeric(value);
    return token.length >= 3 ? [token] : [];
  }

  private alphanumeric(value: string): string {
    return value
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '');
  }

  /**
   * The actual organization values behind the returned suggestions' citations,
   * filled by the SERVER from the captured organization row. Only cited
   * fields appear; an operator can check the model's claim against the value.
   */
  private withOrganizationEvidence(
    suggestions: TaxFactSuggestions,
    org: ModelOrganization,
    expenseContext: TaxFactSuggestionResponse['expenseContext'],
  ): TaxFactSuggestionResponse {
    const cited = new Set<OrganizationEvidenceField>();
    for (const suggestion of suggestions.suggestions) {
      for (const evidence of suggestion.evidence) {
        if (evidence.source === 'organization') {
          cited.add(evidence.reference);
        }
      }
    }
    if (cited.size === 0) return { ...suggestions, expenseContext };
    const organizationEvidence: Partial<
      Record<OrganizationEvidenceField, string | boolean>
    > = {};
    for (const field of cited) {
      const value = org[field];
      if (value !== null) organizationEvidence[field] = value;
    }
    return { ...suggestions, expenseContext, organizationEvidence };
  }

  private isRecorded(
    recorded: EuVatFacts,
    field: TaxFactSuggestion['field'],
  ): boolean {
    const value = recorded[field as keyof EuVatFacts];
    if (value === undefined || value === null) return false;
    // "unknown" is not a concrete answer: it may still be suggested.
    if (value === 'unknown') return false;
    return true;
  }
}
