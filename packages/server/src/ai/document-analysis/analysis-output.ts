import { z } from 'zod';
import { COUNTRY_CODES } from '../triage-context';

/**
 * Structured outputs of the single vision-model document-analysis session
 * (ADR-0046). One conversation per document:
 *
 *   system  stable prompt
 *   user    page images (+ text layer when present)
 *   user    step 1 — triage          → DocumentTriageOutput      (early exit)
 *   user    step 2 — extraction      → DocumentExtractionOutput
 *           (read-only lookup tools)
 *   user    step 3 — classification  → LineClassificationOutput
 *
 * These are TRANSPORT schemas: what the model may emit and the SDK validates
 * before returning. They are written for grammar-constrained decoding
 * (llama.cpp `response_format: json_schema`) and strict structured output:
 *
 * - every property is required; "the document does not state it" is `null`,
 *   never a missing key or an invented value;
 * - no regex patterns or string formats — dates and currencies are plain
 *   strings here and are validated by the application afterwards; a country
 *   is an enum of ISO codes, because the supplier lookup compares codes and
 *   a free-text country ("Ireland") would never match;
 * - every array is bounded, so a looping model cannot emit lines forever.
 *
 * llama.cpp turns the schema into a grammar only; the model never reads the
 * `.describe()` texts. Each step's prompt must state what the fields mean. The
 * descriptions are kept for providers that do show the schema to the model.
 *
 * Amounts are INTEGER MINOR UNITS of the document currency (EUR 16.00 → 1600),
 * as printed, never re-derived. A credit note keeps positive amounts; its
 * nature is carried by `document_type`.
 */

// ── Shared pieces ───────────────────────────────────────────────────────────

const amount = z
  .number()
  .int()
  .nullable()
  .describe(
    'Integer minor units of the document currency; null if not printed',
  );

const text = z.string().nullable();

const page = z
  .number()
  .int()
  .min(1)
  .nullable()
  .describe('1-based page the value was read from; null if unknown');

export const MAX_LINES = 200;
export const MAX_ISSUES = 30;

// ── Step 1: triage — what is it, does it concern us (early exit) ─────────────

export const documentClassEnum = z.enum([
  'invoice',
  'receipt',
  'credit_note',
  'proforma',
  'order',
  'quote',
  'delivery_note',
  'bank_statement',
  'contract',
  'bundle',
  'not_business',
  'unreadable',
]);
export type DocumentClass = z.infer<typeof documentClassEnum>;

export const documentTriageOutputSchema = z
  .object({
    document_class: documentClassEnum.describe(
      'bundle = several independent documents in one file; not_business = no accounting content at all (marketing, policy, correspondence); unreadable = the pages cannot be read',
    ),
    concerns_us: z
      .enum(['yes', 'no', 'unclear'])
      .describe('Does our organization appear as seller or buyer?'),
    reason: z
      .string()
      .max(300)
      .describe('One sentence: what was seen that decided the class'),
  })
  .strict();
export type DocumentTriageOutput = z.infer<typeof documentTriageOutputSchema>;

/** Why the session stopped before extraction. */
export type EarlyExitReason =
  | 'not_business'
  | 'not_ours'
  | 'contract'
  | 'bundle'
  | 'bank_statement'
  | 'unreadable';

/**
 * The application's early-exit decision on a VALIDATED step-1 answer. Only an
 * explicit answer exits; doubt never becomes "junk". Preliminary documents
 * (proforma, order, quote, delivery note) are not junk: they continue and get
 * their own non-postable hold downstream (issue #406).
 *
 * `unreadable` exits to manual handling, not to the archive: the model could
 * not read the file, which says nothing about whether it is junk.
 */
export function earlyExit(
  triage: DocumentTriageOutput,
): { exit: true; reason: EarlyExitReason } | { exit: false } {
  switch (triage.document_class) {
    case 'not_business':
    case 'contract':
    case 'bundle':
    case 'bank_statement':
    case 'unreadable':
      return { exit: true, reason: triage.document_class };
  }
  if (triage.concerns_us === 'no') return { exit: true, reason: 'not_ours' };
  return { exit: false };
}

// ── Step 2: extraction — what the document states ───────────────────────────

export const partySchema = z
  .object({
    name: text,
    registration_number: text.describe('Company registry number'),
    vat_number: text,
    country: z
      .enum(COUNTRY_CODES)
      .nullable()
      .describe(
        'ISO 3166-1 alpha-2 of the party, from its address or VAT prefix; null if unknown',
      ),
    address: text,
    iban: text,
    email: text,
    phone: text,
  })
  .strict();
export type Party = z.infer<typeof partySchema>;

export const extractedLineSchema = z
  .object({
    description: z.string(),
    quantity: z.number().nullable(),
    unit: text,
    unit_price: amount,
    discount: amount,
    net: amount,
    vat_rate_percent: z.number().nullable(),
    vat: amount,
    gross: amount,
    page,
  })
  .strict();
export type ExtractedLine = z.infer<typeof extractedLineSchema>;

export const vatBreakdownSchema = z
  .object({
    rate_percent: z.number(),
    net: amount,
    vat: amount,
  })
  .strict();

export const issueSchema = z
  .object({
    kind: z.enum(['missing', 'contradictory', 'unreadable', 'ambiguous']),
    field: z
      .string()
      .describe('Dotted path of the affected field, e.g. totals.gross'),
    message: z.string().max(300),
    page,
  })
  .strict();
export type AnalysisIssue = z.infer<typeof issueSchema>;

export const documentExtractionOutputSchema = z
  .object({
    document_type: z.enum([
      'invoice',
      'receipt',
      'credit_note',
      'proforma',
      'order',
      'quote',
      'delivery_note',
      'other',
    ]),
    document_number: text,
    issue_date: text.describe('YYYY-MM-DD'),
    tax_point_date: text.describe(
      'YYYY-MM-DD; the supply date if printed separately',
    ),
    due_date: text.describe('YYYY-MM-DD'),
    currency: text.describe(
      'ISO 4217 as printed; null if the document prints none',
    ),
    order_reference: text,
    original_invoice_number: text.describe(
      'Credit notes: the invoice it corrects',
    ),
    vat_marking: text.describe(
      'A VAT note as printed, e.g. reverse charge or an exemption',
    ),
    seller: partySchema,
    buyer: partySchema,
    lines: z.array(extractedLineSchema).max(MAX_LINES),
    totals: z
      .object({
        net: amount,
        vat: amount,
        gross: amount.describe(
          'Invoiced total after discounts, BEFORE payments',
        ),
        prepaid: amount.describe('Payments or advances already applied'),
        amount_due: amount,
        vat_breakdown: z.array(vatBreakdownSchema).max(10),
      })
      .strict(),
    payment: z
      .object({
        iban: text,
        reference: text.describe('Payment reference / viitenumber'),
        status: z.enum(['paid', 'unpaid', 'unknown']),
      })
      .strict(),
    issues: z.array(issueSchema).max(MAX_ISSUES),
  })
  .strict();
export type DocumentExtractionOutput = z.infer<
  typeof documentExtractionOutputSchema
>;

// ── Step 3: classification — what the model infers, per line ───────────────

/**
 * Built per request from the active country plugin's Category keys, so the
 * grammar itself rejects an invented Category. The schema travels as
 * `response_format`, not as prompt text, so a different key list does not
 * break the cached prefix.
 */
export function buildLineClassificationOutputSchema(
  categoryKeys: readonly [string, ...string[]],
) {
  return z
    .object({
      supplier: z
        .object({
          resolution: z
            .enum(['matched', 'new', 'unknown'])
            .describe('matched only when a lookup tool returned this supplier'),
          matched_entity_id: z
            .number()
            .int()
            .positive()
            .nullable()
            .describe(
              'Copied from a lookup tool result in THIS session; never guessed',
            ),
          reason: z.string().max(300),
        })
        .strict(),
      lines: z
        .array(
          z
            .object({
              line_index: z
                .number()
                .int()
                .min(0)
                .describe('0-based index into the extracted lines'),
              category: z.enum(categoryKeys),
              confidence: z.number().min(0).max(1),
              explanation: z.string().max(300),
            })
            .strict(),
        )
        .max(MAX_LINES),
      issues: z.array(issueSchema).max(MAX_ISSUES),
    })
    .strict();
}
export type LineClassificationOutput = z.infer<
  ReturnType<typeof buildLineClassificationOutputSchema>
>;
