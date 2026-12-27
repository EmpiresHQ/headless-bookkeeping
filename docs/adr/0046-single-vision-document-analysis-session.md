# Document analysis is one vision-model session with line-level classification

## Status

Accepted as the target design (2026-12-04). **Partly implemented, not wired to intake** (2026-12-27): intake still runs the two-pass flow. Supersedes the two-pass extraction of [ADR-0024](0024-ai-ingestion-mastra-two-pass-ocr-durable-hitl.md) and the transcription routing of [ADR-0032](0032-docling-pass1-transcription-sidecar.md) for new processing once intake switches.

### What was built, and where it differs from the decision below

- One session with three steps (triage, extraction, classification), called only by `scripts/run-document-analysis.ts`.
- **No model tools.** The application looks up the supplier and assembles the result; the model supplies judgement only. This replaces the lookup tools described below.
- **A digital PDF text layer is sent as text**, without page images. Scans, picture pages and text with unmapped glyphs (U+FFFD) are sent as images. This replaces "always page images".
- A rejected answer is retried with the answer and the reason appended. A lines-versus-total mismatch sends the extraction back once, then is recorded as an issue with confidence 0.
- Measured on `qwen-cpu-3.8`: digital PDF 47–80 s, the same PDF as images 556 s, photographed receipt 101–149 s. The image path re-reads the pages on every step (233 + 164 + 159 s).
- Not built: persisted attempts, human edits, the review UI, per-line categories on `Expense`, country-plugin document hints in the triage step.

The [Untested assumptions](#untested-assumptions) below date from 2026-12-04. Vision input with strict structured output has since worked on the production endpoint; image prefix reuse between steps has not been achieved.

## Context

Intake currently transcribes a Document to markdown (text layer or an external OCR model) and then runs a text model over the markdown. That needs two models and an external OCR service, loses layout between the passes, and yields one category for the whole document. The operator wants one configured vision-capable model to read the pages directly and to propose a category per line, with a human review surface that keeps what the model said apart from what a person changed.

## Decision

### One session, one model

- A Document is analysed in **one conversation with one configured vision-capable model**. The application prepares ordered page images (PDF pages rasterised in-process; photographed receipts as images) and sends them into the session. Several inference requests within the session are allowed, for tool continuation.
- New processing calls **no separate OCR model** and persists **no full intermediate transcription**. Rendering pages is preparation, not inference: a working PDF renderer and verified substitute fonts are prerequisites of the path.
- The model has **read-only lookup tools** (suppliers, categories, classification memory) and returns one structured result. It has no write tool and never creates, changes or posts a business object.
- The AI↔kernel boundary of ADR-0024 is unchanged: only schema-validated structured output crosses it; the model proposes **Category** and counterparty identity, never an account or a VAT code; deterministic Rules, Policy and the country plugin stay authoritative.

### The session is built for prefix caching

"One session" is not server-side state: every inference request resends the whole conversation. The design relies on the inference server, or a third-party provider, reusing the computed prefix, so the pages are prefilled once per document and every later request in the session pays only for its new suffix. On a local CPU endpoint that is minutes of prefill; on a paid provider it is input tokens billed again at full price.

The request layout is therefore part of this decision:

- **The system prompt is byte-identical for every document and every step of the session.** It holds only stable content that every step may see: the session protocol, the valid Category keys as reference data, the Organization's identity and the untrusted-data rules. Nothing per-document goes there: no direction hint, ids, dates or file names. Rules that bind only some steps — the country plugin's document-type guidance, the operator's instruction, the rule to choose a Category — are not stable across steps and go into the step turns, restated in each step that relies on them rather than referenced back.
- **The document comes next**, in one fixed representation (the ordered page images, plus any text layer sent alongside), before any step instruction.
- **Step instructions, application-supplied context (lookup results, the direction decided by the application) and tool exchanges are appended after the document**, as later turns. Earlier turns are never rewritten: a continuation request extends the previous one byte for byte.
- A step whose rules contradict a later step's (for example a relevance pre-check that treats preliminary documents differently) **branches off the document prefix** instead of being carried forward, so its rules and answer never steer the later steps. The branch still reuses the system prompt and the document.
- The document and the first step instruction are consecutive user turns; the model's chat template must accept that.
- The output schema travels as the request's structured-output parameter, not as prompt text, so changing it between requests does not break the prefix.
- Providers that cache only on explicit request (for example a `cache_control` breakpoint) get the breakpoint after the document. Providers with automatic prefix caching need nothing more than this ordering.
- Reasoning blocks that a chat template strips from earlier assistant turns break the prefix from that turn onward. The system prompt and the document stay cached; the session must not depend on more than that.

The operator's editable instruction is a step turn after the document, so changing it does not invalidate the cached system prompt or document.

### One result, three sections

- **extraction** — what the document states: document type; seller and buyer identities and requisites; number, dates, currency; `items[]` with the line facts (description, quantity, unit price, discount, stated tax, amounts); totals; payment details; for a credit note, the reference to the original invoice.
- **classification** — what the model infers: `items[]` carrying a proposed **Category**, an explanation and the uncertainty **for each line**, plus the matched supplier.
- **issues / evidence** — missing or contradictory information, and page references connecting facts to the source.

A fact the document does not state stays unknown. The model does not fill a value to complete the schema.

### Classification is per line

[ADR-0014](0014-supplier-memory-and-identity.md) stands: classification is decided per line item. One invoice may place different lines in different Categories, and the business object then projects to more than one expense account. The application reconciles line amounts, taxes and document totals. The country plugin resolves the account and VAT code from each line's Category and facts. Applying one Category to every line is a convenience in the review UI, not the model.

Today's `Expense` carries one category and no lines. That is an implementation gap to close, not a reason to weaken this decision.

### Application-owned validation and routing

- The application validates structure and arithmetic and determines **direction** deterministically by matching the extracted seller and buyer against the Organization. The model's reading of both parties is input to that decision, not the decision.
- **Purchases** use the seller and the per-line Categories. **Our own outgoing invoices** keep today's ability to become a sales-invoice draft: the buyer is retained and the existing sales workflow applies.
- A supplier id proposed by the model is accepted only when it appeared in a lookup tool result **of the same attempt** and the strong identity evidence on the document does not contradict it. A model-supplied id is never trusted on its own.
- Ambiguity routes to human review.

### Seller facts are not the supplier directory

Recorded as an amendment to [ADR-0014](0014-supplier-memory-and-identity.md#amendment-2026-12-04-seller-facts-are-independent-of-the-supplier-directory). In short: every document keeps its own seller facts; an existing Supplier is reused only after verified identity matching; a Supplier Entity is created only by the operator's explicit **Save supplier**.

### Supported input and what is not analysed

- Supported: invoices, receipts and credit notes, including multi-page documents. One logical document per file.
- **Credit notes in this iteration:** extract the facts, attempt to identify the original invoice, and route to human review. No correction is created automatically. The correction flow of [ADR-0010](0010-intake-triage-dedup-and-corrections.md) — own voucher, always approval-required, partial credits — remains the target and is outside this iteration.
- Contracts and bundles of independent documents are **skipped**, keeping the original and the reason. Attachments to an invoice (terms, a delivery note) do not by themselves make a bundle.
- Bank statements keep their separate flow.
- A confidently unsupported type is skipped. Unknown, unreadable or uncertain types go to review, never silently skipped.
- Incomplete, contradictory or uncertain extraction keeps the partial data and goes to review. A document over the size or page limit goes to manual handling with a clear reason. Pages are never silently truncated and a file is never split into separate analyses.

### Attempts, edits and review

- Each analysis is a persisted **analysis attempt** holding the original model response and its provenance (model, instruction, schema version, the pages sent, tool exchanges). Attempts replace the `ocr_markdown` artifact as the audit record of what was read.
- Human edits are stored separately from the model's response, with history. Neither overwrites the other.
- The review UI shows the original beside editable seller, buyer, lines, amounts and per-line Categories, separates read facts from inferred classification, and shows the issues.
- **Save changes** stores unfinished review work and does not call the model. **Confirm and continue** runs validation and the normal draft → approval → posting flow; unresolved blocking issues prevent it.
- **Analyze again** starts a new attempt from the source document, keeps earlier attempts and edits, and offers differences instead of overwriting edits. It never changes already posted accounting facts.
- Viewing the archive or a detail page never invokes the model: [ADR-0039](0039-archive-renders-from-persisted-intake-artifacts.md) stays in force and is satisfied from the persisted attempt.

### Settings

One **Document analysis** model setting and one editable instruction field covering extraction and classification together. The output schema, tool contracts and mandatory constraints live in code and cannot be overridden by the instruction. The chat intent-classifier configuration stays separate.

### Migration

- Historical results stay viewable as saved. There is no mass reanalysis; an explicit retry of an old document uses the new path.
- A fixed, human-labelled sample is run through both paths. Then **all** new processing switches and the old processing is removed. There is no permanent legacy-mode switch.
- Removing the shared external OCR service for other clients is separate infrastructure work.

### Acceptance

Results are compared with human-labelled ground truth, not with the old OCR output. On the agreed sample a wrong seller, buyer, currency or final total must not pass as ready without review. Line items and line Categories are scored separately. Latency and review rate are measured.

## Untested assumptions

Only this was measured on the production endpoint (LiteLLM → local Qwen with a vision projector):

- A PDF sent as a file part was rejected; the same two pages sent as images in one message were read correctly in about 131 seconds.

Not yet verified, and required before committing to this design:

- vision input, tool calling and strict structured output working **together** on that endpoint;
- whether the server reuses the image prefix across tool-continuation requests (observed `cached_tokens` and prefill time), and therefore what a multi-request session costs — the layout in [The session is built for prefix caching](#the-session-is-built-for-prefix-caching) is necessary for reuse but does not guarantee it: request routing and cache eviction on the server decide;
- latency and context behaviour as page count and line count grow.

No page, size or time limit is fixed by this ADR. They are to be chosen from measurements on representative documents.

## Open questions

Agreed as unresolved; not to be answered by implementation default:

- Exact precedence of identity keys when matching seller and buyer to the Organization, and the handling of receipts that name neither or are ambiguous.
- A receipt that prints no currency: stay unknown and go to review, or apply a stated rule.
- Arithmetic rules: rounding tolerance, tax-inclusive versus exclusive prices, several tax rates, line versus document discounts — and which mismatches block.
- Attempt and confirmation semantics under concurrent edits, repeated confirmation, and reanalysis while an attempt runs or a draft awaits approval.
- Migration of the existing per-agent prompt and model settings to the single setting.
- Evaluation sample size, who labels it, and the latency and review-rate thresholds.
- How a multi-line purchase is stored and projected, given that `Expense` has no lines today.
- Whether an uploaded bank statement arriving in the document flow keeps today's automatic hand-off to the statement import.

## Consequences

- Intake loses its dependency on an external OCR service, and gains a hard dependency on one endpoint supporting vision, tools and structured output at once.
- Born-digital PDFs, read locally and for free today, will be read by the model.
- Existing behaviour not named here — the non-postable treatment of proformas and order confirmations, the advisory duplicate gate, Claimant handling, the typed failure routes to `needs_triage` — is preserved unless a later decision says otherwise.
