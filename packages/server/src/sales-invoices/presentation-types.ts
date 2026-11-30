import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

export type PresentationRevisionSource = 'original' | 'selected' | 'uploaded';

export interface PresentationRevisionView {
  revision_id: number;
  revision_number: number;
  document_id: number;
  document_hash: string;
  previous_revision_id: number | null;
  source: PresentationRevisionSource;
  actor: string;
  reason: string;
  created_at: number;
}

export interface PresentationSendEventView {
  id: number;
  sent_at: number;
  presentation_revision_id: number | null;
  /** Present only when the sent version is known. */
  revision_number: number | null;
  document_id: number | null;
  document_hash: string | null;
  /** False for a historical send whose rendition was never recorded. */
  version_known: boolean;
}

export interface SalesInvoicePresentation {
  invoice_id: number;
  /** The immutable `sales_invoice.document_id` (provenance), if any. */
  original_document_id: number | null;
  current_revision_id: number | null;
  current_document_id: number | null;
  current_document_hash: string | null;
  current: PresentationRevisionView | null;
  /** Oldest first; includes the original rendition when known. */
  history: PresentationRevisionView[];
  /** Oldest first. Historical unknown-version sends appear with a NULL revision. */
  sends: PresentationSendEventView[];
}

export interface SelectPresentationRevisionInput {
  document_id: number;
  expected_revision_id: number | null;
  expected_document_id: number | null;
  idempotency_key: string;
  reason: string;
}

export interface UploadPresentationRevisionInput {
  buffer: Buffer;
  filename: string;
  mimeType: string;
  expected_revision_id: number | null;
  expected_document_id: number | null;
  idempotency_key: string;
  reason: string;
}

export interface CurrentRendition {
  revision_id: number | null;
  document_id: number | null;
  document_hash: string | null;
}

export interface PresentationRevisionResult {
  outcome: 'revised' | 'unchanged' | 'replayed';
  /** The revision this request produced / replayed, when one exists. */
  revision: PresentationRevisionView | null;
  presentation: SalesInvoicePresentation;
}

const expectedRevisionIdSchema = z.number().int().positive().nullable();
const expectedDocumentIdSchema = z.number().int().positive().nullable();

/**
 * JSON body selecting an already-stored PDF as the invoice's current rendition.
 * Both expected fields are REQUIRED (null encodes "no current rendition"), so a
 * caller cannot omit the compare-and-swap precondition by accident.
 */
export const selectPresentationRevisionSchema = z.strictObject({
  document_id: z.number().int().positive(),
  expected_revision_id: expectedRevisionIdSchema,
  expected_document_id: expectedDocumentIdSchema,
  idempotency_key: z.string().trim().min(1).max(128),
  reason: z.string().trim().min(1).max(500),
});

export class SelectPresentationRevisionDto extends createZodDto(
  selectPresentationRevisionSchema,
) {}

export const presentationRevisionFieldsSchema = z.strictObject({
  expected_revision_id: expectedRevisionIdSchema,
  expected_document_id: expectedDocumentIdSchema,
  idempotency_key: z.string().trim().min(1).max(128),
  reason: z.string().trim().min(1).max(500),
});

// ── Response contracts (emitted into OpenAPI/CLI) ──────────────────────────
// These are runtime Zod schemas, not erased TypeScript interfaces: the live
// document and the generated CLI types expose the actual history/current/sends
// shape instead of `unknown`/an empty object.

const nullableId = z.number().int().nullable();

export const presentationRevisionViewSchema = z.object({
  revision_id: z.number().int(),
  revision_number: z.number().int(),
  document_id: z.number().int(),
  document_hash: z.string(),
  previous_revision_id: nullableId,
  source: z.enum(['original', 'selected', 'uploaded']),
  actor: z.string(),
  reason: z.string(),
  created_at: z.number().int(),
});

export const presentationSendEventViewSchema = z.object({
  id: z.number().int(),
  sent_at: z.number().int(),
  presentation_revision_id: nullableId,
  revision_number: nullableId,
  document_id: nullableId,
  document_hash: z.string().nullable(),
  version_known: z.boolean(),
});

export const salesInvoicePresentationSchema = z.object({
  invoice_id: z.number().int(),
  original_document_id: nullableId,
  current_revision_id: nullableId,
  current_document_id: nullableId,
  current_document_hash: z.string().nullable(),
  current: presentationRevisionViewSchema.nullable(),
  history: z.array(presentationRevisionViewSchema),
  sends: z.array(presentationSendEventViewSchema),
});

export const presentationRevisionResultSchema = z.object({
  outcome: z.enum(['revised', 'unchanged', 'replayed']),
  revision: presentationRevisionViewSchema.nullable(),
  presentation: salesInvoicePresentationSchema,
});

export class SalesInvoicePresentationDto extends createZodDto(
  salesInvoicePresentationSchema,
) {}

export class PresentationRevisionResultDto extends createZodDto(
  presentationRevisionResultSchema,
) {}
