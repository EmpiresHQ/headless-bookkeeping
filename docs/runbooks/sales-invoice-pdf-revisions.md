# Runbook — revising a sales invoice's customer-facing PDF

**Scope:** replace the PDF a customer receives without touching the ledger.
**Not** a correction, credit note or reopening of a filed period.

## Endpoints

| operation | route |
|---|---|
| current + history + sent versions | `GET /api/sales-invoices/:id/presentation` |
| current PDF bytes | `GET /api/sales-invoices/:id/file` |
| select an existing PDF | `POST /api/sales-invoices/:id/presentation/select` |
| upload + apply a revised PDF | `POST /api/sales-invoices/:id/presentation/upload` |
| record a send (no mail) | `POST /api/sales-invoices/:id/send` |

Read the snapshot first. The CAS fields are **required**:

- `expected_revision_id`: `current_revision_id` (or `null` if there is none);
- `expected_document_id`: `current_document_id` (or `null`);
- `idempotency_key`: one stable key per intended revision request;
- `reason`: non-empty, recorded verbatim.

Multipart upload sends empty strings for a null CAS field.

## What changes, what does not

Changes: `current_presentation_revision_id`, a new append-only revision row, and
(only for a new upload) one `processed` document + its source row.

Does **not** change: original `sales_invoice.document_id`, invoice number,
customer, amounts, currency, tax point, VAT treatment, status, voucher, approval,
sent timestamp, reporting period, or any ledger row. Posted and terminally
corrected (`reversed`, ADR-0006) invoices are eligible; a locked period does not
block presentation-only metadata.

## Replay / stale semantics

- Same idempotency key + same request → `outcome:"replayed"`, same revision.
- Same key + different bytes/reason/CAS → **409**, no write.
- CAS mismatch (someone revised it since you read the snapshot) → **409**, no write.
- Selecting the rendition that is already current → `outcome:"unchanged"`, no
  revision and no idempotency row; retrying it is still `unchanged`.
- A byte-identical upload reuses the stored document (SHA-256 anchor) instead of
  creating a second copy.

## Eligibility

A target/uploaded file must be a PDF (`%PDF-`), not claimant-submitted and not
currently processing. It must not already be evidence for an expense, another
invoice/rendition, an allowance, or a filed receipt. An idle
`pending`/`needs_triage` PDF is claimed atomically to `processed` (so intake
cannot turn it into a purchase); an unrelated already-consumed
`triaged`/`processed` document is refused. Uploads are created as `processed`
and never enter purchase intake.

## History and deletion

History is append-only at the database boundary. Original and superseded
renditions remain downloadable by document id; their bytes are never overwritten.
A document used by any revision cannot be deleted or attached to an expense.
An ordinary **unsent draft** invoice may still be deleted with its revision rows.
Once sent (`sent_at` or a send event exists), deletion is refused and the send
history survives later revisions. The ownership rule is enforced in both
directions: a rendition cannot be selected when an allowance already uses it,
and a new health allowance cannot take a rendition as its supporting document.

## If you used `/correct` by mistake

If a `kind:"metadata"`/`cosmetic` request was made against an older build, the
invoice is now `reversed` with a reversal + corrected voucher. Per ADR-0006 that
terminal state is **intentional**, not a bug: the corrected voucher is the live
receivable, and the original + reversal + replacement vouchers net to the restated amount. Do **not** flip the
status back to `posted` or post compensating entries just to change metadata.
Use the presentation endpoints for the PDF. Verify the open item through
`GET /api/bank-statements/open-items` (the corrected voucher id should carry the
remaining balance and `totals.unexplained` should stay zero).
