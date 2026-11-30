import { Kysely } from 'kysely';
import { Database } from '../database/types';
import type { CurrentRendition } from './presentation-types';

/**
 * Read/initial-write seam for sales-invoice presentation metadata (issue #429).
 *
 * Kept free of DocumentsService/storage so the invoice service can depend on it
 * without pulling the document subsystem into every DI test harness. It owns
 * only the two facts the invoice object needs — the original revision row and
 * the current rendition — never vouchers or business-object state.
 */
export class SalesInvoicePresentationRevisionRepository {
  constructor(private readonly db: Kysely<Database>) {}

  /**
   * Persist revision 1 (the ORIGINAL source) inside the invoice-create
   * transaction. A missing document row is tolerated; the invoice keeps the id
   * as provenance and no hash is invented.
   */
  async recordOriginalRevisionTx(
    trx: Kysely<Database>,
    invoiceId: number,
    documentId: number | null,
    createdAt: number,
  ): Promise<number | null> {
    if (documentId === null) return null;
    const doc = await trx
      .selectFrom('document')
      .select(['id', 'hash'])
      .where('id', '=', documentId)
      .executeTakeFirst();
    if (!doc) return null;
    const row = await trx
      .insertInto('sales_invoice_presentation_revision')
      .values({
        sales_invoice_id: invoiceId,
        revision_number: 1,
        document_id: documentId,
        document_hash: doc.hash,
        previous_revision_id: null,
        source: 'original',
        actor: 'system',
        reason: 'Original source document',
        idempotency_key: null,
        request_fingerprint: null,
        created_at: createdAt,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return row.id;
  }

  /** The current rendition for one invoice, with the original as fallback. */
  async currentRendition(invoiceId: number): Promise<CurrentRendition> {
    const rows = await this.currentRenditions([invoiceId]);
    return (
      rows.get(invoiceId) ?? {
        revision_id: null,
        document_id: null,
        document_hash: null,
      }
    );
  }

  /**
   * Batch read for list surfaces. The current revision is preferred; if none
   * exists, `sales_invoice.document_id` is the original rendition and the
   * document row supplies its hash.
   */
  async currentRenditions(
    invoiceIds: number[],
  ): Promise<Map<number, CurrentRendition>> {
    const out = new Map<number, CurrentRendition>();
    if (invoiceIds.length === 0) return out;
    const rows = await this.db
      .selectFrom('sales_invoice as si')
      .leftJoin(
        'sales_invoice_presentation_revision as r',
        'r.id',
        'si.current_presentation_revision_id',
      )
      .leftJoin('document as original', 'original.id', 'si.document_id')
      .select([
        'si.id as invoice_id',
        'si.document_id as original_document_id',
        'r.id as revision_id',
        'r.document_id as revision_document_id',
        'r.document_hash as revision_document_hash',
        'original.hash as original_document_hash',
      ])
      .where('si.id', 'in', invoiceIds)
      .execute();
    for (const row of rows) {
      out.set(row.invoice_id, {
        revision_id: row.revision_id ?? null,
        document_id:
          row.revision_document_id ?? row.original_document_id ?? null,
        document_hash:
          row.revision_document_hash ?? row.original_document_hash ?? null,
      });
    }
    return out;
  }
}
