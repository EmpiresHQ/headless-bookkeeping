/**
 * Kernel-level posting convention: the VAT code that marks a VoucherLine as
 * NOT subject to VAT reporting.
 *
 * This is a KERNEL convention, not a jurisdiction VAT code. The posting layer
 * (PostingService, PostingPipelineService) tags non-VAT-reportable lines
 * (AR, AP, Bank, Equity, …) with this sentinel so the semantic tier and VAT
 * reports skip them. It is the SOURCE OF TRUTH for "this line carries no real
 * VAT code" — owned by the kernel, never by a country plugin (ADR-0002: a
 * country plugin is the sole resolver of a *jurisdiction* VAT code, which this
 * is not).
 *
 * The literal value `'NULL_STANDARD'` is PERSISTED on existing voucher_line
 * rows and matched by value — do NOT change the string.
 *
 * This is a deliberately dependency-free leaf module so both the kernel
 * posting layer and a country plugin (which may legitimately list it among the
 * codes it recognizes) can import it without a circular dependency on the
 * posting module.
 */
export const NULL_VAT_CODE = 'NULL_STANDARD';

/**
 * The ONE description of the kernel's non-reportable sentinel (ADR-0044).
 *
 * Every plugin that recognizes `NULL_STANDARD` in its code listing spreads
 * THIS value, so the sentinel's meaning cannot drift between plugins. It lives
 * in this dependency-free kernel leaf (not in a plugin) because the sentinel is
 * kernel-owned: a plugin may recognize it, not define it.
 *
 * Plain `as const` on purpose — the kernel must not import a plugin module (not
 * even a type) to describe its own sentinel. A plugin's directory type accepts
 * these literal values structurally.
 *
 * The numeric rate is deliberately absent: it is read through the plugin's
 * `getVatRate(code, onDate)`, which returns 0 for the sentinel, so a second
 * copy here could not drift from the answer.
 */
export const NULL_STANDARD_VAT_DESCRIPTION = {
  label: 'Not subject to VAT reporting',
  direction: 'none',
  purpose:
    'The kernel’s non-tax-reportable sentinel. It is a posting convention, not a jurisdiction VAT regime, and it feeds no return row.',
  lifecycle: 'current',
  rateBasis: 'static',
  owner: 'kernel',
} as const;
