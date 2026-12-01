# PR #430: accountant workspace review follow-up

Review baseline: `dc728a48f677eb811e6c7e9b591e7c6403e7e45c`.
The six functional findings were reproduced at the operator UI/API boundary before implementation. Pi (DeepSeek v4.1 Flash) implemented small packets; the coordinator reviewed each diff, added regression cases for gaps, and consulted the original Fable reviewer.

| Finding                                                    | Result                                                                                                                                                                                                                                   |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1: clearing the final tax fact saved `{}`                 | Saving an empty fact set sends `null`. An already saved empty object can also be explicitly cleared without first inventing a fact. Explicit `false` and unrepresented evidence survive.                                                 |
| S2: recorded counterparties of another role blocked edits  | Recorded identities resolve against the full entity directory. New choices remain role-filtered; edits retain the recorded ID.                                                                                                           |
| S3: refetch silently removed preview guidance              | A same-document reload explains invalidation of successful, failed and in-flight previews. Results, missing-fact guidance and notices remain owned by their document/session.                                                            |
| S4: partial register totals looked complete                | Totals distinguish loading/unavailable sources from empty results. Completeness, counts and position restoration follow the included document kinds.                                                                                     |
| S5: source/base amounts labelled EUR                       | Source amounts retain document/transaction currency. Matching amounts use the effective organization base currency. Operations capture their currency with their amounts; unread organization data is not treated as an absent currency. |
| S6: missing-fact actions opened forms without those fields | The tax-facts editor accepts recorded special-service observations, journey legs and country distances. Draft-only facts route to Edit draft; unsupported requirements retain backend guidance without a false editing action.           |

## Boundaries

- These are UI corrections. Tax decisions and projections remain backend-owned under ADR-0044/0045; no browser tax rates, deductions or FX calculations were introduced.
- S1 deliberately does not reinterpret existing API data automatically. An API-created `{}` still has the backend's existing meaning until an operator explicitly clears it through Tax facts. No data migration or bulk financial change is included.
- Preview reload invalidation remains conservative: organization/counterparty changes can matter even when the document's own fields have not changed.
- This follow-up addresses the six functional findings, not every standards observation or suggested feature from the wider review.

## Verification

Regression coverage includes clearing/repairing tax facts, preserving false/evidence, cross-role expense/invoice edits, failed/in-flight previews and session switches, incomplete totals and type filters, source/base/unknown currencies, currency changes during an operation, and special-service facts/validation/routing.

Real isolated API/browser checks passed at **1440 / 390 / 320 px**: domestic tax-fact clear/save/preview roundtrip, retained cross-role counterparty with a saved amount edit, and persisted hire/journey observations. Screenshots were inspected at desktop and phone widths; data is synthetic.

[Desktop special-service facts](accountant-ui-evidence/review-tax-facts-1440.png) · [Phone special-service facts](accountant-ui-evidence/review-tax-facts-320.png)

- Web build/typecheck and full web lint passed; final test-only selector edits also passed lint.
- Full web run exercised **169 files / 1,735 tests**: 1,733 passed and two navigation tests exposed overly exact heading selectors. After matching the document identity with its optional queue-position suffix, both affected files passed: **67 / 67 tests**. No assertions were removed.
- Collapsing invalid special-service fields still exposes an actionable validation message; checked in the browser at **1440 / 320 px**.
- CI on the updated PR provides the final complete-suite gate.
