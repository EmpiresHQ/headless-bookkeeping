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

The kernel side of #403 (bank settlement facts, fee kept apart from the
principal, realised FX) is covered by the unit tests that came with #412. This
corpus checks only what the live model reads.

### Diagnosing a live eval failure

Select exact cases in a fixed order with `EVAL_CASES` (comma-separated IDs).
`EVAL_TRACE` appends per-attempt extraction/classification timings, abort
state, finish reason, tripwire reason, synthetic output and whitelisted HTTP
timing fields to JSONL. It never records request headers or model secrets.
Use a fresh trace filename for each run.

For a **LiteLLM** endpoint, `EVAL_BYPASS_CACHE=1` adds per-request
`cache: {"no-cache": true, "no-store": true}`. This bypasses the gateway's
response cache without changing global settings, prompts or model selection;
it does not disable the model server's prompt/KV cache.

```sh
EVAL_CASES=fx403-bank-note-injection,fx403-next-house-paid-dkk \
EVAL_BYPASS_CACHE=1 EVAL_TRACE=/tmp/fx403-trace.jsonl \
EVAL_REPORT=/tmp/fx403-uncached.json npm run eval:triage:pipeline
```

## Real documents (`real-corpus.mjs`)

Uploads real documents to a fresh instance of the production image and compares
the drafted expense with what was actually posted. The instance knows our
organisation and suppliers but has no expense history, so category accuracy is
measured without that hint.

The corpus is private financial data and **must never enter this public
repository**. It lives on the dev host in `~/.local/share/hbk-evals/corpus`
(`build_corpus.py` there rebuilds it from a copy of the production database).

```sh
docker build -t app-corpus -f packages/server/Dockerfile .
docker run --rm --network host -v ~/.local/share/hbk-evals/corpus:/corpus \
  -v $PWD/evals/triage/real-corpus.mjs:/app/real-corpus.mjs:ro \
  -e EVAL_BASE_URL -e EVAL_MODEL -e OPENAI_API_KEY -e EVAL_RUN=name \
  app-corpus node real-corpus.mjs
```

Stdout has ids and field names only; values are in `corpus/runs/`. Images and
PDFs without a text layer also need the `openai/ocr` model on the key. LiteLLM
caches responses, so an unchanged request is replayed, not re-measured.
