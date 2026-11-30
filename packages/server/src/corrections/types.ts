import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { euVatFactsSchema, type EuVatFacts } from '../plugins/eu-vat';
import type { ServicePlaceRule } from '../plugins/country-plugin.interface';
import {
  grossMinorSchema,
  isoDateSchema,
  vatMinorSchema,
} from '../common/draft-edit';

/**
 * The financial facts a correction may replace. This interface is the internal
 * shape the expenses/sales services consume; the REQUEST boundary is the
 * strict Zod contract below, which is what decides whether a correction is
 * accepted at all.
 */
export interface FinancialPatch {
  gross_amount?: number;
  vat_amount?: number;
  category?: string;
  service_place_rule?: ServicePlaceRule;
  place_of_supply_country?: string | null;
  eu_vat_facts?: EuVatFacts | null;
}

/**
 * The correction kinds the API supports.
 *
 * `cosmetic` is deliberately absent. Replacing a customer-facing PDF is a
 * presentation revision (see `sales-invoices/sales-invoice-presentation.service`)
 * with its own operation, history and idempotency; it never belongs in the
 * financial correction path, where its old placeholder returned success while
 * doing nothing.
 */
export type CorrectionType = 'financial' | 'credit_note' | 'reversal';

export type CorrectionKind = 'supersession' | 'reversal';

export const SERVICE_PLACE_RULES = [
  'general',
  'immovable_property',
  'passenger_transport',
  'cultural_artistic_sporting_admission',
  'restaurant_catering',
  'short_term_hire_of_means_of_transport',
  'electronically_supplied_to_consumer',
  'other_special',
] as const;

const correctionReasonSchema = z
  .string()
  .trim()
  .min(1, 'a correction needs a non-empty reason')
  .max(500);

const countryCodeSchema = z
  .string()
  .regex(/^[A-Z]{2}$/, 'must be a 2-letter uppercase country code');

/**
 * Expense corrections may restate purchase-side VAT facts. The object is
 * CLOSED: a key outside this shape is refused by Zod, never stripped.
 */
export const expenseFinancialPatchSchema = z
  .strictObject({
    gross_amount: grossMinorSchema.optional(),
    vat_amount: vatMinorSchema.optional(),
    category: z.string().trim().min(1).optional(),
    service_place_rule: z.enum(SERVICE_PLACE_RULES).optional(),
    place_of_supply_country: countryCodeSchema.nullable().optional(),
    eu_vat_facts: euVatFactsSchema.nullable().optional(),
  })
  .refine((patch) => Object.keys(patch).length > 0, {
    message: 'a financial correction needs at least one financial field',
  });

/**
 * A sale has no purchase-side VAT facts: its treatment is derived from the
 * customer, supply type and place-of-supply rule. `category` is not editable
 * either — an invoice always posts to revenue. A payload that mentions them is
 * a wrong endpoint, and is refused rather than silently ignored.
 */
export const salesFinancialPatchSchema = z
  .strictObject({
    gross_amount: grossMinorSchema.optional(),
    vat_amount: vatMinorSchema.optional(),
  })
  .refine((patch) => Object.keys(patch).length > 0, {
    message: 'a financial correction needs gross_amount and/or vat_amount',
  });

export const creditNotePayloadSchema = z.strictObject({
  credit_note_number: z.string().trim().min(1),
  gross_amount: z.number().int().positive(),
  vat_amount: z.number().int().nonnegative(),
  tax_point_date: isoDateSchema,
});

function enforceCorrectionShape(
  value: {
    kind: 'financial' | 'credit_note' | 'reversal';
    patch?: unknown;
    creditNote?: unknown;
  },
  ctx: z.RefinementCtx,
): void {
  if (value.kind === 'financial') {
    // A patch is OPTIONAL: a posted expense can legitimately need a fresh
    // financial/VAT re-projection (legacy acquisition origin, changed input-VAT
    // entitlement) with no object field edited. The service permits that only
    // when the freshly generated projection actually differs from the original;
    // an identical no-patch projection is a 400.
    if (value.creditNote !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['creditNote'],
        message: 'creditNote is only valid with kind=credit_note',
      });
    }
  } else if (value.kind === 'credit_note') {
    if (value.creditNote === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['creditNote'],
        message: 'a credit_note correction requires a creditNote payload',
      });
    }
    if (value.patch !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['patch'],
        message: 'patch is not valid with kind=credit_note',
      });
    }
  } else {
    if (value.patch !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['patch'],
        message: 'patch is not valid with kind=reversal',
      });
    }
    if (value.creditNote !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['creditNote'],
        message: 'creditNote is not valid with kind=reversal',
      });
    }
  }
}

/**
 * The strict request contract for correcting an expense. A top-level STRICT
 * object (not a discriminated union) so `createZodDto` emits a real OpenAPI
 * schema; the superRefine enforces the kind/patch/creditNote combination. Any
 * unsupported kind, unknown field, empty patch or wrong combination is a 400
 * BEFORE the service touches the ledger.
 */
export const expenseCorrectionRequestSchema = z
  .strictObject({
    kind: z.enum(['financial', 'credit_note', 'reversal']),
    reason: correctionReasonSchema,
    patch: expenseFinancialPatchSchema.optional(),
    creditNote: creditNotePayloadSchema.optional(),
  })
  .superRefine(enforceCorrectionShape);

/** The sales-invoice counterpart; only gross/VAT are financial fields here. */
export const salesInvoiceCorrectionRequestSchema = z
  .strictObject({
    kind: z.enum(['financial', 'credit_note', 'reversal']),
    reason: correctionReasonSchema,
    patch: salesFinancialPatchSchema.optional(),
    creditNote: creditNotePayloadSchema.optional(),
  })
  .superRefine(enforceCorrectionShape);

export class CorrectExpenseDto extends createZodDto(
  expenseCorrectionRequestSchema,
) {}

export class CorrectSalesInvoiceDto extends createZodDto(
  salesInvoiceCorrectionRequestSchema,
) {}

/** Accepted request (Zod input) as the public service type. */
export type CorrectionRequest =
  | z.input<typeof expenseCorrectionRequestSchema>
  | z.input<typeof salesInvoiceCorrectionRequestSchema>;

/** Validated request produced by the service's fail-closed parse. */
export type ValidatedCorrectionRequest =
  | z.output<typeof expenseCorrectionRequestSchema>
  | z.output<typeof salesInvoiceCorrectionRequestSchema>;

export type ExpenseFinancialPatch = z.output<
  typeof expenseFinancialPatchSchema
>;
export type SalesFinancialPatch = z.output<typeof salesFinancialPatchSchema>;

export interface CorrectionResult {
  outcome: string;
  reversalVoucherId?: number;
  correctedVoucherId?: number;
  draftVoucher?: unknown;
  /**
   * True when the original voucher's period was locked and the reversal +
   * correction were re-dated into the current open period (ADR-0009).
   */
  redirected?: boolean;
  /** The open period the correction was redirected into (when `redirected`). */
  redirectedToPeriodId?: number;
  /** Present when `outcome === 'credit_note_created'`. */
  creditNoteId?: number;
}
