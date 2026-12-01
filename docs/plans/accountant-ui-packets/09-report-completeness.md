# Packet09e — truthful document completeness, no client INF threshold

Only implementation worktree. The current InfGapsSection claims likely INF annex gaps using a browser-owned EUR1000 threshold and adds raw foreign currencies. There is no authoritative INF-row JSON endpoint. Remove this client tax eligibility calculation entirely.

Replace it with explicitly ordinary document completeness: posted/live in-period supplier expenses missing supplier invoice numbers. Rename helper/component accordingly, remove INF_THRESHOLD_NET. Show all such expenses regardless of amount/currency, clear label “Supplier invoice numbers”, and explain this is document completeness, not a declaration eligibility check. Never claim an invoice number is legally required for every row or that zero gaps proves filing readiness. The server-generated filing/download remains authoritative. Keep the existing FixInvoiceNumberSheet operation and locked-period rules, loading/stale/error notices, and sheet mounted after last row is fixed. Display each row's actual currency. Tests cover low amounts, mixed currencies, excluded drafts/cancelled/out-of-period, query failures and last-row repair.

Do not change backend reporting rules, filed evidence, exports or locking. Focused reports/queries tests and build, no commit/push; stop.
