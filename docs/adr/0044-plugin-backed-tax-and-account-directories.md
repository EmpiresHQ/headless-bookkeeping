# Tax and account directories expose backend authority to the operator

The operator needs discoverable VAT treatments and a chart of accounts, not free-text codes or tax logic embedded in the browser. The UI reads these directories through the API. Country-specific tax metadata and decisions come from the active country plugin; the effective chart combines kernel accounts with plugin extensions. This extends the boundaries in [ADR-0002](0002-country-plugin-boundary.md) and [ADR-0042](0042-composed-eu-vat-decisions.md), rather than creating a second accounting engine in the UI.

## Decision

- **VAT directory:** the country plugin supplies its codes, human-readable meanings, applicability, dated rates and supported capabilities. Historical codes remain identifiable but need not be selectable for new operations. OSS cannot become supported merely by adding a label or a rate. The kernel's non-tax-reportable sentinel remains kernel-owned; it is not a jurisdiction VAT regime.
- **Tax preview and posting:** the backend uses the same country-plugin tax decisions for both. The plugin resolves treatment, rate, deduction entitlement, rounding and tax-specific account/code mappings from dated transaction facts and organization context; the kernel composes and validates the double-entry projection. The UI collects facts and explicit confirmations and displays amounts, reasons, missing facts and projected entries. It does not infer a rate, default deduction to 100%, maintain an EU membership list or implement its own reverse-charge calculation. Unknown or unsupported treatment is returned explicitly. Posting revalidates current facts through the normal pipeline; a preview is neither a posted Voucher nor permission to bypass holds.
- **Account directory:** the kernel owns the canonical accounts and their accounting meaning. The country plugin may extend or refine the chart, not replace it. The API exposes the effective chart with stable codes, names and available metadata on purpose and selectability. Both directory pages and entry selectors consume the same authoritative data. Historical references must remain readable when an account or tax code is no longer available for new use.
- **Operator workflow:** VAT and account directories are browse/search/detail surfaces. Selecting a code does not establish its applicability. The existence of a directory does not authorize creating arbitrary VAT codes or changing system accounts; configuration writes need a separately designed, validated backend operation. Account details can link to related entries where that UI capability is available.

## Consequences

The UI-redesign prototype currently copies VAT metadata and calculates a restricted reverse-charge example in browser JavaScript. Those are disposable interaction fixtures, **not an implementation of this decision**; production integration must replace them with API-backed directories and backend projection. The account snapshot is likewise a prototype export, not a second source of truth. This ADR records ownership and contracts, not completed endpoints or OSS support.

Whether the production UI exposes editable entry projects is a separate scope decision: [ADR-0030](0030-operator-spa-on-headless-kernel.md) currently restricts it to business objects. The prototype explores that departure; this ADR does not silently supersede that restriction or the immutable-posting and correction rules.

## Implementation boundary

The first production directory API exposes plugin-owned VAT descriptions through `GET /api/vat-codes?on=YYYY-MM-DD`; dated rates are read through the plugin's existing rate resolver. Static-rate limitations, unsupported capabilities and neutral fallback identity are explicit. This reference endpoint does not select treatment or make an unsupported regime available.

The account directory uses the existing persisted kernel chart through `GET /api/accounts` and `GET /api/accounts/:code`. Today that chart is seeded by migrations; it has no retirement/selectability metadata or dynamic country-plugin account provisioning. The UI must report only existing metadata. Plugin extensions remain an architectural capability requiring a separately validated provisioning change, not invented account records or flags in the browser.
