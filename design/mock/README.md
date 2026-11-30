# Dashboard prototype

Public preview: https://bk-design.010.ee

One responsive design: white, neutral gray, blue accent. Previous design URL parameters
are ignored. This is a throwaway prototype on `prototype/ui-redesign` for issue #428.

## Data

The default view uses a static snapshot read through `hbk` CLI. The user explicitly
approved publishing real names and amounts on this public preview. `snapshot.js` and `documents/` are
ignored by Git. Never commit them, CLI profiles, or raw API exports.

```sh
python3 design/mock/export-snapshot.py
python3 design/mock/export-vouchers.py
python3 design/mock/export-settlements.py
# Original documents are explicitly approved for this public prototype:
python3 design/mock/export-documents.py
python3 -m http.server 8191 --directory design/mock
```

The exporter reads organization name, expenses, sales invoices, counterparties,
reporting periods, pending approvals, open findings, bank statement transactions and
reconciliation states. Bank transactions are deduplicated by canonical ID across
statements. Only an explicit field allowlist is emitted: no tokens, IBANs, tax IDs,
invoice numbers, source documents, file paths or payment descriptions.

Dashboard totals use the selected period, posted records, and effective purchase
amounts. Reversed/cancelled purchases are excluded. Different currencies are shown
separately, without fabricated FX conversion. Purchase totals include document VAT;
they are not a P&L expense total. No bank balance is inferred from ledger movements.
The last imported bank date is displayed explicitly. Tasks cover all periods;
findings are counts of findings, not distinct documents. These task types can overlap.

Lists, search, period selection and details use the snapshot. “Согласовать в макете”
only changes browser memory. Upload is a local file-selection demonstration. There
are no API writes or automatic refreshes. Reload/reset restores
the snapshot. `?data=demo` opens the synthetic interaction sandbox in the same design.

## Publish

```sh
bash design/mock/deploy.sh
```

Requires the local snapshot. Publishes allowlisted static assets to
`/opt/stacks/bk-design/site`; existing hosting uses the separate `bk-design` Cloudflare
tunnel and nginx on loopback port 8190. `bk.010.ee` is unchanged.

## Validation

Chromium checked at 320, 390, 768 and 1440 px: dashboard overflow, task → purchase
→ local approval, bank details, and desktop search. No requests to the live HBK API.
Snapshot checked against CLI record counts and per-currency November totals.

### Compact purchases register

Purchases and sales use a semantic table with 10 / 25 / 50 rows per page, search,
period and state filters, sortable headers, document presence and reconciliation
status. Amount sorting groups currencies first, then sorts their amounts; no FX
comparison is implied. Filtered totals cover all matching rows, not just the page.
On mobile, the supplier column stays fixed while other columns scroll horizontally.
The table has a bounded height. Record buttons open the snapshot detail panel.

Verified at 320, 390, 768 and 1440 px: pagination, changing period, search and empty
results, approval filters and local approval updates. Also checked 25-row pages and
amount sorting. Dashboard composition is unchanged.


### Documents and reconciliation icons

Reconciliation is a compact icon: green check for matched, gray link for unmatched,
with an accessible label and hover/tap explanation. Document buttons sit beside the
supplier and stay visible during mobile horizontal scrolling.

The user explicitly approved publication of full original documents, including their
contents, on this public mock. `export-documents.py` retrieves originals and first-page
PNG previews using the same profile as the CLI. The installed CLI assumes JSON for
binary responses, so file reads use authenticated HTTP with credentials held only in
the exporter process. No token or signed API URL reaches browser assets.

Desktop opens a wide preview panel. Mobile uses a full-screen viewer with zoom,
fit-to-width, a large close target, and a link to the original (including all PDF
pages). Closing restores focus to the document button. Missing files have an explicit
fallback; 122 originals/previews exported and 7 source files were unavailable.

Validated at 320, 390 and 1440 px: actual image load, original file response, zoom,
close/focus restoration, tap reconciliation hint, fallback, and no page overflow.


Preview scrolling regression: `node design/mock/qa/preview-scroll.cjs` with Playwright
installed (or `PLAYWRIGHT_MODULE` pointing to its module). `MOCK_URL` overrides the
local preview URL. Checks actual wheel/touch scrolling at 200% zoom on desktop and
mobile, and verifies that the document viewport stays within the screen. The viewer
must be a bounded flex column; otherwise its body grows to the image height and
its inner scroll container never overflows.

### Overview blocks

The overview uses three metric cards, a task panel with approvals emphasized, a
recent-purchases panel, and compact bank/period context cards. Desktop places tasks
and purchases side by side; mobile stacks them. Metrics respect the selected period;
tasks explicitly cover all periods. No synthetic readiness percentages or balances.
Validated at 320, 390, 768 and 1440 px, including all-period multi-currency totals,
approval navigation and purchase details.


### Accountant voucher workflow

`#/vouchers` is a compact posted-voucher journal with period, account, status and
text filters, ten rows per page, date sorting and CSV export of the complete filter.
Account filtering selects whole vouchers; totals are journal turnover including
reversals, **not** a balance or turnover for the selected account. Dates distinguish
tax point from the actual posting timestamp. Amounts use original currency and base
currency, with VAT codes, debit/credit totals and the recorded FX rate.

Each voucher links to its current business object, its document, confirmed bank
matches and reversal/correction records. Only explicit API relationships or recorded
object→voucher links from prior snapshots are used. Historical source links are
labelled; the document button opens the current object's file, not a purported
archived document. The original November invoice link was retained from the actual
CLI snapshot captured on November 30. A missing match is not treated as unpaid.

`export-vouchers.py` reads all voucher details and account definitions via CLI;
`export-settlements.py` reads matches per **statement**, then their match facts.
Unidentified match targets remain unidentified. Snapshot fields are allowlisted;
credentials/raw responses stay outside the published assets and Git.

A posted, not-yet-corrected source can open a correction form. The form only saves
a local proposed gross amount, VAT and reason. It validates VAT ≤ gross; it does not
calculate a posting, FX, VAT treatment or period redirection, and cannot post to HBK.
Already corrected objects cannot be corrected again. Original vouchers are immutable.

This accountant-facing prototype deliberately revisits ADR-0030/ADR-0001's decision
to hide ledger entries, at the user's explicit request. This is **not** an amendment
to production architecture. ADR-0006, ADR-0009 and ADR-0020 remain respected: source
objects own facts, posted vouchers do not mutate, drafts are not vouchers.

Validated desktop/390/320 px: journal, detail, search, source↔voucher navigation,
local correction drafts. Also verified correction links, one-shot correction guard,
confirmed payment round trip, account filtering, CSV, effective corrected invoice
in overview totals; all 410 exported vouchers balance across 1,167 lines.

### Unified voucher lifecycle (supersedes posted-only journal)

The journal now includes business-object drafts and pending approvals under the UI
name “draft voucher”, alongside posted ledger vouchers. The initial snapshot shows
410 posted entries, 9 drafts and 4 pending approvals across all periods. Draft rows
have no final number and no debit/credit turnover; their source-document amount is
shown separately. Drafts are excluded from filtered journal totals and CSV turnovers.
Locally saved correction drafts appear here too.

A draft opens the common workspace: source facts, document, editable manual posting
proposal, balance check, approval and mock posting. The proposal starts blank because
no validated HBK draft was exported. Do not call generate-draft as a read: its FX path
can claim bank settlement lines. All source edits, line edits and lifecycle transitions
here are in browser memory. A mock posting has a clearly marked МАКЕТ number; no live
API writes occur. Source amount/VAT/category/date changes invalidate an existing local
approval. Editing any proposal invalidates its check. The check validates accounts,
positive one-sided rows and balance, not tax treatment or period eligibility.

Correction drafts remain saveable but cannot post: reversal/replacement projection
is not simulated. Real posted records and their history remain immutable. Reset or
reload restores the snapshot, including original approvals.

Validated 1440/390/320 px: unified counts, draft filtering, exclusion from turnover,
unbalanced rejection, check invalidation, draft→pending→mock-posted transitions,
unchanged real voucher count and no page overflow.


### Document-centered navigation (current design; supersedes unified voucher UI)

Primary navigation is Overview, Documents, Bank, Reports, Contacts. Purchases and
sales are **document types**, with independent workflow status filters. Their totals
are shown separately in the combined register. Old purchase/sale links redirect to
the document list with the appropriate type. List filters survive a detail round trip.

Each `#/documents/:id` owns four tabs: Document, Entries, Payments, History/corrections.
Original preview, draft editing/checking/local posting and correction drafts stay in
this workspace. Posted entries are inspected in the Entries tab. Mock posting returns
to the same document, not another queue. Correction drafts belong to their document.

The secondary “Журнал проводок” link is a posted-ledger inspection tool, with no draft
queue or approval actions. Its historical `#/vouchers` URL is retained; old draft URLs
redirect into the relevant document. There are no separate Purchases/Sales/Vouchers
primary work queues. Historical prototype descriptions above record earlier iterations.
The synthetic `?data=demo` override is retired; the approved snapshot is always used.

Validated 1440/390/320 px: combined register counts and type filters, document tabs,
original preview, posted-only ledger and old-route redirects. Also validated local
posting stays in the document, correction drafts attach to its history, list filters
survive returning from a record, and overview metrics open the correct document type.


### Editing document facts

Draft/pending document headers and the facts card now expose Edit directly. One form
edits counterparty (search suggestions from snapshot names), invoice number, tax-point
date, gross amount, VAT, currency and category. Saving does not require posting lines.
Changes update the record, its source object and its cached draft together; the header,
register, search and details reflect the same values. Counterparty changes only affect
the local document; no entity is created or modified in HBK.

Changed facts invalidate a pending approval and checked proposal. Changes to date,
amount, VAT, currency or category clear the manual posting proposal with advance
notice in the form. Posted documents use the same fields in a separate correction
draft, with a required reason. The actual posted record and ledger remain unchanged.
The correction draft retains all fields when reopened; applying it is still outside
the prototype's supported actions.

Checked desktop/390/320 px: counterparty/number/date/amount/VAT editing, invalid VAT
rejection, updates in the register, pending approval invalidation, preservation of
posted data and correction-draft reopening, and form overflow.


### Counterparty directory and creation

Contacts uses the real 74-entity snapshot (including entities without documents), with
search, role filter, ten-row pages and a detail view. Detail documents are matched by
counterparty ID, not name. “All documents” applies an explicit ID filter in the shared
register. The filter can be cleared independently of document type/status.

New Counterparty is available in the directory and in the document editor. Fields:
name, role, country, optional registry number, VAT number and email. Creation is local
browser state only. The picker searches the directory and stores the selected ID.
Creating/cancelling inside a document restores all unsaved document fields; creating
also selects the new record. Duplicate name+country or known registry/VAT identifiers
offer the existing record. No actual onboarding or entity mutation occurs in HBK.

Validated 1440/390/320 px: list pagination, role/search filters, empty results, local
creation, inline creation/cancellation preserving amounts, immediate selection, ID-based
document links, duplicate rejection and horizontal overflow.

### OCR counterparty prefill and journal fields

`python3 design/mock/export-ocr-counterparties.py` reads cached supplier proposals through the read-only document-details endpoint. Run after snapshot exports, before deploy. No OCR reruns or HBK writes. New counterparty from a purchase prefills available supplier name/country; an untyped registration key requires choosing registration number, VAT number, or skipping it. Missing proposals remain manual; sales never reuse supplier proposals as customer details. Existing duplicate checks run before creation. Current snapshot has no structured supplier proposals; the prefill interaction was checked with an in-memory browser fixture only.

The manual entry editor no longer asks for a free-text VAT code without a code directory. Document VAT amount remains editable. This mock does not calculate tax treatment.

### VAT directory

`#/vat` is a read-only catalog mirroring EstoniaCountryPlugin.VAT_RATES and the kernel NULL_STANDARD sentinel. Search by label/code, filter purchase/sale, open explanations. Draft lines select descriptive labels and retain the underlying code on save/add/remove. Current configured rates are not historical rate rules. Legacy reverse-charge is visible but unavailable for new selections; OSS is explicitly unavailable. No tax calculation or automatic tax lines are implied. Verified directory, filtering, details, selection persistence and page overflow at 1440/390 px.

### Reverse-charge worksheet

Purchase entry editor offers an explicit reverse-charge preview for EUR purchases with zero supplier VAT from 2025-07-01, using the current 24% code. Accountant selects EU/non-EU, confirms rate, deduction percentage and cost/asset account. No default deduction entitlement. Calculates integer-cent self-assessed tax, deductible tax and non-deductible cost separately; AP stays equal to document amount. Non-deductible cost uses NULL_STANDARD to avoid duplicating the taxable base. This is a manual mock worksheet, not HBK tax eligibility or historical rate resolution; OSS and other templates remain unavailable.

Apply explicitly replaces all draft lines; cancel keeps the existing editor intact. Undo restores prior lines until another edit. Economic document edits clear the worksheet. Nothing is written to HBK. Browser checks at 1440/390 px cover 0/50/100% deductions, balance, save, undo and rejection of supplier VAT.

### Account directory and architecture

`#/accounts` browses the actual snapshot chart, shared with the draft selector through `accountChart()`. Search, usage filter, ten-row pages and account details link to related journal entries. Turnovers sum only the selected account's lines over the snapshot (including reversals, excluding drafts), not whole-voucher totals or an asserted account balance. Unsupported metadata and configuration writes are not fabricated.

[ADR-0044](../../docs/adr/0044-plugin-backed-tax-and-account-directories.md) records the production boundary: backend directories, country-plugin tax decisions, kernel account ownership plus plugin extensions. The browser VAT catalog and calculation are disposable mock fixtures pending backend integration.
