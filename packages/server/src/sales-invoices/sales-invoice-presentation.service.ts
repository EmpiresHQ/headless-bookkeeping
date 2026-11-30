import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { Kysely } from 'kysely';
import { basename } from 'path';
import { randomUUID } from 'crypto';
import { Database } from '../database/types';
import { DocumentStorageService } from '../documents/document-storage.service';
import {
  computeSha256,
  DocumentsService,
} from '../documents/documents.service';
import {
  CurrentRendition,
  PresentationRevisionResult,
  PresentationRevisionSource,
  PresentationRevisionView,
  PresentationSendEventView,
  SalesInvoicePresentation,
  SelectPresentationRevisionInput,
  UploadPresentationRevisionInput,
} from './presentation-types';

/**
 * The server-owned actor recorded on presentation revisions. The API has a
 * single bearer principal (the operator); the request body can NEVER supply
 * this value, so nobody can spoof a different authority in the audit trail.
 */
export const PRESENTATION_ACTOR = 'operator';

/**
 * SalesInvoicePresentationService — the deep module behind "the customer-facing
 * PDF of this invoice was replaced".
 *
 * INVARIANTS it owns:
 *  - `sales_invoice.document_id` is the ORIGINAL source and is never rewritten.
 *  - The current rendition is a pointer to an append-only revision row.
 *  - A revision changes ONLY metadata: no voucher, VAT, period, amount,
 *    status or approval is written. Posted and terminal-corrected invoices
 *    are equally eligible (ADR-0006): their financial projection is untouched.
 *  - Old documents are never overwritten or deleted; history keeps every
 *    old/new document id + hash, actor, reason and timestamp.
 *  - The document's bytes are immutable and the old bytes stay readable.
 *  - Upload creates a document in `processed` state (never `pending`), so it
 *    is never picked up as purchase intake.
 *  - CAS (`expected_revision_id` + `expected_document_id`) and a per-invoice
 *    idempotency key make retries deterministic and stale writes impossible.
 */
@Injectable()
export class SalesInvoicePresentationService {
  constructor(
    @InjectKysely() private readonly db: Kysely<Database>,
    private readonly storage: DocumentStorageService,
    private readonly documents: DocumentsService,
  ) {}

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
   * Batch read for list surfaces (one query, no N+1). The current revision is
   * preferred; if none exists, `sales_invoice.document_id` is the original
   * rendition and the document row supplies its hash.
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

  /** Full current/history/sent-version view of an invoice's presentation. */
  async getPresentation(invoiceId: number): Promise<SalesInvoicePresentation> {
    const invoice = await this.db
      .selectFrom('sales_invoice')
      .select(['id', 'document_id', 'current_presentation_revision_id'])
      .where('id', '=', invoiceId)
      .executeTakeFirst();
    if (!invoice) {
      throw new NotFoundException(`SalesInvoice ${invoiceId} not found`);
    }

    const history = (
      await this.db
        .selectFrom('sales_invoice_presentation_revision')
        .selectAll()
        .where('sales_invoice_id', '=', invoiceId)
        .orderBy('revision_number', 'asc')
        .execute()
    ).map((row) => this.mapRevision(row));

    const current =
      history.find(
        (r) => r.revision_id === invoice.current_presentation_revision_id,
      ) ?? null;

    let fallbackHash: string | null = null;
    if (current === null && invoice.document_id !== null) {
      const doc = await this.db
        .selectFrom('document')
        .select('hash')
        .where('id', '=', invoice.document_id)
        .executeTakeFirst();
      fallbackHash = doc?.hash ?? null;
    }

    const sends = (
      await this.db
        .selectFrom('sales_invoice_send_event as e')
        .leftJoin(
          'sales_invoice_presentation_revision as r',
          'r.id',
          'e.presentation_revision_id',
        )
        .select([
          'e.id',
          'e.sent_at',
          'e.presentation_revision_id',
          'r.revision_number',
          'r.document_id',
          'r.document_hash',
        ])
        .where('e.sales_invoice_id', '=', invoiceId)
        .orderBy('e.sent_at', 'asc')
        .orderBy('e.id', 'asc')
        .execute()
    ).map<PresentationSendEventView>((row) => ({
      id: row.id,
      sent_at: row.sent_at,
      presentation_revision_id: row.presentation_revision_id ?? null,
      revision_number: row.revision_number ?? null,
      document_id: row.document_id ?? null,
      document_hash: row.document_hash ?? null,
      version_known: row.presentation_revision_id != null,
    }));

    return {
      invoice_id: invoiceId,
      original_document_id: invoice.document_id,
      current_revision_id: current?.revision_id ?? null,
      current_document_id: current?.document_id ?? invoice.document_id,
      current_document_hash: current?.document_hash ?? fallbackHash,
      current,
      history,
      sends,
    };
  }

  /** Select an already-stored PDF as the invoice's current rendition. */
  async selectRevision(
    invoiceId: number,
    input: SelectPresentationRevisionInput,
    actor: string = PRESENTATION_ACTOR,
  ): Promise<PresentationRevisionResult> {
    this.assertInput(input);
    const fingerprint = this.fingerprint({
      mode: 'selected',
      document_id: input.document_id,
      reason: input.reason,
      expected_revision_id: input.expected_revision_id,
      expected_document_id: input.expected_document_id,
    });
    // Hold the SAME per-document exclusion the intake workflow and expense
    // attach use. Without it, intake could read 'pending' and route the
    // document into a purchase between our eligibility read and the claim.
    const result = await this.withDocumentExclusion(input.document_id, () =>
      this.revise(invoiceId, actor, input, fingerprint, {
        documentId: input.document_id,
        source: 'selected',
      }),
    );
    return this.resultFor(invoiceId, result.revisionId, result.outcome);
  }

  /**
   * Upload a revised PDF and make it current. The bytes are validated as a PDF
   * BEFORE any write; a byte-identical document already on file reuses that
   * document (ADR-0010 hash anchor), never a second copy.
   */
  async uploadRevision(
    invoiceId: number,
    input: UploadPresentationRevisionInput,
    actor: string = PRESENTATION_ACTOR,
  ): Promise<PresentationRevisionResult> {
    this.assertInput(input);
    this.assertPdfUpload(input);

    const hash = computeSha256(input.buffer);
    const fingerprint = this.fingerprint({
      mode: 'uploaded',
      document_hash: hash,
      reason: input.reason,
      expected_revision_id: input.expected_revision_id,
      expected_document_id: input.expected_document_id,
    });
    const known = await this.db
      .selectFrom('document')
      .select('id')
      .where('hash', '=', hash)
      .executeTakeFirst();

    const result = known
      ? await this.withDocumentExclusion(known.id, () =>
          this.revise(
            invoiceId,
            actor,
            input,
            fingerprint,
            { documentId: known.id, source: 'uploaded' },
            hash,
          ),
        )
      : await this.revise(invoiceId, actor, input, fingerprint, {
          upload: {
            hash,
            buffer: input.buffer,
            filename: this.safeFilename(input.filename),
            mimeType: 'application/pdf',
          },
        });
    return this.resultFor(invoiceId, result.revisionId, result.outcome);
  }

  /**
   * Assert a document may be used as this invoice's rendition. Shared by the
   * select path and the upload-dedup path. A document that is evidence for a
   * different accounting event is refused — its bytes may describe a purchase,
   * another sale, or an allowance.
   */
  /**
   * Check eligibility and, for an idle unclaimed PDF (`pending`/`needs_triage`),
   * CLAIM it to `processed` inside the same transaction. This is the same
   * intake-prevention rule the expense attach uses: the atomic conditional
   * status claim is what stops the worker from turning the customer-facing PDF
   * into a purchase document after we accepted it.
   *
   * An already `triaged`/`processed` document is refused unless it is THIS
   * invoice's own original or an earlier revision of it; otherwise it is
   * evidence consumed by another accounting event.
   */
  async assertEligibleDocumentTx(
    trx: Kysely<Database>,
    documentId: number,
    invoiceId: number,
    originalDocumentId: number | null,
  ): Promise<{ id: number; hash: string }> {
    const doc = await trx
      .selectFrom('document')
      .select([
        'id',
        'hash',
        'mime_type',
        'storage_path',
        'status',
        'processing_since',
        'claimant_id',
      ])
      .where('id', '=', documentId)
      .executeTakeFirst();
    if (!doc) throw new NotFoundException(`Document ${documentId} not found`);

    if (doc.mime_type !== 'application/pdf') {
      throw new BadRequestException(
        `Document ${documentId} is not a PDF (${doc.mime_type}); a customer-facing invoice rendition must be a PDF.`,
      );
    }
    if (doc.storage_path === null) {
      throw new ConflictException(
        `Document ${documentId} has no stored file yet — retry once its upload finishes.`,
      );
    }
    // The MIME label is caller-controlled metadata; the stored BYTES decide.
    // Read the file and require the same `%PDF-` signature the upload path
    // enforces, so a mislabelled or corrupted document cannot become the
    // customer-facing rendition.
    let storedBytes: Buffer;
    try {
      storedBytes = await this.storage.readFile(doc.storage_path);
    } catch {
      throw new ConflictException(
        `Document ${documentId}'s stored file cannot be read — retry after storage recovers.`,
      );
    }
    if (storedBytes.subarray(0, 5).toString('latin1') !== '%PDF-') {
      throw new BadRequestException(
        `Document ${documentId} does not contain PDF bytes (missing %PDF- header).`,
      );
    }
    if (doc.claimant_id !== null) {
      throw new ConflictException(
        `Document ${documentId} was submitted by a claimant — confirm the payment in the Inbox before using it as an invoice rendition.`,
      );
    }
    if (doc.processing_since !== null) {
      throw new ConflictException(
        `Document ${documentId} is being processed right now — retry when intake finishes.`,
      );
    }

    const ownRevision = await trx
      .selectFrom('sales_invoice_presentation_revision')
      .select('id')
      .where('sales_invoice_id', '=', invoiceId)
      .where('document_id', '=', documentId)
      .executeTakeFirst();
    const isOwn =
      documentId === originalDocumentId || ownRevision !== undefined;

    // Every ownership exclusion the expense-attach rule applies, plus the
    // invoice-presentation ownership that did not exist before issue #429.
    const expense = await trx
      .selectFrom('expense')
      .select('id')
      .where('document_id', '=', documentId)
      .executeTakeFirst();
    if (expense) {
      throw new ConflictException(
        `Document ${documentId} is the source of expense #${expense.id} — it cannot also be a sales invoice rendition.`,
      );
    }

    const otherInvoice = await trx
      .selectFrom('sales_invoice')
      .select('id')
      .where('document_id', '=', documentId)
      .where('id', '!=', invoiceId)
      .executeTakeFirst();
    if (otherInvoice) {
      throw new ConflictException(
        `Document ${documentId} is the source of sales invoice #${otherInvoice.id} — it cannot be reused as this invoice's rendition.`,
      );
    }

    const otherRevision = await trx
      .selectFrom('sales_invoice_presentation_revision')
      .select(['sales_invoice_id', 'revision_number'])
      .where('document_id', '=', documentId)
      .where('sales_invoice_id', '!=', invoiceId)
      .executeTakeFirst();
    if (otherRevision) {
      throw new ConflictException(
        `Document ${documentId} is already a rendition of sales invoice #${otherRevision.sales_invoice_id} — it cannot be reused for another accounting event.`,
      );
    }

    const allowance = await trx
      .selectFrom('allowance')
      .select('id')
      .where('supporting_document_id', '=', documentId)
      .executeTakeFirst();
    if (allowance) {
      throw new ConflictException(
        `Document ${documentId} is the evidence for allowance #${allowance.id} — it cannot also be a sales invoice rendition.`,
      );
    }

    const filed = await trx
      .selectFrom('audit_log')
      .select('id')
      .where('action', '=', 'document.duplicate_guard.receipt_matched')
      .where('target_type', '=', 'document')
      .where('target_id', '=', documentId)
      .executeTakeFirst();
    if (filed) {
      throw new ConflictException(
        `Document ${documentId} was already filed as a receipt for another expense — it cannot also be a sales invoice rendition.`,
      );
    }

    if (isOwn) {
      if (doc.status === 'error') {
        throw new ConflictException(
          `Document ${documentId} failed intake — it cannot be used as an invoice rendition.`,
        );
      }
      return { id: doc.id, hash: doc.hash };
    }

    if (doc.status === 'triaged') {
      throw new ConflictException(
        `Document ${documentId} was already turned into a draft by intake — it is evidence for another accounting event.`,
      );
    }
    if (doc.status === 'processed') {
      throw new ConflictException(
        `Document ${documentId} is already filed — it is evidence for another accounting event.`,
      );
    }
    if (doc.status !== 'pending' && doc.status !== 'needs_triage') {
      throw new ConflictException(
        `Document ${documentId} is '${doc.status}', not an idle PDF that can be claimed as an invoice rendition.`,
      );
    }

    // The atomic claim: only an idle, stored, non-claimant document can move to
    // `processed`. Losing this conditional UPDATE means intake got there first.
    const claimed = await trx
      .updateTable('document')
      .set({
        status: 'processed',
        pending_triage_result: null,
        pending_triage_enrichment: null,
      })
      .where('id', '=', documentId)
      .where('status', 'in', ['pending', 'needs_triage'])
      .where('processing_since', 'is', null)
      .where('storage_path', 'is not', null)
      .where('claimant_id', 'is', null)
      .executeTakeFirst();
    if (Number(claimed.numUpdatedRows) !== 1) {
      throw new ConflictException(
        `Document ${documentId} is being processed or changed right now — retry when intake finishes.`,
      );
    }

    // A needs_triage finding must not outlive the document's use as an invoice
    // rendition; resolve it atomically with the claim.
    const now = Math.floor(Date.now() / 1000);
    await trx
      .updateTable('audit_finding')
      .set({
        status: 'resolved',
        resolved_at: now,
        transitioned_by: 'operator',
        transition_reason: `used as the current PDF of sales invoice #${invoiceId}`,
      })
      .where('finding_type', '=', 'needs_triage')
      .where('referenced_object_type', '=', 'document')
      .where('referenced_object_id', '=', documentId)
      .where('status', 'in', ['open', 'snoozed'])
      .execute();

    return { id: doc.id, hash: doc.hash };
  }

  private async revise(
    invoiceId: number,
    actor: string,
    input: SelectPresentationRevisionInput | UploadPresentationRevisionInput,
    fingerprint: string,
    plan:
      | {
          documentId: number;
          source: PresentationRevisionSource;
        }
      | {
          upload: {
            hash: string;
            buffer: Buffer;
            filename: string;
            mimeType: string;
          };
        },
    knownHash?: string,
  ): Promise<{
    revisionId: number | null;
    outcome: 'revised' | 'unchanged' | 'replayed';
  }> {
    const now = Math.floor(Date.now() / 1000);
    let writtenPath: string | null = null;

    try {
      const result = await this.db.transaction().execute(async (trx) => {
        // Idempotency is checked INSIDE the transaction too: two identical
        // retries racing past the outer pre-check must still get one revision
        // and a deterministic replay, not a duplicate document or a 409.
        const replayed = await this.replayTx(
          trx,
          invoiceId,
          input.idempotency_key,
          fingerprint,
        );
        if (replayed) {
          return {
            revisionId: replayed.id,
            outcome: 'replayed' as const,
          };
        }

        const invoice = await trx
          .selectFrom('sales_invoice')
          .select([
            'id',
            'document_id',
            'current_presentation_revision_id',
            'status',
          ])
          .where('id', '=', invoiceId)
          .executeTakeFirst();
        if (!invoice) {
          throw new NotFoundException(`SalesInvoice ${invoiceId} not found`);
        }

        let current = await this.currentRevisionTx(trx, invoiceId);
        const currentDocumentId =
          current?.document_id ?? invoice.document_id ?? null;
        const currentRevisionId = current?.id ?? null;

        // CAS BEFORE any write: both the revision and the document must match
        // exactly what the caller observed.
        if (
          input.expected_revision_id !== currentRevisionId ||
          input.expected_document_id !== currentDocumentId
        ) {
          throw new ConflictException(
            `Sales invoice ${invoiceId}'s current PDF changed while this revision was being prepared ` +
              `(expected revision ${String(input.expected_revision_id)}/document ${String(input.expected_document_id)}, ` +
              `found revision ${String(currentRevisionId)}/document ${String(currentDocumentId)}). Nothing was changed.`,
          );
        }

        // Legacy/manual rows may have an original document without revision 1.
        // Materialise it now, while the pointer is still NULL, so every real
        // revision starts from a complete history.
        if (current === null && invoice.document_id !== null) {
          const existing = await trx
            .selectFrom('document')
            .select(['id', 'hash'])
            .where('id', '=', invoice.document_id)
            .executeTakeFirst();
          if (existing) {
            const originalId = await this.insertOriginalRevisionTx(
              trx,
              invoiceId,
              existing.id,
              existing.hash,
              now,
            );
            const claimed = await trx
              .updateTable('sales_invoice')
              .set({ current_presentation_revision_id: originalId })
              .where('id', '=', invoiceId)
              .where('current_presentation_revision_id', 'is', null)
              .executeTakeFirst();
            if (Number(claimed.numUpdatedRows) !== 1) {
              throw new ConflictException(
                `Sales invoice ${invoiceId}'s current PDF changed while this revision was being prepared. Nothing was changed.`,
              );
            }
            current = await this.currentRevisionTx(trx, invoiceId);
          }
        }

        let documentId: number;
        let documentHash: string;
        let source: PresentationRevisionSource;

        // Byte-identical content may have been committed by a concurrent
        // upload after the outer hash probe. Roll back and restart under that
        // document's exclusion, so intake cannot route it between our read and
        // our claim. (Reusing it inside this transaction would be a second
        // copy / unexcluded race.)
        if ('upload' in plan) {
          const raced = await trx
            .selectFrom('document')
            .select('id')
            .where('hash', '=', plan.upload.hash)
            .executeTakeFirst();
          if (raced) {
            throw new DocumentAppeared(raced.id);
          }
        }

        const effectivePlan = plan;
        if ('upload' in effectivePlan) {
          const doc = await trx
            .insertInto('document')
            .values({
              hash: effectivePlan.upload.hash,
              filename: effectivePlan.upload.filename,
              mime_type: effectivePlan.upload.mimeType,
              size_bytes: effectivePlan.upload.buffer.length,
              storage_path: null,
              // NEVER 'pending': this document is not purchase intake work.
              status: 'processed',
              created_at: now,
              claimant_id: null,
            })
            .returning('id')
            .executeTakeFirstOrThrow();
          // A UNIQUE storage name (random prefix) means cleanup after a
          // rollback can never unlink a concurrent upload that reused the
          // rolled-back document id + filename. Track the path BEFORE the
          // write: saveFile may write partial bytes and then throw.
          const storageName = `${randomUUID()}-${effectivePlan.upload.filename}`;
          const storagePath = this.storage.pathFor(doc.id, storageName);
          writtenPath = storagePath;
          try {
            await this.storage.saveFile(
              doc.id,
              storageName,
              effectivePlan.upload.buffer,
            );
          } catch (err) {
            // Still inside the transaction callback: remove the partial bytes
            // before the rollback releases the connection.
            await this.storage.deleteFile(storagePath).catch(() => undefined);
            writtenPath = null;
            throw err;
          }
          await trx
            .updateTable('document')
            .set({ storage_path: storagePath })
            .where('id', '=', doc.id)
            .execute();
          await trx
            .insertInto('document_source')
            .values({
              document_id: doc.id,
              channel: 'upload',
              source_identifier: null,
              received_at: now,
              captured_at: null,
              precheck_json: null,
            })
            .execute();
          documentId = doc.id;
          documentHash = effectivePlan.upload.hash;
          source = 'uploaded';
        } else {
          const eligible = await this.assertEligibleDocumentTx(
            trx,
            effectivePlan.documentId,
            invoiceId,
            invoice.document_id,
          );
          documentId = eligible.id;
          documentHash = knownHash ?? eligible.hash;
          source = effectivePlan.source;
        }

        // Selecting the rendition that is already current is a harmless no-op.
        // No revision row, no pointer write, no idempotency row.
        if (documentId === currentDocumentId) {
          return {
            revisionId: current?.id ?? null,
            outcome: 'unchanged' as const,
          };
        }

        const nextNumber = (current?.revision_number ?? 0) + 1;
        let revision;
        try {
          revision = await trx
            .insertInto('sales_invoice_presentation_revision')
            .values({
              sales_invoice_id: invoiceId,
              revision_number: nextNumber,
              document_id: documentId,
              document_hash: documentHash,
              previous_revision_id: current?.id ?? null,
              source,
              actor,
              reason: input.reason,
              idempotency_key: input.idempotency_key,
              request_fingerprint: fingerprint,
              created_at: now,
            })
            .returningAll()
            .executeTakeFirstOrThrow();
        } catch (err) {
          if (isUniqueViolation(err, 'idempotency_key')) {
            // Another identical retry won the insert. Roll this whole
            // transaction back (including any document it created) and let the
            // outer catch deterministically replay the winner.
            throw new IdempotencyReplayRace();
          }
          throw err;
        }

        // The pointer update is the second half of CAS: a concurrent revision
        // that committed after our read cannot be silently overwritten.
        const claim = await trx
          .updateTable('sales_invoice')
          .set({
            current_presentation_revision_id: revision.id,
            updated_at: now,
          })
          .where('id', '=', invoiceId)
          .where('current_presentation_revision_id', 'is', current?.id ?? null)
          .executeTakeFirst();
        if (Number(claim.numUpdatedRows) !== 1) {
          throw new ConflictException(
            `Sales invoice ${invoiceId}'s current PDF changed while this revision was being prepared. Nothing was changed.`,
          );
        }

        return { revisionId: revision.id, outcome: 'revised' as const };
      });

      // The transaction committed: keep the uploaded bytes.
      writtenPath = null;
      return result;
    } catch (err) {
      // A failed revision must not leave a stray document/file behind. The
      // document row was rolled back with the transaction; only the bytes we
      // wrote need best-effort cleanup.
      if (writtenPath !== null) {
        await this.storage.deleteFile(writtenPath).catch(() => undefined);
      }
      if (err instanceof IdempotencyReplayRace) {
        const replay = await this.replay(
          invoiceId,
          input.idempotency_key,
          fingerprint,
        );
        if (replay) {
          return {
            revisionId: replay.revision?.revision_id ?? null,
            outcome: 'replayed' as const,
          };
        }
        throw new ConflictException(
          `A concurrent revision of sales invoice ${invoiceId} won the idempotency key; retry to read the recorded result.`,
        );
      }
      if (err instanceof DocumentAppeared) {
        const knownHash =
          'buffer' in input ? computeSha256(input.buffer) : undefined;
        return this.withDocumentExclusion(err.documentId, () =>
          this.revise(
            invoiceId,
            actor,
            input,
            fingerprint,
            { documentId: err.documentId, source: 'uploaded' },
            knownHash,
          ),
        );
      }
      throw err;
    }
  }

  /** Run a transaction while holding document `id`'s shared exclusion. */
  private withDocumentExclusion<T>(
    documentId: number,
    fn: () => Promise<T>,
  ): Promise<T> {
    return this.documents.tryRunExclusive(
      documentId,
      fn,
      () =>
        new ConflictException(
          `Document ${documentId} is being processed or changed right now — ` +
            `retry when intake finishes.`,
        ),
    );
  }

  private async replay(
    invoiceId: number,
    idempotencyKey: string,
    fingerprint: string,
  ): Promise<PresentationRevisionResult | null> {
    const existing = await this.db
      .selectFrom('sales_invoice_presentation_revision')
      .selectAll()
      .where('sales_invoice_id', '=', invoiceId)
      .where('idempotency_key', '=', idempotencyKey)
      .executeTakeFirst();
    if (!existing) return null;
    if (existing.request_fingerprint !== fingerprint) {
      throw new ConflictException(
        `Idempotency key '${idempotencyKey}' was already used for a different revision request on sales invoice ${invoiceId}.`,
      );
    }
    const presentation = await this.getPresentation(invoiceId);
    return {
      outcome: 'replayed',
      revision: this.mapRevision(existing),
      presentation,
    };
  }

  /** Transaction-scoped idempotency lookup used before CAS and any write. */
  private async replayTx(
    trx: Kysely<Database>,
    invoiceId: number,
    idempotencyKey: string,
    fingerprint: string,
  ): Promise<{ id: number } | null> {
    const existing = await trx
      .selectFrom('sales_invoice_presentation_revision')
      .selectAll()
      .where('sales_invoice_id', '=', invoiceId)
      .where('idempotency_key', '=', idempotencyKey)
      .executeTakeFirst();
    if (!existing) return null;
    if (existing.request_fingerprint !== fingerprint) {
      throw new ConflictException(
        `Idempotency key '${idempotencyKey}' was already used for a different revision request on sales invoice ${invoiceId}.`,
      );
    }
    return { id: existing.id };
  }

  private async resultFor(
    invoiceId: number,
    revisionId: number | null,
    outcome: 'revised' | 'unchanged' | 'replayed',
  ): Promise<PresentationRevisionResult> {
    const presentation = await this.getPresentation(invoiceId);
    const revision =
      revisionId === null
        ? null
        : (presentation.history.find((r) => r.revision_id === revisionId) ??
          null);
    return { outcome, revision, presentation };
  }

  private async currentRevisionTx(
    trx: Kysely<Database>,
    invoiceId: number,
  ): Promise<{
    id: number;
    revision_number: number;
    document_id: number;
    document_hash: string;
  } | null> {
    const row = await trx
      .selectFrom('sales_invoice_presentation_revision')
      .select(['id', 'revision_number', 'document_id', 'document_hash'])
      .where('sales_invoice_id', '=', invoiceId)
      .orderBy('revision_number', 'desc')
      .limit(1)
      .executeTakeFirst();
    return row ?? null;
  }

  private async insertOriginalRevisionTx(
    trx: Kysely<Database>,
    invoiceId: number,
    documentId: number,
    documentHash: string,
    createdAt: number,
  ): Promise<number> {
    const row = await trx
      .insertInto('sales_invoice_presentation_revision')
      .values({
        sales_invoice_id: invoiceId,
        revision_number: 1,
        document_id: documentId,
        document_hash: documentHash,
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

  private mapRevision(row: {
    id: number;
    revision_number: number;
    document_id: number;
    document_hash: string;
    previous_revision_id: number | null;
    source: string;
    actor: string;
    reason: string;
    created_at: number;
  }): PresentationRevisionView {
    return {
      revision_id: row.id,
      revision_number: row.revision_number,
      document_id: row.document_id,
      document_hash: row.document_hash,
      previous_revision_id: row.previous_revision_id,
      source: row.source as PresentationRevisionSource,
      actor: row.actor,
      reason: row.reason,
      created_at: row.created_at,
    };
  }

  private assertInput(input: {
    expected_revision_id: number | null;
    expected_document_id: number | null;
    idempotency_key: string;
    reason: string;
  }): void {
    if (input.reason.trim().length === 0) {
      throw new BadRequestException(
        'A presentation revision needs a non-empty reason',
      );
    }
    if (input.idempotency_key.trim().length === 0) {
      throw new BadRequestException(
        'A presentation revision needs an idempotency_key',
      );
    }
    if (
      input.expected_revision_id !== null &&
      (!Number.isInteger(input.expected_revision_id) ||
        input.expected_revision_id <= 0)
    ) {
      throw new BadRequestException(
        'expected_revision_id must be a positive integer or null',
      );
    }
    if (
      input.expected_document_id !== null &&
      (!Number.isInteger(input.expected_document_id) ||
        input.expected_document_id <= 0)
    ) {
      throw new BadRequestException(
        'expected_document_id must be a positive integer or null',
      );
    }
  }

  private assertPdfUpload(input: UploadPresentationRevisionInput): void {
    if (input.buffer.length === 0) {
      throw new BadRequestException('The uploaded PDF is empty');
    }
    const magic = input.buffer.subarray(0, 5).toString('latin1');
    if (magic !== '%PDF-') {
      throw new BadRequestException(
        'The uploaded file is not a PDF (missing %PDF- header)',
      );
    }
  }

  private safeFilename(filename: string): string {
    const name = basename(filename || '').trim();
    return name.length > 0 ? name : 'invoice.pdf';
  }

  private fingerprint(parts: Record<string, unknown>): string {
    return JSON.stringify(parts);
  }
}

/** Internal signal: a concurrent identical insert won; replay after rollback. */
class IdempotencyReplayRace extends Error {}

/** Internal signal: the same bytes appeared concurrently; restart with its lock. */
class DocumentAppeared extends Error {
  constructor(readonly documentId: number) {
    super(`document ${documentId} appeared concurrently`);
  }
}

function isUniqueViolation(err: unknown, column: string): boolean {
  return (
    err instanceof Error &&
    err.message.includes('UNIQUE constraint failed') &&
    err.message.includes(column)
  );
}
