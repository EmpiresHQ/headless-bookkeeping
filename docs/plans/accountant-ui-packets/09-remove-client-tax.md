# Packet 09c — remove browser-owned tax defaults (ADR0044)

CRITICAL existing behavior discovered during integration: `bank/format.ts` exports hardcoded STANDARD_VAT_RATE_PCT=22. New expense/invoice, bank expense, classify expense/invoice and credit-note create infer VAT from gross with it. This violates ADR0044 and is wrong for different dates/countries/treatments. Remove this behavior entirely, not replace22with24 or an API-fetched rate applied in JS.

Scope: books/create.tsx useMoneyPair; CreditNoteCreateScreen; bank/TxCreateExpense; inbox/ClassifyExpenseSheet and ClassifyInvoiceSheet, their input-state tests and bank/format helpers. Preserve recorded/OCR VAT amounts as actual supplied facts, with untouched-only prefill. Without a recorded amount require the operator to enter the document VAT amount explicitly (including explicit0) before saving; do not silently initialize unknown VAT to0. Changing gross never overwrites a manually entered VAT amount. Keep money parsing/coherence validation, duplicate handling, guards, receipt/result/idempotency and pending-operation semantics. No new jurisdiction-specific list/calculation.

For sales without an issued document, user enters saved accounting facts and later explicit backend preview validates/holds; do not promise backend-generated invoice tax where API doesn't support it. Explain VAT field in ordinary accounting language, not implementation details. Existing UI tests that depend on auto22 should be updated to explicitly fill the document VAT and still prove their original workflow; never delete meaningful safeguards to pass.

Retire unused STANDARD_VAT_RATE_PCT/vatFromGross browser helpers if no real consumers remain; audit all web source for hardcoded rates, automatic deduction defaults, membership lists and derived-rate displays. Backend calculation unchanged. Focused affected tests, full web suite/build/lint after coordinator integration; no commit/push; stop.


Coordinator review / sequencing: this packet covers manual/create, credit note and OCR classification first. Bank-specific changes may be delivered separately as09d to keep each review small; do not mark09c globally complete while consumers remain. Full Fable audit: `/tmp/hbk-client-tax-audit.md`.

OCR zero has no confidence/provenance distinction in current TriageResult (required integer). Keep nonzero extracted VAT as prefill. For extracted zero, require an explicit operator confirmation that the document VAT is zero, or an explicit VAT field edit; do not pretend schema can distinguish missing from zero. Confirmation is part of unsaved input state and validation; late prefill must not overwrite edits. Do not widen the extraction pipeline in this packet. Label all extracted amounts as reviewable suggestions, not certified facts. Test that changing gross preserves extracted VAT (including a nonstandard amount) and that unconfirmed extracted zero cannot be submitted.

Credit note date is mandatory: remove fallback to original document tax date. Keep credit cap and original-document selection. Show document currency consistently in credit-note/amount inputs and receipts; never infer VAT proportionally from the original.

Required regression: pristine form closes cleanly; typing then restoring blank restores pristine baseline; explicit VAT field errors; server field-error mapping; create idempotency; preserved duplicate consent and OCR counterparties. Update workflow tests to enter explicit VAT without weakening their actual assertions.

Coordinator completed manual-create portion: books/create.tsx has no auto-VAT arithmetic; VAT starts blank, requires explicit recorded amount including zero, and survives gross edits unchanged. Existing currency and idempotent retry guards preserved. Five create suites46 tests, lint and TypeScript passed. Remaining09c is classification/OCR zero confirmation and credit notes; bank09d completed separately.

Coordinator completed credit-note portion: VAT explicit and stable across gross edits, own tax-point date required instead of original-date fallback, candidate/form/result labels preserve credited currency. Five credit-note tests passed, including USD and missing-date/no-auto-VAT checks; pending/unsaved production-route fixtures now enter VAT explicitly and17 guard tests pass. Remaining09c is classification/OCR including explicit confirmation of ambiguous extracted zero.
