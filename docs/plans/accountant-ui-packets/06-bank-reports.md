# Packet 06 — bank and reports visual integration

Work only `/root/.cache/hbk-worktrees/accountant-ui`. Apply approved quiet white/gray/blue design to existing bank and reports working screens. Reuse all existing operations, query models, pagination/selection/search/position and guards.

Bank: StatementsScreen, StatementScreen and TxScreen should look like accountant workspaces with compact statement/transaction data, exact money and currency, clear unmatched/matched/conflict/disposition states, visible import/matching actions. Keep canonical bank movement identity distinct from statement import artifacts; do not aggregate duplicate imports as independent movements. Preserve import-conflict, duplicate-repair, result receipt, partial-match and expense-creation flows. Do not hide supported operations to simplify layout. Mobile uses bounded readable rows and44px controls.

Reports: ReportsScreen and PeriodScreen should group open work and period history in neutral surfaces with accent on the next action. Remove giant solid-color hero dominance; keep current/oldest period and filing/lock/submission semantics truthful. No invented due dates, paid claims or zero amounts while unavailable. Keep all filing, export, unlock/lock, evidence and source links and original tests. Long period titles/large amounts must not overflow320px.

Inspect related details instead of blindly changing class names. Do not alter ledger/backend calculations, bank reconciliation services, auth or guards. Run focused bank/reports tests (workers2) and build, report purposeful label changes. No commit/push. Stop.
