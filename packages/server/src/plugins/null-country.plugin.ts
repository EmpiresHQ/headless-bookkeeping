import type {
  AdvanceTaxPointContext,
  AdvanceTaxPointDecision,
} from './advance-tax-point.types';
import {
  FxRateUnavailableError,
  IDENTITY_RATE_SOURCE,
  ResolvedFxRate,
} from '../fx/fx-rate.types';
import { Injectable, Logger } from '@nestjs/common';
import {
  CategoryDef,
  CategoryMappingResult,
  CountryPlugin,
  CrossBorderResolution,
  ServicePlaceRule,
  OrgContext,
  SupplierFacts,
  VATCode,
} from './country-plugin.interface';
import type {
  InputVatEntitlement,
  InputVatEntitlementContext,
} from './input-vat-entitlement.types';
import { entitlementFromOrgContext } from './input-vat-entitlement';
import {
  AssetClass,
  DepreciationMethod,
  FixedAssetDefaults,
} from './fixed-asset.types';
import {
  StatutoryFormat,
  StatutoryReportInput,
  StatutoryReportResult,
} from './statutory-report.types';
import {
  AnnualAccountsInput,
  AnnualAccountsOpts,
  AnnualAccountsResult,
} from './annual-accounts.types';
import {
  ExpenseTreatmentPreview,
  KmdBaseClassification,
  VatComputation,
} from './country-plugin-retrieval.interface';
import {
  NULL_STANDARD_VAT_DESCRIPTION,
  NULL_VAT_CODE,
} from '../ledger/posting/vat-constants';
import { AllowanceRates, AllowanceType } from './allowance-rates.types';
import type {
  FringeBenefitTax,
  HealthAllowanceRules,
} from './health-allowance.types';
import type {
  VatCodeDirectory,
  VatCodeDirection,
  VatCodeLifecycle,
  VatCodeOwner,
  VatRateBasis,
} from './vat-directory.types';

/**
 * Re-exported for backward compatibility with existing importers. The SOURCE
 * OF TRUTH is now the kernel (`src/ledger/posting/vat-constants.ts`):
 * `NULL_VAT_CODE` is a kernel POSTING convention (a line not subject to VAT
 * reporting), NOT a jurisdiction VAT code this plugin owns. The plugin merely
 * REFERENCES it as one of the codes it recognizes.
 */
export { NULL_VAT_CODE } from '../ledger/posting/vat-constants';

/**
 * The single source of the Null plugin's category → account binding. Both
 * resolveCategoryMapping() and getCategories() read from this map, so the two
 * cannot diverge.
 */
const CATEGORY_ACCOUNTS: Readonly<Record<string, string>> = {
  software: 'EXPENSE_SOFTWARE',
  transport: 'EXPENSE_TRANSPORT',
  travel: 'EXPENSE_TRAVEL',
  marketing: 'EXPENSE_MARKETING',
  salary: 'EXPENSE_SALARY',
  contractor: 'EXPENSE_CONTRACTOR',
  rent: 'EXPENSE_RENT',
  tax: 'EXPENSE_TAX',
  'bank fee': 'EXPENSE_BANK_FEE',
  meals: 'EXPENSE_MEALS',
  insurance: 'EXPENSE_INSURANCE',
  education: 'EXPENSE_EDUCATION',
  office_supplies: 'EXPENSE_OFFICE_SUPPLIES',
  vehicle: 'FIXED_ASSETS_VEHICLES',
  it_equipment: 'FIXED_ASSETS_IT',
  machinery: 'FIXED_ASSETS_EQUIPMENT',
  furniture: 'FIXED_ASSETS_FURNITURE',
};

/**
 * THE Null plugin's VAT codes, with the description that makes each one
 * honest (ADR-0044). Co-located with the set so `getVATCodes()` cannot grow a
 * code without a description.
 *
 * This plugin is a NEUTRAL FALLBACK for real deployments with no
 * country-specific plugin configured — not a statutory implementation. The
 * `IE_`-prefixed codes are neutral placeholders that make no claim about any
 * country's VAT law, and NULL_STANDARD is the kernel's non-reportable
 * sentinel (described once by the kernel itself). `statutory: false` and a
 * null jurisdiction are how the directory states that honestly.
 */
const NULL_VAT_CODES: Readonly<
  Record<
    string,
    {
      label: string;
      direction: VatCodeDirection;
      purpose: string;
      lifecycle: VatCodeLifecycle;
      rateBasis: VatRateBasis;
      owner: VatCodeOwner;
    }
  >
> = {
  // Kernel-owned sentinel: its description is the kernel's single source.
  [NULL_VAT_CODE]: { ...NULL_STANDARD_VAT_DESCRIPTION },
  IE_INPUT_23: {
    label: 'Neutral fallback purchase code',
    direction: 'input',
    purpose:
      'A neutral placeholder used for a purchase while no country-specific plugin is active. It is not a statutory VAT treatment and makes no jurisdiction claim.',
    lifecycle: 'current',
    rateBasis: 'static',
    owner: 'plugin',
  },
  IE_OUTPUT_23: {
    label: 'Neutral fallback sale code',
    direction: 'output',
    purpose:
      'A neutral placeholder used for a sale while no country-specific plugin is active. It is not a statutory VAT treatment and makes no jurisdiction claim.',
    lifecycle: 'current',
    rateBasis: 'static',
    owner: 'plugin',
  },
};

/** Title-cases a category key into a display label ("bank fee" → "Bank Fee"). */
function labelFor(key: string): string {
  return key.replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * NullCountryPlugin - A stub implementation of CountryPlugin that returns safe defaults.
 *
 * Used as a fallback when no country-specific plugin is available or configured.
 * Provides minimal but valid responses for all interface methods.
 *
 * Per ADR-0002: Country specifics live in plugins; the kernel stays thin.
 * This null plugin ensures the kernel can function even without a real country plugin loaded.
 *
 * Default deployment is Ireland → EUR (ADR-0004), so IE VAT codes are used.
 */
@Injectable()
export class NullCountryPlugin implements CountryPlugin {
  private readonly logger = new Logger(NullCountryPlugin.name);

  getName(): string {
    return 'null';
  }

  getVATCodes(): VATCode[] {
    return Object.keys(NULL_VAT_CODES);
  }

  /**
   * The neutral plugin's directory (ADR-0044): readable codes with an explicit
   * "not statutory" identity. `jurisdiction: null` and `statutory: false` mean
   * no country claim — the IE-prefixed codes are a scaffold, not Irish tax law.
   */
  getVatCodeDirectory(): VatCodeDirectory {
    return {
      plugin: {
        id: this.getName(),
        jurisdiction: null,
        statutory: false,
        note: 'Neutral fallback — no country-specific VAT plugin is active; these codes are not a statutory VAT implementation and make no jurisdiction claim.',
        capabilities: {
          oss: false,
          limitations: [
            'Neutral fallback: no country-specific VAT rules, return classification or OSS treatment are implemented.',
          ],
        },
      },
      codes: Object.entries(NULL_VAT_CODES).map(([code, meta]) => ({
        code,
        label: meta.label,
        direction: meta.direction,
        purpose: meta.purpose,
        lifecycle: meta.lifecycle,
        rateBasis: meta.rateBasis,
        owner: meta.owner,
      })),
    };
  }

  resolveCategoryMapping(
    category: string,
    _supplierFacts: SupplierFacts,
    _orgContext: OrgContext,
  ): CategoryMappingResult {
    if (category === 'revenue') {
      return { accountCode: 'REVENUE', vatCode: 'IE_OUTPUT_23' };
    }
    const accountCode = CATEGORY_ACCOUNTS[category] ?? 'EXPENSE_OTHER';
    return { accountCode, vatCode: 'IE_INPUT_23' };
  }

  getCategories(): CategoryDef[] {
    return Object.entries(CATEGORY_ACCOUNTS).map(([key, accountCode]) => ({
      key,
      label: key === 'office_supplies' ? 'Office Supplies' : labelFor(key),
      accountCode,
    }));
  }

  getDocumentClassificationHints(): string {
    return (
      'DOCUMENT-TYPE GUIDANCE:\n' +
      '- An "order confirmation", "order", "sales order", "purchase order", ' +
      'or "order receipt" — even if it shows a total or is marked paid — is ' +
      'NOT a tax invoice. Set document_type="order_confirmation".\n' +
      '- A "pro forma invoice" / "proforma" / "quote" / "quotation" / ' +
      '"estimate" is NOT a real invoice. Set document_type="proforma".\n' +
      '- A "delivery note" / "packing slip" with no payable amount is not an ' +
      'accounting document. Set kind="not_a_document".\n' +
      '- A real invoice states "Invoice", carries an invoice number, a due ' +
      'date, and an explicit VAT breakdown. Set document_type="invoice".\n' +
      'When an order confirmation and a separate invoice describe the same ' +
      'purchase, ONLY the invoice is the postable primary document.'
    );
  }

  private static readonly FIXED_ASSET_DEFAULTS: Record<
    AssetClass,
    FixedAssetDefaults
  > = {
    vehicle: { defaultUsefulLifeYears: 5, defaultResidualMinor: 0 },
    it_equipment: { defaultUsefulLifeYears: 3, defaultResidualMinor: 0 },
    machinery: { defaultUsefulLifeYears: 5, defaultResidualMinor: 0 },
    furniture: { defaultUsefulLifeYears: 7, defaultResidualMinor: 0 },
  };

  getDepreciationMethod(): DepreciationMethod {
    return 'straight_line';
  }

  getFixedAssetDefaults(assetClass: AssetClass): FixedAssetDefaults {
    return NullCountryPlugin.FIXED_ASSET_DEFAULTS[assetClass];
  }

  getPeriodFrequencyOptions(): string[] {
    return ['yearly'];
  }

  getDefaultPeriodFrequency(): string {
    return 'yearly';
  }

  getDefaultBaseCurrency(): string {
    // Neutral default for an unknown country. A real country plugin
    // (e.g. a Danish plugin) overrides this with its national currency.
    return 'EUR';
  }

  /**
   * The neutral plugin names no rate authority, so it can answer only the
   * identity. A cross-currency pair is REFUSED, not guessed: which authority
   * governs a conversion is a jurisdiction rule (ADR-0002/ADR-0004), and a
   * deployment running on the neutral fallback has not declared one.
   */
  getReferenceRate(
    fromCurrency: string,
    toCurrency: string,
    date: string,
  ): Promise<ResolvedFxRate> {
    if (fromCurrency === toCurrency) {
      return Promise.resolve({
        rate: 1.0,
        rateDate: date,
        source: IDENTITY_RATE_SOURCE,
      });
    }
    return Promise.reject(
      new FxRateUnavailableError(
        fromCurrency,
        toCurrency,
        date,
        'the neutral country plugin declares no rate authority; register a ' +
          'country plugin for this deployment',
        'unsupported_pair',
      ),
    );
  }

  roundToBaseMinorUnits(amount: number): number {
    // Neutral default: round-half-away-from-zero. Behavior-preserving for the
    // IE/EUR deployment (matches the kernel's former hardcoded Math.round).
    // A real country plugin overrides this with its jurisdiction's rule.
    return Math.round(amount);
  }

  validateVATCode(
    vatCode: string,
    _context: { supplier: SupplierFacts; org: OrgContext },
  ): boolean {
    return [NULL_VAT_CODE, 'IE_INPUT_23', 'IE_OUTPUT_23'].includes(vatCode);
  }

  /**
   * The neutral jurisdiction's entitlement rule (issue #211): exactly the
   * organisation's own recorded VAT facts, with nothing added. There is no
   * "limited registration" concept here, so registration kind does not enter.
   */
  resolveInputVatEntitlement(
    orgContext: OrgContext,
    _context: InputVatEntitlementContext,
  ): InputVatEntitlement {
    return entitlementFromOrgContext(orgContext);
  }

  resolvePersonalDispositionAccount(orgType: string): string {
    if (orgType === 'sole_proprietor') {
      return 'OWNERS_DRAWINGS';
    }
    // Default to 'company' → SHAREHOLDER_LOAN (ADR-0017/ADR-0023).
    return 'SHAREHOLDER_LOAN';
  }

  resolveCrossBorderTreatment(
    supplierFacts: SupplierFacts,
    orgContext: OrgContext,
    _context: {
      vatCharged: boolean;
      supplyType?: 'goods' | 'services';
      servicePlaceRule?: ServicePlaceRule;
      placeOfSupplyCountry?: string;
    },
  ): CrossBorderResolution {
    // Same country → domestic with default VAT code.
    if (supplierFacts.country === orgContext.country) {
      return { treatment: 'domestic', vatCode: NULL_VAT_CODE };
    }
    // Different country → unresolvable (hold for Approval).
    return { treatment: 'unresolvable', vatCode: null };
  }

  dividendWithholdingRate(_orgContext: OrgContext): number {
    // Null plugin: no withholding tax (0%).
    return 0.0;
  }

  assertDistributable(
    grossAmount: number,
    retainedEarnings: number,
    _orgContext: OrgContext,
  ): boolean {
    // Soft check: warn but don't block.
    // Real country plugins may hard-block (throw) when dividends exceed
    // retained earnings (a legal cap in most jurisdictions).
    if (grossAmount > retainedEarnings) {
      this.logger.warn(
        `Dividend of ${grossAmount} cents exceeds retained earnings of ${retainedEarnings} cents — soft warning, not blocked`,
      );
    }
    // Always return true — soft check only.
    return true;
  }

  getVatRate(vatCode: string): number {
    const rates: Record<string, number> = {
      IE_INPUT_23: 0.23,
      IE_OUTPUT_23: 0.23,
    };
    return rates[vatCode] ?? 0;
  }

  computeVat(netMinorUnits: number, vatCode: string): VatComputation {
    const rate = this.getVatRate(vatCode);
    const vatMinorUnits = Math.round(netMinorUnits * rate);
    return {
      netMinorUnits,
      vatMinorUnits,
      grossMinorUnits: netMinorUnits + vatMinorUnits,
      rate,
    };
  }

  previewExpenseTreatment(
    category: string,
    supplierFacts: SupplierFacts,
    orgContext: OrgContext,
  ): ExpenseTreatmentPreview {
    const mapping = this.resolveCategoryMapping(
      category,
      supplierFacts,
      orgContext,
    );
    const cross = this.resolveCrossBorderTreatment(supplierFacts, orgContext, {
      vatCharged: true,
    });
    return {
      accountCode: mapping.accountCode,
      vatCode: mapping.vatCode,
      rate: this.getVatRate(mapping.vatCode),
      treatment: cross.treatment,
    };
  }

  getVatRegistrationThreshold(_orgContext: OrgContext): number | null {
    return null;
  }

  /**
   * The neutral default has no formal VAT return, so a base line maps to no
   * declaration row. (A real jurisdiction — see EstoniaCountryPlugin — overrides
   * this with its KMD row mapping.)
   */
  classifyKmd(_vatCode: VATCode): KmdBaseClassification {
    return {
      outputBaseRow: null,
      outputSubRow: null,
      acquisitionRow: null,
      vdCode: null,
      review: null,
    };
  }

  resolveDistributionTax(
    _netToOwner: number,
    _orgContext: OrgContext,
  ): { accountCode: string; amount: number } | null {
    return null;
  }

  generateStatutoryReports(
    _input: StatutoryReportInput,
    _opts: { formats: StatutoryFormat[] },
  ): StatutoryReportResult {
    return { artifacts: [], warnings: [] };
  }

  generateAnnualAccounts(
    _input: AnnualAccountsInput,
    _opts: AnnualAccountsOpts,
  ): AnnualAccountsResult {
    return { artifacts: [], warnings: [] };
  }

  getAllowanceRates(
    type: AllowanceType,
    _year: number,
    opts: { domestic: boolean },
  ): AllowanceRates {
    // Rates are uniform across years until a future TuMS amendment changes them.
    if (type === 'daily_allowance') {
      if (opts.domestic) {
        // TODO: verify Estonian domestic päevaraha rates against TuMS § 22
        // Placeholder: treat as 40 €/day fully taxable (conservative until confirmed)
        // monthlyTaxFreeCeiling: 0 means fully taxable (zero tax-free cents), not employer-defined (null).
        // Conservative placeholder until TuMS § 22 domestic rates are verified.
        return { ratePerUnit: 0, monthlyTaxFreeCeiling: 0 };
      }
      // Estonian foreign päevaraha — TuMS § 21(3), effective 2025-07-05
      return {
        ratePerUnit: 7500, // 75 €/day
        highRateDaysPerMonth: 15,
        fallbackRatePerUnit: 4000, // 40 €/day
        monthlyTaxFreeCeiling: null,
      };
    }
    if (type === 'mileage') {
      // TuMS § 13, effective 2025
      return { ratePerUnit: 50, monthlyTaxFreeCeiling: 55000 };
    }
    // phone, internet, health — employer-defined, no statutory ceiling
    return { ratePerUnit: 0, monthlyTaxFreeCeiling: null };
  }

  getAllowanceAccount(type: AllowanceType): string {
    if (type === 'daily_allowance' || type === 'mileage') {
      return 'EXPENSE_TRAVEL';
    }
    return 'EXPENSE_OTHER';
  }

  /**
   * The neutral plugin grants NO health/sports exemption (issue #212). It is a
   * stand-in for "we do not know this jurisdiction's rules", and the honest
   * consequence of not knowing them is that nothing can be declared exempt —
   * not that everything can. A deployment whose country DOES grant one gets it
   * from that country's plugin.
   */
  getHealthAllowanceRules(_date: string): HealthAllowanceRules | null {
    void _date;
    return null;
  }

  /**
   * The neutral plugin knows no time-of-supply rule, so it cannot say that a
   * payment received in advance creates a tax point. It HOLDS every case
   * rather than declaring turnover on a rule it does not have (issue #213).
   */
  resolveAdvanceTaxPoint(
    context: AdvanceTaxPointContext,
  ): AdvanceTaxPointDecision {
    return {
      supported: false,
      code: 'no_jurisdiction_rule',
      message:
        `This deployment has no country plugin that defines when a payment received in ` +
        `advance creates a tax point, so '${context.vatCode}' cannot be declared at the ` +
        `receipt.`,
      howToResolve:
        'Leave the receipt unclassified for accounting review — payment for a supply is not ' +
        'a security deposit, and labelling it as one would hide it from the filing checks. ' +
        'Configure the organisation with a country whose plugin implements advance taxation ' +
        'to declare it.',
    };
  }

  /**
   * The neutral plugin knows no employer-level fringe-benefit tax, so a taxable
   * benefit is an ordinary employment cost here and carries no tax lines of its
   * own. Returning zero-rate taxes instead would assert a rate this plugin has
   * no basis for.
   */
  resolveFringeBenefitTax(
    _benefitValue: number,
    _date: string,
    _orgContext: OrgContext,
  ): FringeBenefitTax | null {
    void _benefitValue;
    void _date;
    void _orgContext;
    return null;
  }
}
