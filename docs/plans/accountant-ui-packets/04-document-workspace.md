# Packet 04a — document workspace and source verification

Work only in `/root/.cache/hbk-worktrees/accountant-ui`. Redesign the existing `books/ExpenseScreen.tsx` and `InvoiceScreen.tsx` as a working accountant document workspace, reusing current logic. You may introduce a small shared presentation component under `documents/`, but do not change the new register model or its filters in this packet.

Use a 72rem desktop workspace with a readable document/counterparty title, number/date/status and amount; do not make a giant signed amount the sole title. Group Facts, History and actions clearly. Show primary draft action and Edit draft near the facts; existing New/Edit/Correct/Attach forms and guards stay mounted by epoch as before. No arbitrary posted edits. Preserve period-origin notices, return navigation, screen-entry focus, pending approval links, correction and sales PDF revision flows.

Desktop: source document alongside facts in a bounded panel with `min-h-0` and working internal scroll; reuse `DocumentSourcePane` for original PDF/image. Never reimplement pdf.js. Mobile: explicit Facts / Source view or existing full-screen viewer, keep data/form values across switches; no duplicate tabstops or unnecessary file fetch while source hidden. Show missing attachment action where currently supported. Distinguish original evidence from current customer-facing invoice PDF (`current_document_id ?? document_id`) and preserve both existing revision affordances.

Keep existing action labels where tests rely on their workflow; visible surrounding labels may become more accountant-friendly. Fix InvoiceScreen VAT currency display (currently hardcodes euro) using actual invoice currency. Do not invent journal entries or payment history. Backend-generated Entries tab and posted ledger links arrive in later ADR integration packet; omit until real API is wired. Do not add disabled decorative tabs.

If introducing a shared layout, its API should own layout only, not duplicate mutation state. Do not touch `lib/unsavedChanges.tsx`, `lib/resultLog.tsx`, `lib/returnNavigation.ts`, `lib/popRestoration.ts`, `books/posting.ts`, auth or API mutations. Keep current source-preview identity/cache/security/focus behavior.

Run relevant expense/invoice/edit/attach/correction/PDF revision tests with workers2 and build; report any existing test whose behavior intentionally changes rather than deleting it. Browser interaction will be checked by coordinator. Do not commit/push/deploy. Stop after this packet.
