import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { normalizeIdentifier } from '../../entities/identifier-normalization';
import { OrganizationService } from '../../organization/organization.service';
import { Organization } from '../../organization/types';
import { Pass2Enrichment, TriageResult } from '../../triage/types';
import {
  classificationOutputSchema,
  parseClassificationOutput,
} from '../classification-output';
import { reconcileClassification } from '../classification-reconciliation';
import {
  AI_REQUEST_TIMEOUT_MS,
  CLASSIFICATION_MAX_ATTEMPTS,
} from '../generation-limits';
import { MastraService } from '../mastra.service';
import {
  Pass2FailureCategory,
  isModelRefusal,
  processorFailure,
  timeoutFailure,
} from '../pass2-agent.service';
import {
  TriageContext,
  TriageEvidence,
  enrichmentFromContext,
} from '../triage-context';
import {
  DocumentExtractionOutput,
  DocumentTriageOutput,
  EarlyExitReason,
  MAX_LINES,
  Party,
  documentExtractionOutputSchema,
  documentTriageOutputSchema,
  earlyExit,
} from './analysis-output';
import { DocumentPagesService, PagesOutcome } from './document-pages.service';
import {
  AnalysisPage,
  EXTRACTION_STEP,
  SessionMessage,
  TRIAGE_STEP,
  assistantTurn,
  classificationStep,
  pagesMessage,
} from './session-messages';

/** Attempts for the triage and extraction steps (classification has its own). */
const STEP_MAX_ATTEMPTS = 2;
const TRIAGE_MAX_TOKENS = 512;
const EXTRACTION_MAX_TOKENS = 8192;
const CLASSIFICATION_MAX_TOKENS = 4096;

export type AnalysisStepName = 'triage' | 'extraction' | 'classification';

/** One model request of the session, for provenance and latency analysis. */
export interface AnalysisStepTrace {
  step: AnalysisStepName;
  attempt: number;
  ms: number;
  finishReason: string | null;
  usage: unknown;
  /** Why this attempt was not accepted; absent when it was. */
  rejected?: string;
}

export interface AnalysisTrace {
  pages: number;
  steps: AnalysisStepTrace[];
}

export interface LineCategory {
  line_index: number;
  category: string;
  confidence: number;
  explanation: string;
}

export type DocumentAnalysisOutcome =
  /** Step 1 decided the file is not to be analysed further. */
  | {
      ok: true;
      status: 'early-exit';
      reason: EarlyExitReason;
      triage: DocumentTriageOutput;
      trace: AnalysisTrace;
    }
  /** The full session ran: the result has the same contract as Pass 2's. */
  | {
      ok: true;
      status: 'classified';
      result: TriageResult;
      enrichment: Pass2Enrichment;
      triage: DocumentTriageOutput;
      extraction: DocumentExtractionOutput;
      lineCategories: LineCategory[];
      direction: 'incoming' | 'outgoing';
      trace: AnalysisTrace;
    }
  | {
      ok: false;
      category: Pass2FailureCategory | 'pages-failed';
      detail: string;
      trace: AnalysisTrace;
    };

type Failure = Extract<DocumentAnalysisOutcome, { ok: false }>;

type StepResult<T> =
  | { ok: true; value: T; answer: SessionMessage }
  | { ok: false; failure: Omit<Failure, 'trace'> };

/**
 * The vision document-analysis session (ADR-0046): one conversation with one
 * vision-capable model per document. The page images are sent once; each step
 * is appended to the conversation so the server can reuse the encoded pages.
 *
 *   1. triage          → document class, concerns us → early exit
 *   2. extraction      → parties, lines, totals, payment, issues
 *      (application)   → direction from the parties, deterministic supplier
 *                        lookup; the model never supplies a database id
 *   3. classification  → the Pass 2 TriageResult contract + per-line categories
 *
 * The output of step 3 passes the same reconciliation as Pass 2, so the result
 * can feed today's routing unchanged. Not wired into intake yet: the ADR's
 * migration runs a labelled sample through both paths first.
 */
@Injectable()
export class DocumentAnalysisService {
  private readonly logger = new Logger(DocumentAnalysisService.name);

  constructor(
    private readonly mastra: MastraService,
    private readonly pagesService: DocumentPagesService,
    private readonly organizations: OrganizationService,
  ) {}

  async analyseDocument(documentId: number): Promise<DocumentAnalysisOutcome> {
    return this.analysePrepared(await this.pagesService.pagesFor(documentId));
  }

  async analyseFile(
    buffer: Buffer,
    mimeType: string,
  ): Promise<DocumentAnalysisOutcome> {
    return this.analysePrepared(
      await this.pagesService.pagesOf(buffer, mimeType),
    );
  }

  async analysePages(pages: AnalysisPage[]): Promise<DocumentAnalysisOutcome> {
    const trace: AnalysisTrace = { pages: pages.length, steps: [] };
    const fail = (f: Omit<Failure, 'trace'>): Failure => ({ ...f, trace });

    const org = await this.organizations.getOrganization();
    let agent: Awaited<ReturnType<MastraService['buildDocumentAnalysisAgent']>>;
    try {
      agent = await this.mastra.buildDocumentAnalysisAgent();
    } catch (error) {
      return fail({
        ok: false,
        category: 'agent-unavailable',
        detail: `Document analysis agent unavailable: ${String(error)}`,
      });
    }
    const run =
      (step: AnalysisStepName, attempt: number) =>
      async <T>(
        messages: SessionMessage[],
        schema: z.ZodType<T>,
        maxOutputTokens: number,
      ) => {
        const signal = AbortSignal.timeout(AI_REQUEST_TIMEOUT_MS);
        const started = Date.now();
        const entry: AnalysisStepTrace = {
          step,
          attempt,
          ms: 0,
          finishReason: null,
          usage: null,
        };
        trace.steps.push(entry);
        try {
          const response = await agent.generate(messages, {
            structuredOutput: { schema },
            modelSettings: { temperature: 0, maxOutputTokens },
            abortSignal: signal,
          });
          entry.ms = Date.now() - started;
          entry.finishReason = (response.finishReason as string) ?? null;
          entry.usage = response.usage ?? null;
          return { response, signal };
        } catch (error) {
          entry.ms = Date.now() - started;
          entry.rejected = String(error);
          return { error, signal };
        }
      };

    /** Run one step with bounded retries; a failed attempt is never appended. */
    const step = async <T>(
      name: AnalysisStepName,
      message: string,
      schema: z.ZodType<T>,
      maxOutputTokens: number,
      session: SessionMessage[],
      attempts = STEP_MAX_ATTEMPTS,
    ): Promise<StepResult<T>> => {
      let last: Omit<Failure, 'trace'> = {
        ok: false,
        category: 'invalid-output',
        detail: `No ${name} answer`,
      };
      for (let attempt = 1; attempt <= attempts; attempt++) {
        const out = await run(name, attempt)(
          [...session, { role: 'user', content: message }],
          schema,
          maxOutputTokens,
        );
        const entry = trace.steps[trace.steps.length - 1];
        if (out.signal.aborted) return { ok: false, failure: timeoutFailure() };
        if ('error' in out) {
          last = {
            ok: false,
            category: 'transient',
            detail: `${name} failed: ${String(out.error)}`,
          };
          continue;
        }
        const response = out.response;
        const stopped = processorFailure(response);
        if (stopped) return { ok: false, failure: stopped };
        if (isModelRefusal(response.finishReason)) {
          return {
            ok: false,
            failure: {
              ok: false,
              category: 'model-refusal',
              detail: 'The AI model declined to read this file',
            },
          };
        }
        const parsed = schema.safeParse(response.object);
        if (!parsed.success) {
          entry.rejected = parsed.error.message.slice(0, 500);
          last = {
            ok: false,
            category: 'invalid-output',
            detail: `Invalid ${name} answer: ${parsed.error.message}`,
          };
          continue;
        }
        return {
          ok: true,
          value: parsed.data,
          answer: assistantTurn(response),
        };
      }
      return { ok: false, failure: last };
    };

    const session: SessionMessage[] = [pagesMessage(pages)];

    // ── Step 1: triage → early exit ──────────────────────────────
    const triage = await step(
      'triage',
      TRIAGE_STEP,
      documentTriageOutputSchema,
      TRIAGE_MAX_TOKENS,
      session,
    );
    if (!triage.ok) return fail(triage.failure);
    session.push({ role: 'user', content: TRIAGE_STEP }, triage.answer);
    const exit = earlyExit(triage.value);
    if (exit.exit) {
      return {
        ok: true,
        status: 'early-exit',
        reason: exit.reason,
        triage: triage.value,
        trace,
      };
    }

    // ── Step 2: extraction ───────────────────────────────────────
    const extraction = await step(
      'extraction',
      EXTRACTION_STEP,
      documentExtractionOutputSchema,
      EXTRACTION_MAX_TOKENS,
      session,
    );
    if (!extraction.ok) return fail(extraction.failure);
    session.push({ role: 'user', content: EXTRACTION_STEP }, extraction.answer);
    const extracted = extraction.value;

    // ── Application: direction and deterministic supplier lookup ──
    const direction = sellerIsOrganization(extracted.seller, org)
      ? 'outgoing'
      : 'incoming';
    const evidence = evidenceFromExtraction(extracted, direction);
    let context: TriageContext = {
      supplier: { resolution: 'unmatched' },
      classificationMemory: [],
    };
    if (evidence.kind === 'new_expense') {
      try {
        context = await this.lookupSeller(extracted.seller);
      } catch (error) {
        // A failed lookup is never read as "no supplier found".
        return fail({
          ok: false,
          category: 'context-failed',
          detail: `Supplier lookup failed: ${String(error)}`,
        });
      }
    }

    // ── Step 3: classification ───────────────────────────────────
    const stepInput = await this.mastra.resolveDocumentAnalysisClassification({
      iban: org.iban,
      name: org.name,
      vatNumber: org.vat_registration_number,
      directionHint: direction,
    });
    const lineCategorySchema = z
      .object({
        line_index: z.number().int().min(0),
        category: stepInput.categoryKeys.length
          ? z.enum(stepInput.categoryKeys as [string, ...string[]])
          : z.string(),
        confidence: z.number().min(0).max(1),
        explanation: z.string().max(300),
      })
      .strict();
    const schema = classificationOutputSchema.extend({
      line_categories: z.array(lineCategorySchema).max(MAX_LINES),
    });
    const message = classificationStep({
      rules: stepInput.rules,
      applicationData: { extractedEvidence: evidence, lookupContext: context },
      categoryKeys: stepInput.categoryKeys,
    });
    let failure: Omit<Failure, 'trace'> = {
      ok: false,
      category: 'invalid-output',
      detail: 'No classification',
    };
    for (let attempt = 1; attempt <= CLASSIFICATION_MAX_ATTEMPTS; attempt++) {
      const answer = await step(
        'classification',
        message,
        schema,
        CLASSIFICATION_MAX_TOKENS,
        session,
        1,
      );
      if (!answer.ok) {
        if (answer.failure.category !== 'invalid-output') {
          return fail(answer.failure);
        }
        failure = answer.failure;
        continue;
      }
      const { line_categories: lineCategories, ...triageShape } = answer.value;
      const parsed = parseClassificationOutput(triageShape);
      if (!parsed.success) {
        failure = {
          ok: false,
          category: 'invalid-output',
          detail: parsed.error.message,
        };
        continue;
      }
      const result = parsed.data;
      const invalid = reconcileClassification(result, evidence, context);
      if (invalid) {
        trace.steps[trace.steps.length - 1].rejected = invalid;
        failure = { ok: false, category: 'invalid-output', detail: invalid };
        continue;
      }
      return {
        ok: true,
        status: 'classified',
        result,
        enrichment: enrichmentFromContext(evidence, context),
        triage: triage.value,
        extraction: extracted,
        lineCategories: result.kind === 'new_expense' ? lineCategories : [],
        direction,
        trace,
      };
    }
    this.logger.warn(
      `Document analysis classification failed: ${failure.detail}`,
    );
    return fail(failure);
  }

  private async analysePrepared(
    pages: PagesOutcome,
  ): Promise<DocumentAnalysisOutcome> {
    if (!pages.ok) {
      return {
        ok: false,
        category: 'pages-failed',
        detail: pages.detail,
        trace: { pages: 0, steps: [] },
      };
    }
    return this.analysePages(pages.pages);
  }

  /** Look the seller up by its VAT number, then by its registry number. */
  private async lookupSeller(seller: Party): Promise<TriageContext> {
    let context: TriageContext | null = null;
    for (const key of [seller.vat_number, seller.registration_number]) {
      if (!nonBlank(key)) continue;
      context = await this.mastra.resolveSupplierContext({
        registrationKey: key,
        country: seller.country,
      });
      if (context.supplier.resolution === 'matched') return context;
    }
    return (
      context ?? {
        supplier: { resolution: 'unmatched' },
        classificationMemory: [],
      }
    );
  }
}

/**
 * Direction is the application's decision (ADR-0046): the document is ours
 * (outgoing) when the extracted SELLER carries one of the organization's
 * strong identifiers — VAT number, registry code or IBAN. The model's reading
 * of the parties is input, not the decision. A seller with no identifier at
 * all is never taken to be us.
 */
export function sellerIsOrganization(
  seller: Party,
  org: Pick<Organization, 'vat_registration_number' | 'registry_code' | 'iban'>,
): boolean {
  // normalizeIdentifier returns null for a blank value: two blanks must
  // never count as the same identifier.
  const same = (a: string | null, b: string | null) => {
    const na = a ? normalizeIdentifier('registration_key', a) : null;
    const nb = b ? normalizeIdentifier('registration_key', b) : null;
    return na != null && na === nb;
  };
  const sameIban = (a: string | null, b: string | null) =>
    !!a && !!b && compactIban(a) !== '' && compactIban(a) === compactIban(b);
  return (
    same(seller.vat_number, org.vat_registration_number) ||
    same(seller.registration_number, org.registry_code) ||
    sameIban(seller.iban, org.iban)
  );
}

function nonBlank(value: string | null): string | null {
  return value != null && value.trim() !== '' ? value : null;
}

function compactIban(iban: string): string {
  return iban.replace(/\s+/g, '').toUpperCase();
}

/**
 * The Pass 2 evidence shape, read from the extraction: what the shared
 * reconciliation and lookup contract consume. The registration key prefers the
 * seller's VAT number, as the Pass 2 evidence contract does.
 */
export function evidenceFromExtraction(
  extraction: DocumentExtractionOutput,
  direction: 'incoming' | 'outgoing',
): TriageEvidence {
  const kind: TriageEvidence['kind'] =
    direction === 'outgoing'
      ? 'new_sales_invoice'
      : extraction.document_type === 'credit_note'
        ? 'correction'
        : 'new_expense';
  const seller = extraction.seller;
  return {
    kind,
    category: null,
    evidence:
      kind === 'new_expense'
        ? {
            registrationKey:
              nonBlank(seller.vat_number) ??
              nonBlank(seller.registration_number),
            name: seller.name,
            country: seller.country,
            goodsVsServices: 'unknown',
          }
        : {
            registrationKey: null,
            name: null,
            country: null,
            goodsVsServices: 'unknown',
          },
  };
}
