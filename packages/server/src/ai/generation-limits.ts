/** Slow local models need a full ten minutes per generation. */
export const AI_REQUEST_TIMEOUT_MS = 600_000;
/**
 * One step of the document-analysis session (ADR-0046). On the CPU model a
 * page image plus a long extraction answer takes 5–10 minutes alone, more when
 * another request is queued ahead; LiteLLM's own limit is an hour.
 */
export const ANALYSIS_STEP_TIMEOUT_MS = 30 * 60_000;
/**
 * The interactive tax-fact SUGGESTION call: a person is waiting behind a
 * button, so it gets a short budget of its own instead of the ten-minute
 * triage generation window.
 */
export const TAX_SUGGESTION_TIMEOUT_MS = 60_000;
export const CLASSIFICATION_MAX_ATTEMPTS = 3;
export const EVIDENCE_MAX_ATTEMPTS = 2;

/** Gate + all bounded evidence/classification attempts, plus 15 minutes
 * for OCR and other intake work. Never reclaim a normally running generation. */
export const INTAKE_STALE_SECONDS =
  ((1 + EVIDENCE_MAX_ATTEMPTS + CLASSIFICATION_MAX_ATTEMPTS) *
    AI_REQUEST_TIMEOUT_MS) /
    1000 +
  15 * 60;
