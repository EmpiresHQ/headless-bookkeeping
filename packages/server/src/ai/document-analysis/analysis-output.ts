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
 *   user    step 3 — classification  → classification-assembly.ts
 *
 * They are written for grammar-constrained decoding (llama.cpp
 * `response_format: json_schema`):
 *
 * - the extraction is sent as a WIRE schema whose optional fields are left
 *   out when the document does not print them: a key the grammar forces is a
 *   key the model must spend tokens on, and a 10-field line or an 8-field
 *   party of nulls costs a CPU model seconds each. normalizeExtraction() then
 *   fills every absent field with null, so the application reads the full
 *   shape (documentExtractionOutputSchema);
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
    kind: z.enum(['contradictory', 'unreadable', 'ambiguous']),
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

// ── Step 2 on the wire: only what the document prints ──────────────────────

const wText = z.string().optional();
const wAmount = z.number().int().optional();
/**
 * Always written, null when not printed. Left optional, the model also left
 * out a printed date and number (it read "leave out" as license to skip the
 * header), so the few facts every booking needs stay required keys.
 */
const always = z.string().nullable();
const alwaysAmount = z.number().int().nullable();
const wPage = z.number().int().min(1).optional();

const partyWireSchema = z
  .object({
    name: wText,
    registration_number: wText,
    vat_number: wText,
    country: z.enum(COUNTRY_CODES).optional(),
    address: wText,
    iban: wText,
    email: wText,
    phone: wText,
  })
  .strict();

/**
 * What the model sends in step 2. The header facts every booking needs are
 * always written (null when not printed); any other field the document does
 * not print is left out, and the grammar offers no null for it.
 */
export const documentExtractionWireSchema = z
  .object({
    document_type: documentExtractionOutputSchema.shape.document_type,
    document_number: always,
    issue_date: always,
    tax_point_date: always,
    due_date: wText,
    currency: always,
    order_reference: wText,
    original_invoice_number: wText,
    vat_marking: always,
    seller: partyWireSchema,
    buyer: partyWireSchema,
    lines: z
      .array(
        z
          .object({
            description: z.string(),
            quantity: z.number().optional(),
            unit: wText,
            unit_price: wAmount,
            discount: wAmount,
            vat_rate_percent: z.number().optional(),
            vat: wAmount,
            // Left optional, the model dropped printed line amounts too.
            net: alwaysAmount,
            gross: alwaysAmount,
            page: wPage,
          })
          .strict(),
      )
      .max(MAX_LINES),
    totals: z
      .object({
        net: wAmount,
        vat: alwaysAmount,
        gross: alwaysAmount,
        prepaid: wAmount,
        amount_due: wAmount,
        vat_breakdown: z
          .array(
            z
              .object({ rate_percent: z.number(), net: wAmount, vat: wAmount })
              .strict(),
          )
          .max(10)
          .optional(),
      })
      .strict(),
    payment: z
      .object({
        iban: wText,
        reference: wText,
        status: z.enum(['paid', 'unpaid', 'unknown']),
      })
      .strict(),
    issues: z
      .array(
        z
          .object({
            kind: issueSchema.shape.kind,
            field: z.string(),
            message: z.string().max(300),
            page: wPage,
          })
          .strict(),
      )
      .max(MAX_ISSUES)
      .optional(),
  })
  .strict();
export type DocumentExtractionWire = z.infer<
  typeof documentExtractionWireSchema
>;

const orNull = <T>(value: T | undefined): T | null => value ?? null;

function normalizeParty(p: DocumentExtractionWire['seller']): Party {
  return {
    name: orNull(p.name),
    registration_number: orNull(p.registration_number),
    vat_number: orNull(p.vat_number),
    country: orNull(p.country),
    address: orNull(p.address),
    iban: orNull(p.iban),
    email: orNull(p.email),
    phone: orNull(p.phone),
  };
}

/** The wire answer in the application's full shape: absent → null. */
export function normalizeExtraction(
  w: DocumentExtractionWire,
): DocumentExtractionOutput {
  return {
    document_type: w.document_type,
    document_number: orNull(w.document_number),
    issue_date: orNull(w.issue_date),
    tax_point_date: orNull(w.tax_point_date),
    due_date: orNull(w.due_date),
    currency: orNull(w.currency),
    order_reference: orNull(w.order_reference),
    original_invoice_number: orNull(w.original_invoice_number),
    vat_marking: orNull(w.vat_marking),
    seller: normalizeParty(w.seller),
    buyer: normalizeParty(w.buyer),
    lines: w.lines.map((l) => ({
      description: l.description,
      quantity: orNull(l.quantity),
      unit: orNull(l.unit),
      unit_price: orNull(l.unit_price),
      discount: orNull(l.discount),
      net: orNull(l.net),
      vat_rate_percent: orNull(l.vat_rate_percent),
      vat: orNull(l.vat),
      gross: orNull(l.gross),
      page: orNull(l.page),
    })),
    totals: {
      net: orNull(w.totals.net),
      vat: orNull(w.totals.vat),
      gross: orNull(w.totals.gross),
      prepaid: orNull(w.totals.prepaid),
      amount_due: orNull(w.totals.amount_due),
      vat_breakdown: (w.totals.vat_breakdown ?? []).map((b) => ({
        rate_percent: b.rate_percent,
        net: orNull(b.net),
        vat: orNull(b.vat),
      })),
    },
    payment: {
      iban: orNull(w.payment.iban),
      reference: orNull(w.payment.reference),
      status: w.payment.status,
    },
    issues: (w.issues ?? []).map((i) => ({ ...i, page: orNull(i.page) })),
  };
}
