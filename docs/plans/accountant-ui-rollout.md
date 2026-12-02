# Accountant UI rollout

Status: implemented and verified; draft PR prepared for review. Branch: `feat/accountant-ui`. Baseline: main `f31e548b`.
Design reference: `/root/.cache/hbk-worktrees/ui-redesign/design/mock` at `9ff408e1`.
Owner: Codex; implementation worker: pi / opencode-go / deepseek-v4.1-flash, Herdr right panel. Fable: independent review on request.

## Target

Carry the approved quiet white/gray/blue design into the real React/API app, including compact document registers, responsive document workspaces, useful overview blocks, bank/reports, counterparties and reference directories. Preserve existing intake, approvals, corrections, uploads, accessibility, pending/unsaved guards and durable operation-result behavior. No mock snapshot, credentials, copied production documents or browser-only accounting may enter production assets.

## Ordered work packets

Each packet is assigned separately; worker stops with changed files and checks. Coordinator reviews diff, runs relevant checks, inspects desktop/mobile where relevant, fixes defects and records a checkpoint before moving on.

- [x] 01 Shell and visual foundation: quiet palette, desktop sidebar, content density, responsive mobile navigation/sheets; preserve routes and guards.
- [x] 02 Overview: actionable blocks based on real query data, clear error/loading/empty states, links to exact work queues.
- [x] 03 Documents register: purchases/sales as document types, compact columns, pagination, search, statuses/reconciliation icon, usable mobile layout; retain intake and credits.
- [x] 04 Document workspace: source preview that scrolls, facts/entries/payments/history where supported, draft editing of counterparty/amount/tax/currency/date, immutable posted facts and correction flow. Keep existing API operation guards.
- [x] 05 Counterparties: searchable directory and detail, creation/selection from document, OCR prefill only from supplier proposals where valid; preserve unsaved document fields and duplicate handling.
- [x] 06 Bank and reports: apply layout to existing working flows; preserve reconciliation, statements, imports and report/period functionality.
- [x] 07 Account and VAT directory surfaces: use real backend data; account drilldown and named selectors. No hardcoded jurisdiction catalog in production UI.
- [x] 08 ADR boundaries: record deliberate production expansion beyond ADR-0030's original hidden-ledger scope. Implement ADR-0044 account API and country-plugin-owned VAT metadata/capabilities with effective-date/context semantics and honest unsupported cases.
- [x] 09 Tax preview integration: read-only projection using existing country-plugin decisions and kernel assembly. Never invoke a draft generator that claims settlement lines. Reuse posting logic, keep missing-fact holds, avoid client tax calculations and unconditional deduction. Cover preview non-mutation and parity.
- [x] 10 Final integration: browser acceptance at 1440/768/390/320, keyboard/focus/scroll, source previews, loading/failure states, regression suites/build/lint, reviewer pass, fixes, reviewable commits and PR.

## Completion criteria

Every functional promise is wired to real endpoints or explicitly unavailable; no decorative dead controls. Old URLs remain usable. A draft is a business-object state, not a posted Voucher. Accounts are kernel-owned plus plugin extensions; jurisdiction VAT decisions belong to country plugins. OSS is never declared implemented by adding a UI option. Tests cover accounting boundary changes and interaction regressions, without weakening existing checks to pass. Use local isolated data or browser API fixtures for screenshots; never post test transactions to the real instance. Existing public mock can remain available. Production rollout requires its normal final review; do not overwrite live bookkeeping during implementation.

## Progress and evidence

- Plan created; implementation worktree isolated from main and the prototype branch.
- ADR-0045 explicitly records the user-authorized change from hidden-ledger presentation to accountant inspection; posting invariants remain unchanged.
- Local Vite at 127.0.0.1:8193. Browser fixture harness `.qa/ui-browser.cjs` intercepts every API call with synthetic data (no real token); screenshots in `/tmp/hbk-accountant-ui-qa`.

## Navigation decisions

Keep the production app's existing English locale for this implementation; do not mix Russian labels into an otherwise English app. The reference mock governs layout and workflow, not a new localization system. Overview becomes the landing workspace. Documents is the unified register for expense/sales/credits; raw archived source files remain a distinct source/archive view, not a duplicate accounting item. Inbox remains a real queue reachable from Overview and Documents (existing `/inbox` deep links retained). Desktop exposes directories as secondary navigation; mobile must keep a bounded set of primary actions and offer directories/settings through a reachable More surface. Never cram eight tabs into a 320px bottom bar.

Fable's review: reuse existing `CounterpartyField`, entity screens, source preview and operation guards. Do not copy mock accounting or private snapshot assets. Preserve currency-separated totals, route return position, credit-note/correction flows, pending operation semantics. Backend preview boundary is reviewed by the coordinator, not delegated as an unbounded worker task.

## Backend reconnaissance for later packets

`ExpensesService.generateDraftVoucher()` is NOT a safe UI preview: it may claim `bank_settlement_usage` and write audit events. `previewPatchedDraft(id, patch)` already calls the shared `buildDraftVoucher()` without the claim/audit step and is the candidate reuse seam; inspect nested reads/FX behavior before exposing it. Existing `/admin/accounts` provides account rows plus signed base-currency balances; inspect whether a narrower public API view should reuse that repository query. Posted voucher reads exist at `/api/vouchers` and `/api/vouchers/:id`; their presence does not authorize posting arbitrary browser lines. CountryPluginRetrieval already has dated `getVatRate(code,onDate)` but no discoverable directory contract.

- Packet 01 accepted after coordinator diff review, build and lint, all 151 web test files / 1550 tests passing, and synthetic browser screenshots at 1440/768/390/320. Existing long registers are deliberately addressed in packet 03.
- Fable preview review saved at `/tmp/hbk-tax-preview-review.md`: use the shared expense projection seam, not advisory `CountryPluginRetrieval.previewExpenseTreatment` (it omits dated/context facts). Preview may populate the reference FX cache but must never write ledger/business objects, approval state, settlement reservations, audit or outbox; state this explicitly. Prefer explicit preview action, not requests per keystroke. Normal posting must revalidate; do not claim a projected response is a rules/policy approval.

- Packet 02: Overview implemented with real shared queries; 9 focused tests and build pass. Coordinator fixed effective/cancelled amounts during review, removed technical UI wording, added five-item mobile navigation and desktop counterparties, and verified screenshots at four widths. Root now opens Overview; mailbox callback routing remains unchanged.

- Packet 03 accepted: unified register, URL-backed search/filter/pagination, preserved browser Back, typed identity and currency-separated totals. Coordinator review corrected early page clamp, cancelled states, mobile reconciliation SVG, 44px source targets and compact mobile rows. 90 focused tests passed; browser source preview isolation and pagination Back passed at 1440/768/390/320; long-name/large-amount stress passed. Overview follow-up adds bank reconciliation and open-period work, queue polling and upload action.

- Packet 04a accepted: shared document workspace, bounded original preview, phone Facts/Source, existing draft/correction/attachment actions preserved. Removed inferred VAT percentages; currency-correct invoice VAT. 136 focused tests, build/lint passed; coordinator browser verified four widths, desktop/mobile source scroll and editable draft amounts. Entries remain for packet09 integration.

- Packet 05a accepted: compact paginated counterparty directory, grouped detail, preserved roles and origin state, consistent navigation labels. Fixed pre-existing mixed-currency totals and credited/cancelled expense amounts. 277 focused tests; final settings/queries120, build/lint passed; coordinator normal and stress screenshots at four widths passed. Packet05b (inline creation during draft edit) follows.
- Fable review03/04 addressed: authoritative expense source ID, cancelled/effective amounts, honest totals, retained advanced filters, currency-correct invoice posting result, filtered completion return, semantic table roles and contextual source labels. Browser verified delete returns to original filtered register and source still scrolls at desktop/mobile.

- ADR integration discovery: existing production forms (not just the mock) hardcode 22% and infer VAT from gross (`STANDARD_VAT_RATE_PCT`, `vatFromGross`). Packet09c explicitly removes this across new/manual-classification/bank/credit-note forms, preserving recorded/OCR VAT and requiring explicit document VAT when unknown. This is required before ADR0044 can be marked implemented.

- Packet05b accepted: searchable counterparty selection and inline creation while editing expenses/invoices; recorded IDs survive delayed lookup and failed additions preserve document fields. 706 focused tests and build/lint passed; coordinator verified new supplier plus edited amount on desktop/mobile and reviewed shared pending-operation behavior.

- Expanded ADR audit captured in packets09d/09e: remove unpersisted no-receipt→VAT0 UI behavior, require explicit zero-VAT bank-fee confirmation, remove prepayment browser arithmetic/default-first-code, and replace approximate client INF eligibility with ordinary invoice-number completeness. OCR zero requires operator confirmation because the existing extraction schema cannot distinguish unknown from zero. Backend extraction provenance remains a separate limitation; no claim it is solved by the UI.

- Isolated real API smoke server prepared at127.0.0.1:8293, DATA_DIR=/tmp/hbk-accountant-ui-smoke-data, synthetic EE organization and draft facts only. Real browser routes at1440/390/320 passed without page/API500 errors or horizontal overflow. Worktree under hidden .cache requires serving an identical built artifact copy from/tmp because Express sendFile denies hidden parent paths; this is QA setup, not a production route change. Currency-fact follow-up09f preserves explicit editable transaction currency.

- Packet09g closes the common reverse-charge workflow: expense PATCH already supports explicit eu_vat_facts but UI exposes none. A guarded saved-facts editor will resolve common service/goods missing facts without a browser tax decision; richer unrepresented facts remain preserved. Real API inline supplier creation plus amount editing passed at1440/390.

- Packet06 accepted: compact bank workspaces and neutral reporting cards, semantic headings/focus, explicit declaration loading/error/stale states with retry. Bank/reports233 and shell129 tests passed; coordinator final44 focused tests, build/lint and four-width normal/stress browser checks passed. Coordinator removed repeated row copy, clamped long bank names and corrected wide-amount column collision. No tax/reconciliation operations changed. Next08 supplies API needed by07 reference UI.

- Packet09e completed by coordinator alongside08 backend work: removed client INF threshold/eligibility arithmetic and unproven filing claims; retained guarded invoice-number repair, stale/error checks and last-row sheet lifetime. Report document totals now separate currencies, use effective expense amounts and exclude cancelled purchases; safe-range formatting protects existing Books totals too. Standard/reduced report captions no longer assert a hardcoded percentage for historical periods. 124 relevant tests covered (final sections15 and report-label24 passed), build/lint and four-width mixed-currency browser checks passed.

- Packet09f manual-create portion completed: explicit currency on new expense/invoice, captured operation facts and currency-aware results. 45 focused create/validation/lookup/submit/counterparty tests covered (final create6 passed), build/lint passed; real isolated API browser created USD expenses and invoices at1440/390 and verified stored amounts/currency. Remaining09f classification/correction labels follow09c.

- Packet09d prepayment portion completed by coordinator: explicit VAT treatment choice with available-code validation, no browser VAT amount calculation, no hardcoded invoice deadline, currency-aware captions. 33 bank/return-history tests and typecheck/lint passed. Bank expense/whole-fee facts remain for worker packet09d.

- Coordinator09b/09f display cleanup: approval and OCR facts show recorded VAT amounts without inferred percentages, preserve actual document currency, and source amounts no longer assume every document is an expense. Correction and classification confirmations use document currency. Final73 targeted tests, TypeScript and lint passed; broader400-test run had one obsolete signed-source expectation, corrected and rerun.

- Packet08 accepted: plugin-owned descriptive VAT directory, strict calendar query, dated rate resolver reuse, explicit fallback/legacy/kernel ownership and capability limits. Existing account endpoints reused with honest provisioning boundary in ADR0044. Pi249 unit tests +5 e2e passed; real isolated API historical22/24 rates, invalid queries and unauthenticated401 passed. Rebuilt native XML validator; expanded reporting tests110 pass, one snapshot immutability test under separate baseline investigation before final acceptance.

- Packet09d completed: explicit recorded bank-expense VAT, no receipt-based tax decision, explicit zero-VAT fee confirmation; separate evidenced conversion-fee behavior unchanged. Bank/completion-history172 tests and focused lint passed; four-width route and desktop/mobile confirmation browser checks passed. Shared TypeScript check awaiting in-progress07 test cleanup.

- Extended reporting regression resolved: Fable isolated a cross-Jest-realm native SQLite error-constructor mismatch under --runInBand; database triggers do reject mutations. Snapshot invariant test now matches rejection message structurally and verifies unchanged persisted payload after UPDATE/DELETE attempts. Same8 suites/111 tests now pass including XML/XSD coverage; no production database code changed.

- Packet09c manual-create portion completed: explicit recorded VAT, no22% default or gross-edit recalculation. Five create suites46 tests, lint and TypeScript passed. This also clears the shared TypeScript check pending during07 work. Remaining09c classification and credit notes follow backend preview.

- Packet07 accepted: real read-only Accounts/detail and VAT directories, URL search/filter/pagination, dated queries, accessible disclosures, explicit fallback/static/legacy/kernel metadata. Coordinator caught missing regex capture groups that broke historical date selection, removed double URL decoding, and cleaned redundant capability copy. Pi176 reference/settings/router/layout tests +build/lint passed; real-API browser at1440/768/390/320 passed account list/USD detail and2024-06-01 historical22% directory; screenshots reviewed.

- Packet09g editor implemented: guarded explicit tax facts on draft/pending expense, no inferred boolean answers, preserved additional facts/evidence, pending-approval consequence explained. Editor/workspace33 tests passed; real API browser at1440/390/320 saved and verified facts; TypeScript/lint passed. Preview links and RC end-to-end acceptance await09a/b. Also corrected desktop Settings active marker appearing on legacy /books detail paths.

- Packet09c credit-note portion completed: explicit recorded VAT and own date, currency-correct amounts. Five credit-note tests, TypeScript/lint passed;17 production pending/unsaved-route tests pass with explicit VAT fixtures. Remaining client defaults are in classification sheets.

- Packet09a accepted: saved-facts expense/invoice projection endpoints reuse existing builder with before/after status/fingerprint/org-context guard; no voucher identity, operational writes or invented FX provisionality. Pi128 unit tests +16 e2e passed and server build/typecheck/lint. Root real isolated API: unresolved EU-service facts422, save explicit facts, RC projection200 with cost10000/VAT receivable2400/AP10000/VAT payable2400; complete SQLite snapshots unchanged for held and projected calls. Invalid IDs/body refused.

- Packets09c/09f complete: removed last browser VAT arithmetic/default22 and missing-currencyEUR fallback. OCR0 requires explicit document check or manual amount entry; late prefill preserves operator choices. All incoming+money386 tests passed, then targeted25 including new zero/currency cases passed. TypeScript/lint and desktop/mobile browser OCR workflow passed. Unused tax-arithmetic helper/constant removed.

- Coordinator final backend review: reference-only reduced/zero codes are distinct from automatic treatments; EE directory date coverage is explicit and unknown query keys are refused. Preview conflicts carry structured retry guidance. The preview fence reuses the actual bank-settlement resolver so changed automatic candidates, selected lines or counterparty identity cannot leave stale valuation evidence. A real-stack test changes the bank descriptor mid-projection and expects refusal. HTTP E2E covers bank fallback without settlement claims, operational-table byte equality and retained FX cache rows. Review also exposed inherited base currency: server projection and organization reads now return the resolved currency; the browser never substitutes EUR.
- Browser acceptance of packet09b against the isolated real API passed at1440/768/390/320: missing EU facts → open editor → save → four reverse-charge lines → saved amount change → refreshed projection; posted expense reads its immutable entry and never calls preview. Final screenshot refresh follows the base-currency fix.

- Packet09b accepted after independent review and fixes: explicit saved-facts projection, immutable recorded-entry reads, structured refusal actions to the correct editor/counterparty/organization, conflict-triggered refetch, session/document/version fencing, corrected-entry identity, resolved base currency, currency-separated exact totals and actual bank evidence. Phone Facts/Source switching preserves the preview. Labels use current directories without reinterpreting historical entries. Focused UI tests33; source-state retention5; create/Back guard10. Final whole-web regression runs after Pi stopped editing.
- Fable final UI findings were acted on: the initial inherited-currency gap, mobile remount, misleading correction wording, wrong missing-fact destinations and unresolved-account links were corrected. The existing API does not expose a complete original/reversal/correction chain from a document read; the current corrected entry is labelled and this view says earlier entries are unavailable rather than fabricating links.

- Final frozen-tree verification: full web169files/1701tests passed with no unhandled errors; full server212suites/2576tests passed (existing2suites/8tests skipped); tax-preview+VAT-directory HTTP coverage14tests across final targeted runs. Builds/typecheck/lint passed. Real API phone/source retention and explicit inherited base currency verified at all four widths. Screenshots and reproducible acceptance descriptions are in [accountant-ui-evidence](accountant-ui-evidence/README.md). Fable follow-up found no remaining blocker. Production was not deployed by this implementation task.
