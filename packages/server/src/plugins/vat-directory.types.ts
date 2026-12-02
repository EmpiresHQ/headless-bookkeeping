import type { VATCode } from './country-plugin.interface';

/**
 * Plugin-owned VAT directory metadata (ADR-0044, packet 08a).
 *
 * The directory DESCRIBES codes; it never decides a treatment and never
 * authorizes a manual choice. Applicability stays with the posting/preview
 * facts resolution. The numeric rate is NOT part of a description: it is read
 * through the plugin's existing `getVatRate(code, onDate)` at the requested
 * date, so a dated history can never drift from a second copy here.
 */

/**
 * What the code does on a document. `reverse_charge` means the acquisition
 * whose VAT the buyer self-assesses (the code is on the purchase side).
 */
export type VatCodeDirection = 'output' | 'input' | 'reverse_charge' | 'none';

/**
 * `current` = assigned by current posting rules; `recognized` = readable
 * reference only, not assigned automatically; `legacy` = still valid for rendering
 * documents that already carry it, but nothing new produces it.
 */
export type VatCodeLifecycle = 'current' | 'recognized' | 'legacy';

/**
 * Where the rate answer comes from. `dated` = the plugin has an effective-
 * date history for this code and `getVatRate(code, date)` answers for that
 * day. `static` = a single current value; it makes NO claim about historical
 * periods (a past-date answer for it is the present rate, not history).
 */
export type VatRateBasis = 'dated' | 'static';

/**
 * `plugin` = a jurisdiction code the plugin owns. `kernel` = the kernel's
 * non-tax-reportable sentinel (`NULL_STANDARD`): a posting convention, not a
 * jurisdiction VAT regime, and never offered as one.
 */
export type VatCodeOwner = 'plugin' | 'kernel';

export interface VatCodeDescription {
  code: VATCode;
  /**
   * Human meaning WITHOUT a percentage. The number is shown only from the
   * dated `rate.value`; a code name or label must not become the rate.
   */
  label: string;
  direction: VatCodeDirection;
  /** What the code is for / when it applies, in plain words. */
  purpose: string;
  lifecycle: VatCodeLifecycle;
  rateBasis: VatRateBasis;
  owner: VatCodeOwner;
}

/**
 * What the plugin says it does and does NOT implement. The plugin owns this:
 * the API only repeats it, so no controller can claim a capability the plugin
 * has not implemented. `oss: false` is a statement of the current
 * implementation, not a switch — nothing turns it on by selecting a code.
 */
export interface VatDirectoryCapabilities {
  /** Whether the One Stop Shop (Union scheme) treatment is implemented. */
  oss: boolean;
  /** Honest limitations the UI must show (empty = none beyond the note). */
  limitations: string[];
}

export interface VatDirectoryPluginInfo {
  /** Plugin identity, e.g. 'EE' or the neutral 'null'. */
  id: string;
  /** Statutory jurisdiction (ISO code), or null for the neutral fallback. */
  jurisdiction: string | null;
  /** True ONLY for a real statutory implementation. */
  statutory: boolean;
  /**
   * Honest limitation the UI must show when present (e.g. "neutral fallback —
   * no country-specific implementation is active").
   */
  note: string | null;
  /** What the plugin implements, stated by the plugin itself. */
  capabilities: VatDirectoryCapabilities;
  /** Calendar coverage the directory can attest to; absent means static-only. */
  rateHistory?: { from: string; through: string };
}

export interface VatCodeDirectory {
  plugin: VatDirectoryPluginInfo;
  codes: VatCodeDescription[];
}
