import {
  classificationOutputSchema,
  parseClassificationOutput,
} from './classification-output';
import {
  AI_REQUEST_TIMEOUT_MS,
  CLASSIFICATION_MAX_ATTEMPTS,
  EVIDENCE_MAX_ATTEMPTS,
} from './generation-limits';
import { normalizeIdentifier } from '../entities/identifier-normalization';
import { withCanonicalLabelValueView } from '../intake/label-value-view';
import {
  enrichmentFromContext,
  triageEvidenceSchema,
  triageContextSchema,
  triageRelevanceSchema,
  TriageEvidence,
  TriageContext,
} from './triage-context';
import { Injectable, Logger } from '@nestjs/common';
import { MastraService } from './mastra.service';
import {
  triageResultSchema,
  TriageResult,
  Pass2Enrichment,
} from '../triage/types';
import { OrgIdentity } from './triage-instructions';
import {
  assistantTurn,
  classificationStepMessage,
  documentMessage,
  evidenceStepMessage,
  relevanceStepMessage,
  TriageMessage,
  TriageStepInstructions,
} from './triage-session';

/** A validated gate rejection: the normal not_a_document classification the
 *  workflow routes to needs_triage with the standard human reason. Built via
 *  parse so every safely-defaultable field (currency, outgoing_signals,
 *  document_type) carries the same defaults as a model-produced rejection. */
function gateRejectedResult(): TriageResult {
  return triageResultSchema.parse({
    kind: 'not_a_document',
    gross_amount: 0,
    vat_amount: 0,
    tax_point_date: '',
    category: '',
  });
}

function isModelRefusal(finishReason: unknown): boolean {
  // Mastra tripwire is a processor abort, including timeouts and invalid JSON.
  // Only the provider's explicit content filter is evidence of refusal.
  return finishReason === 'content-filter';
}

function timeoutFailure(): Pass2Failure {
  return {
    ok: false,
    category: 'timeout',
    detail:
      'The AI did not finish within 10 minutes. Retry AI classification when the model server is less busy.',
  };
}

function processorFailure(response: {
  finishReason?: unknown;
  tripwire?: { reason?: string };
}): Pass2Failure | undefined {
  if (response.finishReason !== 'tripwire') return undefined;
  return {
    ok: false,
    category: 'transient',
    detail:
      'AI processing stopped: ' +
      (response.tripwire?.reason ?? 'Processor tripwire triggered'),
  };
}

/**
 * A strict-schema validation failure that is EXACTLY a failed purchase
 * total (issue #405): the raw object is an explicit attempted INCOMING
 * PURCHASE (`kind: 'new_expense'`, a postable purchase `document_type` —
 * invoice or receipt) whose `gross_amount` is missing/empty (undefined, null
 * or empty string), with NO other shape errors. Only that narrow shape is
 * failed extracted AMOUNT evidence — a typed `evidence-invalid` with a plain
 * reason. Everything else — `{}`, a non-purchase kind, a non-postable
 * proforma/order confirmation, a nonempty-but-wrong value, or a missing
 * total WITH other shape errors — keeps the ordinary invalid-output bounded
 * retries, and refusals keep their own precedence above.
 */
function isFailedPurchaseTotal(
  object: unknown,
  issues: readonly { path: readonly PropertyKey[]; code: string }[],
): boolean {
  if (typeof object !== 'object' || object === null) return false;
  const {
    kind,
    document_type: documentType,
    gross_amount: gross,
  } = object as Record<string, unknown>;
  if (kind !== 'new_expense') return false;
  if (documentType !== 'invoice' && documentType !== 'receipt') return false;
  if (gross !== undefined && gross !== null && gross !== '') return false;
  return (
    issues.length > 0 &&
    issues.every(
      (issue) =>
        issue.path.length === 1 &&
        issue.path[0] === 'gross_amount' &&
        issue.code === 'invalid_type',
    )
  );
}

/** Plain-language operator reason for a refused generation. Never carries
 *  validation-stack or finish-reason detail — the operator can only retry once
 *  (the intake Retry AI path) or archive the file as not a business document. */
const MODEL_REFUSAL_DETAIL =
  'The AI model declined to read this file, so automatic classification did not run';

/** Legacy enrichment categories remain readable for persisted intake findings. */
export type Pass2FailureCategory =
  | 'agent-unavailable'
  | 'enrichment-failed'
  | 'enrichment-incomplete'
  | 'enrichment-tool-not-called'
  | 'evidence-invalid'
  | 'model-refusal'
  | 'context-failed'
  | 'invalid-output'
  | 'transient'
  | 'timeout';

/** A successfully validated Pass-2 classification. */
export interface Pass2Success {
  ok: true;
  result: TriageResult;
  enrichment?: Pass2Enrichment;
}

/** A Pass-2 failure carrying an explicit, observable category. */
export interface Pass2Failure {
  ok: false;
  category: Pass2FailureCategory;
  /** Human-readable detail (last error message, if any). */
  detail: string;
  /**
   * Typed sub-cause for category `evidence-invalid` (issue #405): a failed
   * PURCHASE TOTAL. Set only by the amount-observing seam; the workflow
   * threads it into the IntakeFailure so only the amount path lands in the
   * typed evidence_invalid UI, never generic evidence-schema failures.
   */
  cause?: 'purchase-total';
}

/** Discriminated outcome of a Pass-2 classification attempt. */
export type Pass2Outcome = Pass2Success | Pass2Failure;

/**
 * Optional context passed from the intake pipeline into Pass-2 classify().
 * When provided, the agent instructions are augmented with the organization's
 * identity and the pre-decided document direction so the LLM can accurately
 * set `document_type`, `kind`, `customer_proposal`, and `outgoing_signals`.
 *
 * When absent, classify() behavior is identical to before (backward compatible).
 * A later task wires the real context from the intake workflow; this interface
 * keeps Task 8 decoupled from that wiring.
 */
export interface Pass2Context {
  orgContext: OrgIdentity;
  directionHint: 'incoming' | 'outgoing';
}

/**
 * Relevance gate → extract evidence → application lookup → tool-free
 * classification, as ONE conversation per document (ADR-0046): every request
 * starts with the same system prompt and document turn, so they are prefilled
 * once. The gate branches off that prefix and is never carried forward (its
 * rules contradict the later steps', issue #406); classification extends the
 * evidence request. Only a successful evidence answer is carried forward; a
 * retried or failed attempt never enters the conversation.
 */
@Injectable()
export class Pass2AgentService {
  private readonly logger = new Logger(Pass2AgentService.name);
  constructor(private readonly mastraService: MastraService) {}

  async classify(markdown: string, ctx?: Pass2Context): Promise<Pass2Outcome> {
    // Layout-tolerant document view (issue #405): a columnar PDF text layer
    // glues each field's value to the label that FOLLOWS it in one text run
    // (`5001799762Arve number:`), so a label-anchored extraction takes the
    // NEXT field's value (the date) as the invoice number and reads no total.
    // The canonical view re-associates every glued value with its own label
    // and PRECEDES the preserved raw text. It is the session's one document
    // turn, so every step — the relevance gate included — reads the same
    // bytes; the raw OCR artifact stays persisted untouched (ADR-0024). Text
    // with no glued junction is passed through byte-for-byte.
    const documentText = withCanonicalLabelValueView(markdown);
    const org: OrgIdentity | undefined = ctx?.orgContext;
    const direction = ctx?.directionHint;
    // The conversation so far. Starts with the document; the evidence step
    // appends its instruction and the model's own answer.
    const session: TriageMessage[] = [documentMessage(documentText)];
    // ── Cheap application-owned relevance gate (issue #406) ───────
    // Run BEFORE the expensive enrichment/classification pipeline so obvious
    // non-business files (privacy policies, terms of sale, marketing — the
    // production documents 272/273 class of input) never reach it. Only a
    // VALIDATED explicit `not_a_document` rejection short-circuits with the
    // normal not_a_document routing; anything else (accepted, ambiguous,
    // refused, failed gate) proceeds to the full pipeline, so the gate can
    // never fabricate a classification and order/proforma/non-postable routing
    // invariants are preserved downstream.
    if ((await this.relevanceGate(session, org)) === 'reject') {
      return { ok: true, result: gateRejectedResult() };
    }
    let extractionAgent: Awaited<
      ReturnType<MastraService['buildTriageEnrichmentAgent']>
    >;
    let steps: TriageStepInstructions;
    try {
      steps = await this.mastraService.resolveTriageStepInstructions();
      extractionAgent =
        await this.mastraService.buildTriageEnrichmentAgent(org);
    } catch (error) {
      return {
        ok: false,
        category: 'agent-unavailable',
        detail: `evidence agent unavailable: ${String(error)}`,
      };
    }
    const evidenceStep = evidenceStepMessage(steps, direction);
    let evidence: TriageEvidence | undefined;
    let evidenceFailure: Pass2Failure = {
      ok: false,
      category: 'evidence-invalid',
      detail: 'No evidence',
    };
    for (let attempt = 0; attempt < EVIDENCE_MAX_ATTEMPTS; attempt++) {
      const signal = AbortSignal.timeout(AI_REQUEST_TIMEOUT_MS);
      try {
        const response = await extractionAgent.generate(
          [...session, evidenceStep],
          {
            structuredOutput: { schema: triageEvidenceSchema },
            modelSettings: { temperature: 0, maxOutputTokens: 4096 },
            abortSignal: signal,
          },
        );
        if (signal.aborted) return timeoutFailure();
        const stopped = processorFailure(response);
        if (stopped) return stopped;
        // A recognized refusal takes PRECEDENCE over parsing and error
        // handling (issue #406): a refused generation must never become
        // accepted evidence, and must not be flattened into a provider
        // error or a schema-validation failure. No retry — it will refuse
        // again.
        if (isModelRefusal(response.finishReason)) {
          this.logger.warn(
            `Evidence extraction refused by the model (finishReason=${response.finishReason})`,
          );
          return {
            ok: false,
            category: 'model-refusal',
            detail: MODEL_REFUSAL_DETAIL,
          };
        }
        if (response.error) throw response.error;
        const parsed = triageEvidenceSchema.safeParse(response.object);
        if (parsed.success) {
          evidence = parsed.data;
          session.push(evidenceStep, assistantTurn(response));
          break;
        }
        evidenceFailure = {
          ok: false,
          category: 'evidence-invalid',
          detail: `Invalid extracted evidence (finishReason=${response.finishReason ?? 'unknown'}): ${parsed.error.message}`,
        };
      } catch (error) {
        if (signal.aborted) return timeoutFailure();
        evidenceFailure = {
          ok: false,
          category: 'enrichment-failed',
          detail: `Evidence extraction failed: ${String(error)}`,
        };
      }
    }
    if (!evidence) return evidenceFailure;

    let context: TriageContext;
    try {
      context = triageContextSchema.parse(
        await this.mastraService.resolveTriageContext(evidence),
      );
    } catch (error) {
      // Never interpret a failed lookup/invalid response as "no supplier found".
      return {
        ok: false,
        category: 'context-failed',
        detail: `Context retrieval failed: ${String(error)}`,
      };
    }
    if (
      evidence.kind === 'new_expense' &&
      context.supplier.resolution === 'unmatched' &&
      !evidence.evidence.country
    ) {
      return {
        ok: false,
        category: 'context-failed',
        detail: 'Supplier country missing; manual triage required',
      };
    }
    const enrichment = enrichmentFromContext(evidence, context);
    let agent: Awaited<
      ReturnType<MastraService['buildTriageClassificationAgent']>
    >;
    try {
      agent = await this.mastraService.buildTriageClassificationAgent(org);
    } catch (error) {
      return {
        ok: false,
        category: 'agent-unavailable',
        detail: `Classification agent unavailable: ${String(error)}`,
      };
    }
    const classificationStep = classificationStepMessage(
      steps,
      evidence,
      context,
      direction,
    );
    let failure: Pass2Failure = {
      ok: false,
      category: 'invalid-output',
      detail: 'No classification',
    };
    for (let attempt = 0; attempt < CLASSIFICATION_MAX_ATTEMPTS; attempt++) {
      const signal = AbortSignal.timeout(AI_REQUEST_TIMEOUT_MS);
      try {
        const response = await agent.generate(
          [...session, classificationStep],
          {
            structuredOutput: { schema: classificationOutputSchema },
            modelSettings: { temperature: 0, maxOutputTokens: 4096 },
            abortSignal: signal,
          },
        );
        if (signal.aborted) return timeoutFailure();
        const stopped = processorFailure(response);
        if (stopped) return stopped;
        // Same precedence as extraction: a refusal in the final phase is a
        // typed, plain-language outcome before any schema/throw handling —
        // a refused final response must never become an accepted proposal
        // nor an invalid-output retry (issue #406).
        if (isModelRefusal(response.finishReason)) {
          this.logger.warn(
            `Final classification refused by the model (finishReason=${response.finishReason})`,
          );
          return {
            ok: false,
            category: 'model-refusal',
            detail: MODEL_REFUSAL_DETAIL,
          };
        }
        if (response.error) throw response.error;
        const parsed = parseClassificationOutput(response.object);
        if (!parsed.success) {
          // Issue #405, model-validation seam: EXACTLY a failed purchase
          // total — an explicit attempted purchase (invoice/receipt) whose
          // total is missing/empty and nothing else is malformed. That is
          // failed AMOUNT evidence, typed evidence-invalid with a plain
          // reason a human can act on; every other malformed shape keeps the
          // ordinary invalid-output bounded retries, and refusals keep their
          // own precedence above (checked before this parse).
          if (isFailedPurchaseTotal(response.object, parsed.error.issues)) {
            this.logger.warn(
              'Final classification produced no usable purchase total — routing as evidence-invalid',
            );
            return {
              ok: false,
              category: 'evidence-invalid',
              cause: 'purchase-total',
              detail:
                'the model produced no usable purchase total for this document',
            };
          }
          failure = {
            ok: false,
            category: 'invalid-output',
            detail: parsed.error.message,
          };
          continue;
        }
        const result = parsed.data;
        if (result.kind === 'not_a_document') {
          // Non-accounting files carry no actionable accounting proposals,
          // even when the model fills optional fields from document text.
          result.gross_amount = 0;
          result.vat_amount = 0;
          result.category = '';
          delete result.supplier_proposal;
          delete result.customer_proposal;
        }

        if (result.kind === 'new_expense') {
          if (evidence.kind !== 'new_expense') {
            failure = {
              ok: false,
              category: 'invalid-output',
              detail: 'Expense classification has no purchase evidence context',
            };
            continue;
          }
          // Database IDs never originate from the final model response. Keep
          // observed identity from extraction for downstream contradiction checks.
          if (context.supplier.resolution === 'matched') {
            const proposal = result.supplier_proposal;
            const finalKey =
              proposal?.mode === 'match'
                ? proposal.observed_registration_key
                : proposal?.create_registration_key;
            const finalCountry =
              proposal?.mode === 'match'
                ? proposal.observed_country
                : proposal?.create_country;
            if (
              (finalKey &&
                normalizeIdentifier('registration_key', finalKey) !==
                  normalizeIdentifier(
                    'registration_key',
                    evidence.evidence.registrationKey ?? '',
                  )) ||
              (finalCountry && finalCountry !== context.supplier.country)
            ) {
              failure = {
                ok: false,
                category: 'invalid-output',
                detail:
                  'Final supplier evidence contradicts deterministic lookup',
              };
              continue;
            }
            result.supplier_proposal = {
              mode: 'match',
              match_entity_id: context.supplier.matchEntityId,
              observed_country: evidence.evidence.country,
              observed_registration_key: evidence.evidence.registrationKey,
            };
          } else if (result.supplier_proposal?.mode === 'match') {
            failure = {
              ok: false,
              category: 'invalid-output',
              detail:
                'Model proposed an existing supplier without a deterministic match',
            };
            continue;
          } else if (result.supplier_proposal?.mode === 'create') {
            const proposal = result.supplier_proposal;
            const observed = evidence.evidence;
            const proposedKey = normalizeIdentifier(
              'registration_key',
              proposal.create_registration_key ?? '',
            );
            const observedKey = normalizeIdentifier(
              'registration_key',
              observed.registrationKey ?? '',
            );
            if (
              proposedKey !== observedKey ||
              !observed.country ||
              proposal.create_country !== observed.country
            ) {
              failure = {
                ok: false,
                category: 'invalid-output',
                detail:
                  'New supplier identifiers contradict extracted evidence',
              };
              continue;
            }
          }
        }
        return { ok: true, result, enrichment };
      } catch (error) {
        if (signal.aborted) return timeoutFailure();
        failure = {
          ok: false,
          category: 'transient',
          detail: `Classification failed: ${String(error)}`,
        };
      }
    }
    this.logger.warn(failure.detail);
    return failure;
  }

  /**
   * The cheap relevance pass BEFORE enrichment (issue #406). The gate is
   * ADVISORY: only a validated explicit `not_a_document` answer short-circuits
   * ("reject"). Every other outcome — accepted, ambiguous, refused, invalid
   * or failed output, even an unavailable gate — returns "proceed" so the
   * full, schema-validated pipeline runs unchanged. The gate therefore can
   * never fabricate not_a_document, and a junk file whose gate answer is
   * missing still gets the ordinary refusal/evidence handling downstream.
   */
  private async relevanceGate(
    session: readonly TriageMessage[],
    org: OrgIdentity | undefined,
  ): Promise<'reject' | 'proceed'> {
    const proceed = 'proceed';
    try {
      const agent = await this.mastraService.buildTriageRelevanceAgent(org);
      const step = relevanceStepMessage(org !== undefined);
      const signal = AbortSignal.timeout(AI_REQUEST_TIMEOUT_MS);
      const response = await agent.generate([...session, step], {
        structuredOutput: { schema: triageRelevanceSchema },
        modelSettings: { temperature: 0, maxOutputTokens: 512 },
        abortSignal: signal,
      });
      // A refused gate is never trusted — even a residual object that looks
      // like a rejection must not become the gate's decision (issue #406
      // root review): fall through to the full pipeline.
      if (
        signal.aborted ||
        processorFailure(response) ||
        isModelRefusal(response.finishReason)
      )
        return proceed;
      if (response.error) return proceed;
      const parsed = triageRelevanceSchema.safeParse(response.object);
      if (parsed.success && parsed.data.kind === 'not_a_document') {
        this.logger.warn(
          'Relevance gate rejected the file as not a business document — skipping enrichment',
        );
        return 'reject';
      }
      // The gate's answer is NOT carried into the conversation: its kind-only
      // rules would steer the evidence step (issue #406).
      return proceed;
    } catch (error) {
      this.logger.debug(
        `Relevance gate unavailable — proceeding with the full pipeline: ${String(error)}`,
      );
      return proceed;
    }
  }
}
