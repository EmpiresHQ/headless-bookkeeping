# Reviewable tax-fact suggestions

An expense that lacks `recipientStatus` can now request a suggestion from its persisted OCR and saved organization context. The new action is in **Expense → Tax facts → Suggest missing facts**.

The first version proposes recipient status, receiving establishment country and supply type. It uses the configured `triage_classification` model with a separate, tool-free prompt. It does not change automatic intake or the tax engine. Existing special-service and deduction facts remain editable in the full Tax facts form.

## Confirmation boundary

1. Requesting suggestions writes nothing and never posts.
2. The operator sees the proposed value, explanation, document quotes and actual cited organization values.
3. Confirm fills the local form. Save records the value with human confirmation evidence and a timestamp. The evidence has a machine-readable AI-origin marker and verified sources; the model's free-text reason is not stored as a human statement.
4. A changed value loses only the confirmation created in that opening of the form. Existing document/registry/human evidence is preserved.

The server validates typed output, normalizes OCR layout when checking quotes, requires document identity evidence for recipient fields, and omits unverifiable proposals. It preserves recorded concrete facts and refuses changes to its captured context during inference. The client also compares the returned expense context with the open form and drops late results from changed documents or sessions. The interactive call has a 60-second timeout and shares one in-flight request per expense in each server process.

## Evidence

- Web RED → GREEN: inspect/confirm/save, editing a confirmed proposal, preserving baseline evidence and refusing a response based on newer saved facts. The final focused run passed 25 tests across the two form/component files.
- Server: 37 focused tests passed (suggestion service plus Mastra configuration); 3 HTTP integration tests passed through the full Nest application, including auth, body/id/status validation and no expense mutation. Server typecheck and full server/web lint passed. Web production build passed.
- Browser: 1440 / 390 / 320 px passed review → local confirmation → explicit save, with no horizontal overflow. Expense reads and writes used an isolated real API; the suggestion response was controlled. Screenshots contain synthetic data.
- Fable's second read-only code review found no remaining blockers.

[Desktop](desktop.png) · [Phone](phone.png)

## Limits

The isolated environment has no configured model provider. Provider schema compatibility and real-model answer quality have not been exercised; server tests replace the model and persisted-OCR read boundaries. Browser checks do not claim to validate model reasoning. An organization identity appearing in a quote is a corroboration check, not proof of the buyer's role; the operator must review the source.

The existing whole-object expense PATCH still lacks an optimistic version precondition. This feature refuses stale suggestions before display, but does not solve concurrent edits after review. Missing persisted OCR results in no suggestions; it is not silently retranscribed. There is no migration or change to posted vouchers, rates, VAT decisions or automatic booking.
