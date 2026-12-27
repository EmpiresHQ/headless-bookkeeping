import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { normalizeIdentifier } from '../../entities/identifier-normalization';
import { OrganizationService } from '../../organization/organization.service';
import { Organization } from '../../organization/types';
import { Pass2Enrichment, TriageResult } from '../../triage/types';
import { parseClassificationOutput } from '../classification-output';
import { reconcileClassification } from '../classification-reconciliation';
import {
  ANALYSIS_STEP_TIMEOUT_MS,
  CLASSIFICATION_MAX_ATTEMPTS,
} from '../generation-limits';
import { MastraService } from '../mastra.service';
import {
  Pass2FailureCategory,
  isModelRefusal,
  processorFailure,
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
  Party,
  documentExtractionWireSchema,
  normalizeExtraction,
  documentTriageOutputSchema,
  earlyExit,
} from './analysis-output';
import { DocumentPagesService, PagesOutcome } from './document-pages.service';
import {
  assembleClassification,
  classificationJudgementSchema,
  DocumentKind,
  documentKind,
  LineCategory,
  registrationKey,
} from './classification-assembly';
import {
  linesTotalMismatch,
  reportsTotalsContradiction,
  totalsMismatchReason,
  withTotalsContradiction,
} from './totals-check';
import {
  AnalysisInput,
  AnalysisPage,
  EXTRACTION_STEP,
  SessionMessage,
  TRIAGE_STEP,
  assistantTurn,
  classificationStep,
  documentMessage,
  rejectionMessage,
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
  /** The model's reply text as sent, for reading what it spent tokens on. */
  output?: string;
}

export interface AnalysisTrace {
  /** What the session read; null when the document never got that far. */
  source: AnalysisInput['kind'] | null;
  pages: number;
  steps: AnalysisStepTrace[];
}

export type { LineCategory };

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
 *   3. classification  → judgement only: categories (document and lines) and
 *                        EU place-of-supply facts; the application assembles
 *                        the Pass 2 TriageResult from steps 1–3
 *
 * The assembled result passes the same reconciliation as Pass 2, so it can
 * feed today's routing unchanged. Not wired into intake yet: the ADR's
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
    return this.analyseInput({ kind: 'images', pages });
  }

  async analyseInput(input: AnalysisInput): Promise<DocumentAnalysisOutcome> {
    const trace: AnalysisTrace = {
      source: input.kind,
      pages: input.kind === 'images' ? input.pages.length : input.pageCount,
      steps: [],
    };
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
        const signal = AbortSignal.timeout(ANALYSIS_STEP_TIMEOUT_MS);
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
            // 'warn': a reply that misses the schema comes back as text and
            // is judged by our own parse below, so it is a rejected attempt
            // that is retried, not a thrown error that ends the step.
            structuredOutput: { schema, errorStrategy: 'warn' },
            modelSettings: { temperature: 0, maxOutputTokens },
            abortSignal: signal,
          });
          entry.ms = Date.now() - started;
          entry.finishReason = (response.finishReason as string) ?? null;
          entry.usage = response.usage ?? null;
          if (typeof response.text === 'string') entry.output = response.text;
          return { response, signal };
        } catch (error) {
          entry.ms = Date.now() - started;
          entry.rejected = String(error);
          return { error, signal };
        }
      };

    /**
     * Run one step with bounded retries. A rejected answer is shown back to
     * the model with the reason, after the step's message: at temperature 0
     * (and behind a response cache) the same request returns the same wrong
     * answer. The correction is a suffix, so the cached prefix still holds,
     * and only the accepted answer joins the session.
     */
    const step = async <T, R = T>(
      name: AnalysisStepName,
      message: string,
      schema: z.ZodType<T>,
      opts: {
        maxOutputTokens: number;
        session: SessionMessage[];
        attempts?: number;
        /** Further checks on a schema-valid answer: a value, or why not. */
        accept?: (
          value: T,
          attempt: { last: boolean },
        ) => { ok: true; value: R } | { ok: false; reason: string };
      },
    ): Promise<StepResult<R>> => {
      let last: Omit<Failure, 'trace'> = {
        ok: false,
        category: 'invalid-output',
        detail: `No ${name} answer`,
      };
      let correction: SessionMessage[] = [];
      const attempts = opts.attempts ?? STEP_MAX_ATTEMPTS;
      for (let attempt = 1; attempt <= attempts; attempt++) {
        const out = await run(name, attempt)(
          [...opts.session, { role: 'user', content: message }, ...correction],
          schema,
          opts.maxOutputTokens,
        );
        const entry = trace.steps[trace.steps.length - 1];
        if (out.signal.aborted) {
          return {
            ok: false,
            failure: {
              ok: false,
              category: 'timeout',
              detail: `The AI did not finish the ${name} step within ${ANALYSIS_STEP_TIMEOUT_MS / 60_000} minutes. Retry when the model server is less busy.`,
            },
          };
        }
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
        const parsed = schema.safeParse(
          response.object ?? parseJsonText(response.text),
        );
        const accepted: { ok: true; value: R } | { ok: false; reason: string } =
          !parsed.success
            ? { ok: false, reason: zodIssues(parsed.error) }
            : opts.accept
              ? opts.accept(parsed.data, { last: attempt === attempts })
              : { ok: true, value: parsed.data as unknown as R };
        if (!accepted.ok) {
          entry.rejected = accepted.reason.slice(0, 500);
          last = {
            ok: false,
            category: 'invalid-output',
            detail: `Invalid ${name} answer: ${accepted.reason}`,
          };
          correction = [
            assistantTurn(response),
            { role: 'user', content: rejectionMessage(accepted.reason) },
          ];
          continue;
        }
        return {
          ok: true,
          value: accepted.value,
          answer: assistantTurn(response),
        };
      }
      return { ok: false, failure: last };
    };

    const session: SessionMessage[] = [documentMessage(input)];

    // ── Step 1: triage → early exit ──────────────────────────────
    const triage = await step(
      'triage',
      TRIAGE_STEP,
      documentTriageOutputSchema,
      { maxOutputTokens: TRIAGE_MAX_TOKENS, session },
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
      documentExtractionWireSchema,
      {
        maxOutputTokens: EXTRACTION_MAX_TOKENS,
        session,
        accept: (wire, { last }) => {
          const x = normalizeExtraction(wire);
          const mismatch = linesTotalMismatch(x);
          if (!mismatch || reportsTotalsContradiction(x)) {
            return { ok: true, value: x };
          }
          // Re-read while attempts remain; then the mismatch stands as an issue.
          if (!last) {
            return { ok: false, reason: totalsMismatchReason(mismatch) };
          }
          return { ok: true, value: withTotalsContradiction(x, mismatch) };
        },
      },
    );
    if (!extraction.ok) return fail(extraction.failure);
    session.push({ role: 'user', content: EXTRACTION_STEP }, extraction.answer);
    const extracted = extraction.value;

    // ── Application: direction, kind and deterministic supplier lookup ──
    const direction = sellerIsOrganization(extracted.seller, org)
      ? 'outgoing'
      : 'incoming';
    const kind = documentKind(triage.value.document_class, direction);
    const evidence = evidenceFromExtraction(extracted, kind);
    let context: TriageContext = {
      supplier: { resolution: 'unmatched' },
      classificationMemory: [],
    };
    if (kind === 'new_expense') {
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

    // ── Step 3: classification (judgement only) ──────────────────
    const categoryKeys = await this.mastra.documentAnalysisCategoryKeys();
    const message = classificationStep({
      kind,
      direction,
      supplier:
        context.supplier.resolution === 'matched'
          ? { name: context.supplier.name, country: context.supplier.country }
          : null,
      pastCategories: context.classificationMemory,
    });
    let missing: 'total' | 'date' | null = null;
    const answer = await step(
      'classification',
      message,
      classificationJudgementSchema(categoryKeys),
      {
        maxOutputTokens: CLASSIFICATION_MAX_TOKENS,
        session,
        attempts: CLASSIFICATION_MAX_ATTEMPTS,
        accept: (judgement) => {
          const assembled = assembleClassification({
            documentClass: triage.value.document_class,
            kind,
            direction,
            extraction: extracted,
            context,
            judgement,
            org,
          });
          if (!assembled.ok) {
            if ('missing' in assembled) {
              missing = assembled.missing;
              return { ok: true, value: null };
            }
            return { ok: false, reason: assembled.reason };
          }
          const parsed = parseClassificationOutput(assembled.candidate);
          if (!parsed.success) {
            return { ok: false, reason: zodIssues(parsed.error) };
          }
          const invalid = reconcileClassification(
            parsed.data,
            evidence,
            context,
          );
          if (invalid) return { ok: false, reason: invalid };
          return {
            ok: true,
            value: {
              result: parsed.data,
              lineCategories: judgement.line_categories,
            },
          };
        },
      },
    );
    if (!answer.ok) {
      this.logger.warn(
        `Document analysis classification failed: ${answer.failure.detail}`,
      );
      return fail(answer.failure);
    }
    if (!answer.value) {
      // The document does not print what the books need; no retry helps.
      return fail({
        ok: false,
        category: 'evidence-invalid',
        detail:
          missing === 'date'
            ? 'the document prints no invoice or supply date'
            : 'the document prints no total to book',
      });
    }
    const { lineCategories } = answer.value;
    // Totals that disagree with the lines are not booked unseen.
    const result = reportsTotalsContradiction(extracted)
      ? { ...answer.value.result, confidence: 0 }
      : answer.value.result;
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

  private async analysePrepared(
    pages: PagesOutcome,
  ): Promise<DocumentAnalysisOutcome> {
    if (!pages.ok) {
      return {
        ok: false,
        category: 'pages-failed',
        detail: pages.detail,
        trace: { source: null, pages: 0, steps: [] },
      };
    }
    return this.analyseInput(pages.input);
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
  kind: DocumentKind,
): TriageEvidence {
  const seller = extraction.seller;
  return {
    kind,
    category: null,
    evidence:
      kind === 'new_expense'
        ? {
            registrationKey: registrationKey(seller),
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

/** A reply Mastra did not accept as the schema's object: its raw JSON. */
function parseJsonText(text: unknown): unknown {
  if (typeof text !== 'string') return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** Zod issues as one line the model can act on: path and message. */
function zodIssues(error: z.ZodError): string {
  const issues = error.issues.slice(0, MAX_REPORTED_ISSUES).map((i) => {
    const path = i.path.join('.') || '(root)';
    // An enum issue lists every option (≈250 country codes): the model sees
    // the allowed values in the grammar anyway, the list only costs tokens.
    const message =
      i.code === 'invalid_value' ? 'not one of the allowed values' : i.message;
    return `${path}: ${message.slice(0, 160)}`;
  });
  const more = error.issues.length - issues.length;
  return issues.join('; ') + (more > 0 ? `; and ${more} more` : '');
}

/** Problems named in one rejection message, so it stays a short suffix. */
const MAX_REPORTED_ISSUES = 8;
