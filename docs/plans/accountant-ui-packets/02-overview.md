# Packet 02 — real-data Overview

Work only in `/root/.cache/hbk-worktrees/accountant-ui`. Read rollout plan and ADR-0044/0045.

Implement a small new `packages/web/src/overview/OverviewScreen.tsx` and focused tests, expose `/overview` in the lazy router. Do not yet change the default route or navigation items (coordinator handles navigation next). Existing UI locale is English.

Use the existing query hooks (same cache keys) for expenses, sales invoices, pending approvals, needs-triage queue and organization. No new server endpoints in this packet, no mock data, no calls to generate-draft/post. Layout should be a bounded 72rem workspace, clear title, top action links, two-column white bordered sections desktop / stacked mobile, quiet blue links, compact list rows.

Visible blocks:
- Needs attention: triage count → `/inbox?seg=triage`; pending approvals count → `/inbox?seg=approvals`. Do not sum draft objects and approvals as unique tasks.
- Draft documents: separate acquisition and sales counts with links to `/books?seg=expenses&status=draft` and matching invoices filter. Verify actual filter parameter/value; use the existing filter constants, not guessed URLs.
- Recent documents: latest five expense/invoice source objects merged by date with kind, counterparty name, currency amount, status; route to existing detail paths. Distinguish the two types' IDs. Load entities through shared hook. No adding unlike currencies or calling sales minus purchases cash/profit.
- Working links: Bank, Reports, Counterparties, Documents. Only links to existing screens. Upload/new flows can remain on Documents, don't add non-working buttons.

Each block has understandable loading/error/empty states. Failed queries must not show zero or all-clear. A failed side must not hide a successful independent block. Counts update through existing shared query invalidation. Date ordering deterministic without mutating query data. Header and controls fit 320px with minimum 44px touch targets; no fixed height that clips content.

Do not change `lib/unsavedChanges.tsx`, `lib/resultLog.tsx`, `lib/returnNavigation.ts`, `lib/popRestoration.ts`, `books/posting.ts`, auth, existing tests, or other screens. No production documents/snapshot copied from mock. Consult mock layout only, not its calculations. No commit/push/deploy. Run relevant overview tests with `--maxWorkers=2 --minWorkers=1` and build/typecheck. Report changes/checks and stop.
