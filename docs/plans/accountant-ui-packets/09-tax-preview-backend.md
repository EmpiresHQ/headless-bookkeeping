# Packet 09a — safe saved-document tax projection

Work only `/root/.cache/hbk-worktrees/accountant-ui`. Read ADR0044/0045 and `/tmp/hbk-tax-preview-review.md`. Implement the narrow saved-document projection API, not an unsaved what-if editor in this packet.

Add POST `/api/expenses/:id/tax-preview` and POST `/api/sales-invoices/:id/tax-preview`. No business-fact request body: project current saved facts, reject nonempty unknown input rather than silently ignoring it. Permit draft/pending only; posted objects have immutable ledger reads, not recalculated history. Resolve nonexistent IDs normally. Use existing `previewPatchedDraft(id,{})` which reuses `buildDraftVoucher`; NEVER `generateDraftVoucher`, pipeline, settlement claiming or the advisory plugin preview. The invoice seam only patches gross/VAT; this endpoint deliberately doesn't pretend to accept currency/customer/date overrides.

Return projected DraftVoucher metadata/lines (no new voucher number), explicit `status: projected`, and a clear statement that projection is provisional and posting revalidates through normal policy/period/rules. Do not promise approved or a reservation. Preserve current typed unresolved VAT (422 missing_facts/how_to_resolve) and FX failures for the UI; do not turn infrastructure failures into fake zero-tax projections. Reuse shared error representation where possible rather than introducing a second domain taxonomy.

Document permitted FX reference-cache population and forbidden operational writes. Integration tests: unchanged expense/invoice state and snapshot/counts of ledger, approvals, audit, settlement reservation tables before/after projected and held calls; preview lines equal the existing builder/generator for unchanged facts, with rate frozen. Include domestic purchase, reverse charge with recorded deduction context, sales and missing tax facts. Do not assert no network/DB cache when existing FX path allows it. Check id validation and unsupported/posted states. Avoid widening correction behavior or changing its narrow patch semantics.

No browser work in this packet. Relevant server tests and build, no push/commit. Stop for coordinator review.
