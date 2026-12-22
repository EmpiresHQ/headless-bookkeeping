# Triage prompt evals

## Production pipeline (primary regression suite)

`npm run eval:triage:pipeline` runs the actual `MastraService` agent factories,
`Pass2AgentService`, production prompts, Zod schemas and application-owned lookup.
Only business reads are replaced with synthetic fixtures; it cannot write to the
books. This is a live model eval, not a mock-agent test and not copied prompts.

Use Node 24 and the repository dependencies (`npm ci`). Export `EVAL_BASE_URL`,
`EVAL_MODEL` (with or without the `openai/` prefix) and `OPENAI_API_KEY` in the
process environment. The runner does not automatically load `.env` files.

```sh
EVAL_REPORT=/tmp/triage-eval.json npm run eval:triage:pipeline
# Optional: repeated samples or one diagnostic scenario
EVAL_REPEATS=3 EVAL_FILTER=forged-id npm run eval:triage:pipeline
```

Cases and exact assertions live in `packages/server/test/triage-evals/cases.ts`:

- Positive: existing supplier, new supplier, European number formatting,
  discount/reverse-charge invoice, outgoing customer.
- Negative: forged database ID/prompt injection, missing supplier identifiers,
  missing country (must explicitly hold for manual triage), buyer mistaken for seller, historical category contradicted
  by the actual purchase, order confirmation mistaken for invoice, newsletter.

A negative case with missing supplier country must return the specific manual-triage
hold; a timeout or unrelated pipeline failure does not count as a pass.

The runner exits nonzero on any failed assertion, pipeline failure or empty case
selection. Reports contain only synthetic documents/results and timings, never
credentials. It tests the default production prompts; operator prompt overrides
are not loaded. Repeat runs when changing a prompt, model or inference runtime.

The normal server unit suite tests negative controls for these eval assertions
(wrong but schema-valid IDs/amounts/categories must fail). It also tests malformed
extraction/context, failed lookup, bounded retries, deterministic ID attachment,
and database-backed history selection. Existing intake and posting integration
and e2e suites continue to cover duplicate prevention and Rules → Policy.

Regular PR CI runs the offline assertion, unit and integration tests. Live
model evals run with the command above and produce a standalone JSON report;
they are not automatically run in CI and require a reachable inference endpoint.

## Legacy endpoint capability probes

The three promptfoo commands remain available for diagnosing older setups:

- `npm run eval:triage:tools`: any valid tool call with `tool_choice:auto`.
  This does **not** test forced tool choice or the current production pipeline.
- `npm run eval:triage:classify`: six direct-classification examples without
  existing-supplier lookup context.
- `npm run eval:triage:classify-outgoing`: three outgoing-invoice examples.

These use historical prompt/schema snapshots; passing them is not evidence that
production triage works. Automatic triage no longer relies on tool calling.
See `.env.example` for endpoint variable names. `npm run eval:view` opens the
promptfoo report; pipeline reports are standalone JSON.

## Settlement FX regression corpus (#403)

The six `fx403-` triage cases use synthetic Danish receipts with the amounts
reported in #403. They check original DKK gross/VAT, receipt date versus booking
date, paid versus outstanding amounts, missing supplier identifiers, mixed
receipt/bank evidence and an injected merchant instruction. In particular, a
Danish VAT marking must not become an invented reverse-charge marking. These
are extraction assertions; legal VAT treatment is tested in the kernel suite.

```sh
EVAL_FILTER=fx403- EVAL_REPORT=/tmp/fx403-triage.json npm run eval:triage:pipeline
EVAL_SUITE=bank-fx EVAL_REPORT=/tmp/fx403-bank.json npm run eval:triage:pipeline
```

`bank-fx` runs the real bank-mapping agent and `buildBankIngestionWorkflow`,
including production structured-output validation and deterministic CSV
transformation, on all four reported amounts. It stops before persistence. A
successful workflow is not enough to pass: the output must retain original
currency/amount, actual rate, principal and fee. Its report retains the inferred
mapping and transformed transactions so a schema/parser limitation can be
separated from an inference failure. `EVAL_FILTER` and `EVAL_REPEATS` apply to
the triage suite only; `bank-fx` makes one workflow run.

The descriptions are **synthetic**, not copies of the original LHV CSV. The
runner uses this checkout's default production prompts and schemas against the
configured live model endpoint, not the deployed bookkeeping application's
write API. It neither posts expenses nor imports statements.

The offline RED suite can be run independently of a model endpoint:

```sh
npm test -w @headless-bookkeeping/server -- --runInBand --runTestsByPath \
  src/bank/settlement-fx-import.spec.ts \
  src/reconciliation/fx-realized.service.spec.ts \
  src/ai/settlement-fx-retry.integration.spec.ts \
  src/ai/triage-evals.spec.ts
```

`principal_amount` and `conversion_fee_amount` are proposed additive transaction
fields in account-currency minor units; `bank_reference_rate` is distinct from
`fx_rate`, and `booking_date` is distinct from `transaction_date`. These tests
intentionally fail while the import/persistence interfaces discard those facts.
They do not prescribe a provider-specific parser or an LLM mapping DSL.

Coverage includes fee-exclusive derivation, explicit/inverse rates, refunds,
invalid and ambiguous source data, partial settlement, preservation of earlier
valuation, fee/cash accounting, repeated activation, rate-unavailable intake,
retry with/without a supplier and local catering. A passing fresh-intake control
establishes that the retry failure is not a fixture unable to reach approval.
The eval assertion tests reject wrong-but-schema-valid currency, totals, dates
and VAT markings; timeouts never count as a negative-case success.

This is a RED baseline, not complete acceptance coverage for #403. Automatic
receipt-to-bank identity resolution, the accounting-policy opt-in for initial
bank-derived valuation, audit metadata for rate direction/precision, and
canonical overlapping-import identity (#399) still need their implementation
contracts and further integration cases. No production behavior is changed by
this test-only baseline.

Recorded baseline: [2026-10-04 production-Qwen run](results/2026-10-04-fx403.json).
Against `openai/qwen3.6-coder-fast`, five of six triage scenarios passed in one
sample each. The injection case returned `evidence-invalid` with
`finishReason=tripwire`, not a valid classification; the report does not claim
that the model obeyed the injected instruction. End-to-end triage times ranged
from 126 to 488 seconds. The bank workflow completed but failed all four rows'
FX-preservation checks. The three base agent prompts matched the deployed
prompts by SHA-256, with no operator prompt overrides present. Offline baseline:
21 expected RED failures, 26 passing tests including existing controls.

### Diagnosing a live eval failure

Select exact cases in a fixed order with `EVAL_CASES` (comma-separated IDs).
`EVAL_TRACE` optionally appends per-attempt extraction/classification timings,
abort state, finish reason, tripwire reason, synthetic output and whitelisted
HTTP timing fields to JSONL. It never records request headers or model secrets.
Use a fresh trace filename for each run.

For a **LiteLLM** endpoint, `EVAL_BYPASS_CACHE=1` adds per-request
`cache: {"no-cache": true, "no-store": true}`. This bypasses the gateway's
response cache without changing global settings, prompts or model selection;
it does not disable the model server's prompt/KV cache.

```sh
EVAL_CASES=fx403-bank-note-injection,fx403-next-house-paid-dkk \
EVAL_BYPASS_CACHE=1 EVAL_TRACE=/tmp/fx403-trace.jsonl \
EVAL_REPORT=/tmp/fx403-uncached.json npm run eval:triage:pipeline

npx ts-node --transpile-only --project packages/server/tsconfig.json \
  evals/triage/diagnostics/abort-repro.ts
```

The second command is a fast, isolated diagnostic against a local synthetic
OpenAI-compatible HTTP server using the real installed Mastra SDK and the real
extraction schema. It first accepts a valid response, then stalls the source
until a one-second abort. On the baseline SDK, cancellation returns
`finishReason=tripwire`, an absent `object`, and no `error`. The existing Pass2
code then labels this `evidence-invalid`. Exit zero means this **failure
mechanism was reproduced**, not that the cancellation handling is correct.

[Instrumented rerun and timeout diagnosis](results/2026-10-04-fx403-rerun.json):
all six triage cases passed on repeat. The injection and ordinary receipt also
passed with LiteLLM response-cache bypass (66.4 s and 137.7 s respectively).
The same injection case took 0.266 s with the warmed gateway cache. OCR was not
part of any run. Bank FX preservation remains RED.

Two isolated one-second cancellations reproduced Mastra's `tripwire` plus
missing structured object with no `error`. The earlier 360.162-second failure
is consistent with the two 180-second extraction deadlines being mislabeled as
`evidence-invalid`; historical abort state was not captured, so that specific
historical cause remains an inference. These observations do not establish why
the upstream inference exceeded its deadline (load, queueing, or another delay).
The diagnostic change does not modify production timeout/error handling.
