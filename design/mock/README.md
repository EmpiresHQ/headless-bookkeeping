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
