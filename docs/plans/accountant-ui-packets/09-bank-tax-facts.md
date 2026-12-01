# Packet09d — bank facts without browser tax rules

Only implementation worktree. Read ADR0044 and Fable audit `/tmp/hbk-client-tax-audit.md`. Preserve runBankExpense partial-chain recovery, pending/unsaved guards, durable results, conversion-fee evidence and reconciliation semantics.

- TxCreateExpense starts with blank explicit document VAT, never22%. Currency labels use tx.currency. Remove docPolicy choices entirely: they are not persisted and currently falsely turn missing receipt into VAT0/no deduction. Instead show factual note: no source attached yet; attach the receipt to the expense, and tax treatment is checked before posting. Enter recorded VAT explicitly (including0); receipt absence never rewrites it or decides deduction. Keep validation VAT<=gross. Already-created expense recovery uses frozen server facts and cannot be blocked by blank/editable form state. Verify original resume tests.
- Whole-line Bank fee shortcut: keep it only with explicit confirmation that the bank document states zero VAT for this fee. No default jurisdiction claim about financial services. Operator can use normal Create expense for a fee with VAT or other facts. Require confirmation before starting the chain, clear explanatory label, do not introduce a blanket warning for unrelated actions. Retrying an already-created chain uses its recorded facts. The separate explicitly evidenced conversion-fee server operation is unchanged.
- PrepaymentSheet: remove browser VAT amount arithmetic even when rate came from API. Show selected treatment and that backend determines resulting entries. Require explicit VAT treatment selection for taxable supply; no `vatTreatments[0]` fallback. Keep unresolved/non-taxable explicit choices and server-rejection behavior; no new tax regime.
- Audit changed currency receipts/labels for tx.currency, including whole-fee result; no implicit EUR.

Focused bank tests/build/lint and desktop/mobile sheet inspection. No commit/push; report changes and stop.
