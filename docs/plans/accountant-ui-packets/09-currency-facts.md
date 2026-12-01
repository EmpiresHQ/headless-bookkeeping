# Packet09f — visible, editable document currency

Only implementation worktree. Adjacent UI defect found during ADR audit: manual New expense/invoice hardcodes EUR in payload with no currency field; several receipts label foreign values as euros. Keep this small and after09c (same forms).

Reuse existing draft-edit currency control/validation behavior: manual creation has a visible editable currency, selected value drives amount labels, saved payload and result receipt. Preserve existing EUR initial selection as a visible default, not an invisible immutable assumption; unknown organization base currency is not a reason to block manual facts. Do not fetch an exchange rate in browser. Existing saved currency outside any common list remains usable. Add currency to unsaved baseline, field mapping and captured idempotent operation facts. One meaningful foreign-currency create test for each document kind plus original create/guard tests.

Classification already allows currency editing: keep extracted values and typed edits. Do not silently change a present non-EUR code. Empty extracted currency must require a visible choice (no client fallback to EUR when the supplied value is blank). Existing server extraction defaults may still have supplied EUR; do not claim this packet changes extraction provenance.

Audit amount labels and results touched by09 work: CorrectSheet, ClassifyInvoiceSheet result, ApprovalScreen and credit notes should show their record currency via existing money formatter. No unrelated ledger/FX or backend currency-schema rewrite. Focused affected tests/build/lint, no commit/push; stop.

Coordinator completed the manual-create portion ahead of09c: visible currency input, normalized payload/validation/error mapping, unsaved baseline, currency-aware labels/buttons/receipts, foreign expense/invoice tests. Preserve this when removing autoVAT. Remaining scope here is classification empty currency and other document-currency labels after09c.

Coordinator completed remaining currency work alongside09c: classification never defaults missing currency toEUR, preserves nonstandard recorded currencies and deliberate late-prefill choices; credit-note candidates/form/receipts use original currency. Earlier commits covered manual-create, correction, approval and OCR fact labels. Packet09f complete.
