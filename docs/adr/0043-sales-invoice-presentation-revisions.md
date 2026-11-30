# 0043 — Sales-invoice presentation revisions are metadata, not corrections

A customer-facing PDF can be replaced without changing what the invoice means in
the books. The invoice's original `document_id` stays immutable; the operative
customer-facing version is tracked separately as a **presentation revision**.

## Decision

Keep the original source as the first rendition and store later selected or
uploaded PDFs as append-only presentation revisions, with one revision marked
current. A revision changes only which document the customer receives. It writes
no voucher, VAT fact, amount, status, approval, sent timestamp or reporting
period, and it works on posted or terminally corrected invoices, including in a
locked period. The current rendition is what invoice download/view serves; older
versions remain in history and cannot be reused as another object's evidence.

`POST /api/sales-invoices/:id/send` records which rendition was sent, without
sending mail. A historical send whose version was never recorded keeps its known
timestamp and an unknown version rather than inventing one.

`POST .../correct` remains financial only. Its strict request rejects
unsupported kinds (including the retired `cosmetic` and observed `metadata`
shapes), unknown fields, missing required payloads, supplied financial patches
that change nothing, and no-patch financial requests whose fresh projection is
identical to the posted entry before any mutation. A no-patch re-projection is
allowed when an external fact genuinely changes the financial/VAT projection. Presentation changes belong to the revision
operations, never to `/correct`.

## Why

The alternative — overwriting the attached PDF or treating a PDF swap as a
financial correction — either destroys source evidence or produces reversal and
replacement vouchers for a non-accounting change. Separating the original source
from the current rendition preserves both audit evidence and accounting
immutability, at the cost of one explicit revision pointer and a small amount of
document-eligibility handling.

A corrected invoice stays terminally `reversed` pointing at its active corrected
voucher (ADR-0006); a presentation revision neither changes nor repairs that
state. Endpoint-level lifecycle, compare-and-swap, replay and eligibility rules
are in `docs/runbooks/sales-invoice-pdf-revisions.md`.
