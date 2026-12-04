import {
  Injectable,
  Logger,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import { Kysely, sql } from 'kysely';
import { createHash } from 'crypto';
import { Database } from '../database/types';
import {
  triageResultSchema,
  TriageResult,
  resolveReasonType,
  pass2EnrichmentSchema,
  type Pass2Enrichment,
} from '../triage/types';
import type { ExpenseStatus } from '../expenses/types';
import { DocumentStorageService } from './document-storage.service';
import {
  PreviewRenderer,
  PreviewVariant,
  previewFilename,
} from './preview-renderer';
import {
  Document,
  DocumentArchiveRow,
  DocumentSource,
  DocumentWithSources,
  DocumentStatus,
  Channel,
  UploadDocumentInput,
  UploadDocumentResult,
} from './types';

export function computeSha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

/**
 * Transition reason recorded when a document's findings are resolved by the
 * operator document delete (issue #407). Referenced by the regression tests
 * so the recorded audit trail stays stable.
 */
export const DOCUMENT_DELETED_FINDING_REASON = 'document deleted by operator';

export interface PendingTriageReplay {
  readonly triageResult: TriageResult;
  readonly enrichment: Pass2Enrichment | null;
}

@Injectable()
export class DocumentsService {
  private readonly logger = new Logger(DocumentsService.name);

  /**
   * Optional listener the IntakeQueueWorker registers at init so a successful
   * `reprocessDocument` can wake the worker immediately (instead of waiting on
   * the backstop poll). Kept as a plain callback so the dependency direction
   * stays one-way (IntakeQueueModule → DocumentsModule) with no module cycle.
   */
  private reprocessKicker: (() => void) | null = null;

  /**
   * Per-document exclusion (issue #248). Every read-then-act path that may
   * turn a Document into a business object — the intake workflow's `process`,
   * `resolveSupplier`, `manualClassify`, and the deliberate attach to an
   * existing expense — holds this for its whole body, so none of them can act
   * on a status another one has already moved. In-process by design, like the
   * ProcessingGate (one Node process; multi-instance is out of scope); the
   * conditional UPDATEs behind it remain the database-level backstop.
   */
  private readonly exclusive = new Map<number, Promise<void>>();

  constructor(
    @InjectKysely() private readonly db: Kysely<Database>,
    private readonly storage: DocumentStorageService,
    private readonly previewRenderer: PreviewRenderer,
  ) {}

  /** Register the worker's wake callback. Idempotent; last registration wins. */
  setReprocessKicker(kicker: () => void): void {
    this.reprocessKicker = kicker;
  }

  /** Run `fn` holding document `id`'s exclusion, waiting for any holder. */
  async runExclusive<T>(id: number, fn: () => Promise<T>): Promise<T> {
    for (let held = this.exclusive.get(id); held; ) {
      await held;
      held = this.exclusive.get(id);
    }
    return this.holdExclusive(id, fn);
  }

  /**
   * Run `fn` holding document `id`'s exclusion, or throw `busy()` at once when
   * another path holds it — for operator actions that must not queue behind a
   * minutes-long OCR run.
   */
  tryRunExclusive<T>(
    id: number,
    fn: () => Promise<T>,
    busy: () => Error,
  ): Promise<T> {
    if (this.exclusive.has(id)) return Promise.reject(busy());
    return this.holdExclusive(id, fn);
  }

  private async holdExclusive<T>(id: number, fn: () => Promise<T>): Promise<T> {
    let release!: () => void;
    this.exclusive.set(
      id,
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    try {
      return await fn();
    } finally {
      this.exclusive.delete(id);
      release();
    }
  }

  async upload(input: UploadDocumentInput): Promise<UploadDocumentResult> {
    const hash = computeSha256(input.buffer);
    const sizeBytes = input.buffer.length;
    const now = Math.floor(Date.now() / 1000);

    const existing = await this.db
      .selectFrom('document')
      .selectAll()
      .where('hash', '=', hash)
      .executeTakeFirst();

    if (existing) {
      const { channel, sourceIdentifier } = input;
      await this.db
        .insertInto('document_source')
        .values({
          document_id: existing.id,
          channel,
          source_identifier: sourceIdentifier ?? null,
          received_at: now,
          captured_at: input.capturedAt ?? null,
          precheck_json: input.precheckJson ?? null,
        })
        .execute();

      return {
        document: this.mapDocumentRow(existing),
        deduplicated: true,
      };
    }

    const { filename, mimeType } = input;
    const docRow = await this.db
      .insertInto('document')
      .values({
        hash,
        filename,
        mime_type: mimeType,
        size_bytes: sizeBytes,
        storage_path: null,
        status: 'pending',
        created_at: now,
        claimant_id: input.claimantId ?? null,
      })
      .returningAll()
      .executeTakeFirstOrThrow();

    const storagePath = await this.storage.saveFile(
      docRow.id,
      input.filename,
      input.buffer,
    );

    await this.db
      .updateTable('document')
      .set({ storage_path: storagePath })
      .where('id', '=', docRow.id)
      .execute();

    // Render thumbnail early — decoupled from OCR. Failure is non-fatal:
    // preview_path stays NULL and the upload response is not affected.
    const partialDoc = this.mapDocumentRow({
      ...docRow,
      storage_path: storagePath,
    });
    const previewPath = await this.previewRenderer
      .render(partialDoc, input.buffer)
      .catch(() => null);
    if (previewPath !== null) {
      await this.db
        .updateTable('document')
        .set({ preview_path: previewPath })
        .where('id', '=', docRow.id)
        .execute();
    }

    const { channel, sourceIdentifier } = input;
    await this.db
      .insertInto('document_source')
      .values({
        document_id: docRow.id,
        channel,
        source_identifier: sourceIdentifier ?? null,
        received_at: now,
        captured_at: input.capturedAt ?? null,
        precheck_json: input.precheckJson ?? null,
      })
      .execute();

    return {
      document: this.mapDocumentRow({
        ...docRow,
        storage_path: storagePath,
        preview_path: previewPath ?? null,
      }),
      deduplicated: false,
    };
  }

  async list(): Promise<Document[]> {
    const rows = await this.db
      .selectFrom('document')
      .selectAll()
      .orderBy('id', 'desc')
      .execute();
    return rows.map((r) => this.mapDocumentRow(r));
  }

  /**
   * Return the enriched archive view used by GET /api/documents.
   *
   * Each document yields EXACTLY ONE row: multiplicity is guarded by
   * - joining the latest expense via `e.id = MAX(e2.id WHERE e2.document_id = d.id)`
   * - selecting the latest source channel via a correlated scalar sub-select
   *
   * Joins:
   *  - LEFT JOIN expense (latest by id)  → expense_id, expense_status
   *  - LEFT JOIN entity as supplier      → supplier_name
   *  - LEFT JOIN entity as claimant      → claimant_name
   *  - LEFT JOIN audit_finding           → reason (needs_triage/open only)
   *  - correlated scalar sub-select      → channel (latest source)
   */
  async listArchiveRows(): Promise<DocumentArchiveRow[]> {
    const rows = await this.db
      .selectFrom('document as d')
      // Guard multiplicity: join only the single latest expense per document.
      // The ON condition pins e.id to MAX(e2.id) for this document, so even if
      // multiple expense rows reference d.id we join at most one.
      .leftJoin('expense as e', (join) =>
        join.onRef('e.document_id', '=', 'd.id').on((eb) =>
          eb(
            'e.id',
            '=',
            eb
              .selectFrom('expense as e2')
              .select(sql<number>`MAX(e2.id)`.as('m'))
              .whereRef('e2.document_id', '=', 'd.id'),
          ),
        ),
      )
      // Supplier entity for the linked expense
      .leftJoin('entity as supplier', 'supplier.id', 'e.supplier_id')
      // Claimant entity for the linked expense
      .leftJoin('entity as claimant', 'claimant.id', 'e.claimant_id')
      // Open needs_triage audit_finding for the document
      .leftJoin('audit_finding as af', (join) =>
        join
          .onRef('af.referenced_object_id', '=', 'd.id')
          .on('af.referenced_object_type', '=', 'document')
          .on('af.finding_type', '=', 'needs_triage')
          .on('af.status', '=', 'open'),
      )
      .select([
        'd.id',
        'd.hash',
        'd.filename',
        'd.mime_type',
        'd.size_bytes',
        'd.storage_path',
        'd.status',
        'd.processing_since',
        'd.created_at',
        'd.claimant_id',
        'd.preview_path',
        // Expense
        'e.id as expense_id',
        'e.status as expense_status',
        // Entity names
        'supplier.name as supplier_name',
        'claimant.name as claimant_name',
        // Audit finding reason
        'af.description as reason',
        'af.reason_type',
        // Latest channel: correlated scalar sub-select — returns ONE value per
        // document row, guarding multiplicity from the sources side.
        sql<string | null>`(
          SELECT ds.channel
          FROM document_source AS ds
          WHERE ds.document_id = d.id
          ORDER BY ds.received_at DESC, ds.id DESC
          LIMIT 1
        )`.as('channel'),
      ])
      .orderBy('d.id', 'desc')
      .execute();

    return rows.map((r) => {
      const reason = r.reason ?? null;
      const reason_type =
        reason !== null ? resolveReasonType(r.reason_type, reason) : null;
      return {
        id: r.id,
        hash: r.hash,
        filename: r.filename,
        mime_type: r.mime_type,
        size_bytes: r.size_bytes,
        storage_path: r.storage_path,
        status: this.validateDocumentStatus(r.status),
        processing_since: r.processing_since,
        created_at: r.created_at,
        claimant_id: r.claimant_id ?? null,
        preview_path: r.preview_path ?? null,
        channel: r.channel != null ? this.validateChannel(r.channel) : null,
        reason,
        reason_type,
        expense_id: r.expense_id ?? null,
        supplier_name: r.supplier_name ?? null,
        claimant_name: r.claimant_name ?? null,
        expense_status:
          r.expense_status != null
            ? this.validateExpenseStatus(r.expense_status)
            : null,
      };
    });
  }

  async getById(id: number): Promise<Document> {
    const row = await this.db
      .selectFrom('document')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();

    if (!row) {
      throw new NotFoundException(`Document ${id} not found`);
    }

    return this.mapDocumentRow(row);
  }

  /**
   * Read back the raw stored bytes of a document along with the metadata
   * needed to serve them (filename + MIME type). Throws NotFoundException if
   * the document is unknown or its bytes were never persisted.
   */
  async getFile(
    id: number,
  ): Promise<{ buffer: Buffer; filename: string; mimeType: string }> {
    const doc = await this.getById(id);
    if (!doc.storage_path) {
      throw new NotFoundException(`Document ${id} has no stored file`);
    }
    const buffer = await this.storage.readFile(doc.storage_path);
    return { buffer, filename: doc.filename, mimeType: doc.mime_type };
  }

  /**
   * Return the preview PNG bytes and the source document hash for a
   * document, for the given variant.
   *
   * thumb (default):
   * - If `preview_path` is current: read the stored bytes directly.
   * - If absent or an old PDF render revision: render once from the source,
   *   persist the path to the DB row (lazy self-heal for pre-existing docs),
   *   then read and return the bytes.
   * - If render returns null (non-visual file): throw NotFoundException so the
   *   UI shows its fallback icon.
   *
   * lg:
   * - NO DB column backs this variant — storage existence IS the cache.
   *   Compute the current revision's deterministic path and try to
   *   read it directly; on a miss, render once from the raw stored bytes and
   *   read back. `document.preview_path` (the thumb cache) is never touched.
   * - If render returns null: throw NotFoundException.
   *
   * Throws NotFoundException for an unknown document id.
   */
  async getPreview(
    id: number,
    variant: PreviewVariant = 'thumb',
  ): Promise<{ buffer: Buffer; hash: string }> {
    const doc = await this.getById(id);

    if (variant === 'lg') {
      return this.getLargePreview(doc);
    }

    const expectedPath = this.storage.pathFor(
      doc.id,
      previewFilename(doc, 'thumb'),
    );
    const stalePdfPreview =
      doc.preview_path !== null &&
      doc.mime_type === 'application/pdf' &&
      doc.preview_path !== expectedPath;
    if (doc.preview_path && !stalePdfPreview) {
      const buffer = await this.storage.readFile(doc.preview_path);
      return { buffer, hash: doc.hash };
    }

    // Lazy render: read stored bytes then render. A stale PDF preview stays
    // the answer when its replacement cannot be produced — a thumbnail that
    // was served before must not turn into a 404/500. `preview_path` is left
    // alone in that case, so the next request tries the render again.
    let previewPath: string;
    try {
      if (!doc.storage_path) {
        throw new NotFoundException(
          `Document ${id} has no stored file to render`,
        );
      }
      const rawBytes = await this.storage.readFile(doc.storage_path);
      const rendered = await this.previewRenderer.render(
        doc,
        rawBytes,
        'thumb',
      );
      if (rendered === null) {
        throw new NotFoundException(
          `Document ${id} cannot be rendered as a preview`,
        );
      }
      previewPath = rendered;
    } catch (error) {
      if (!stalePdfPreview || !doc.preview_path) throw error;
      const buffer = await this.storage.readFile(doc.preview_path);
      return { buffer, hash: doc.hash };
    }

    // Persist the path so subsequent requests skip the render.
    await this.db
      .updateTable('document')
      .set({ preview_path: previewPath })
      .where('id', '=', id)
      .execute();

    const buffer = await this.storage.readFile(previewPath);
    return { buffer, hash: doc.hash };
  }

  /**
   * lg variant: storage existence is the cache — no DB column. The path is
   * deterministic from the document's own hash (content-addressed), so we can
   * probe for it directly before falling back to a render.
   */
  private async getLargePreview(
    doc: Document,
  ): Promise<{ buffer: Buffer; hash: string }> {
    const lgPath = `${doc.id}/${previewFilename(doc, 'lg')}`;
    try {
      const buffer = await this.storage.readFile(lgPath);
      return { buffer, hash: doc.hash };
    } catch {
      // Cache miss — fall through to render.
    }

    if (!doc.storage_path) {
      throw new NotFoundException(
        `Document ${doc.id} has no stored file to render`,
      );
    }
    const rawBytes = await this.storage.readFile(doc.storage_path);
    const renderedPath = await this.previewRenderer.render(doc, rawBytes, 'lg');

    if (renderedPath === null) {
      throw new NotFoundException(
        `Document ${doc.id} cannot be rendered as a preview`,
      );
    }

    const buffer = await this.storage.readFile(renderedPath);
    return { buffer, hash: doc.hash };
  }

  async setStatus(id: number, status: DocumentStatus): Promise<void> {
    await this.db
      .updateTable('document')
      .set({ status })
      .where('id', '=', id)
      .execute();
  }

  /** Stamp processing_since = now, guarding idempotency. */
  async markProcessing(id: number): Promise<void> {
    const now = Math.floor(Date.now() / 1000);
    await this.db
      .updateTable('document')
      .set({ processing_since: now })
      .where('id', '=', id)
      .execute();
  }

  /** Clear processing_since after triage completes (success or failure). */
  async clearProcessing(id: number): Promise<void> {
    await this.db
      .updateTable('document')
      .set({ processing_since: null })
      .where('id', '=', id)
      .execute();
  }

  /**
   * Reset a document parked in `needs_triage` back to `pending` so the intake
   * queue re-picks it.  Clears `processing_since` and resets `processing_attempts`
   * to 0 — the document gets a fresh slate.  No-op when the document is not in
   * `needs_triage` (idempotent).
   *
   * Use when a systemic fix (e.g. a HEIC decoder becoming available, or an OCR
   * configuration change) makes a previously-failing document retriable.
   *
   * Returns `{ requeued }` so the caller can tell a real re-queue from a silent
   * no-op (the guarded UPDATE matches zero rows when the document is not in
   * `needs_triage`) — the caller only kicks the worker, and only reports
   * success, when `requeued` is true. `priorStatus` names the actual status
   * observed on a no-op, for diagnostics.
   */
  async reprocessDocument(
    id: number,
  ): Promise<{ requeued: boolean; priorStatus: DocumentStatus | null }> {
    const res = await this.db
      .updateTable('document')
      .set({
        status: 'pending',
        classification_snapshot: null,
        pending_triage_result: null,
        pending_triage_enrichment: null,
        processing_since: null,
        processing_attempts: 0,
      })
      .where('id', '=', id)
      .where('status', '=', 'needs_triage')
      .executeTakeFirst();

    const rows = Number(res.numUpdatedRows ?? 0);
    if (rows === 1) {
      this.logger.debug(
        `reprocessDocument(${id}): needs_triage → pending, fresh slate ` +
          `(processing_attempts=0, processing_since=null); rows=${rows}. ` +
          `Kicking intake worker.`,
      );
      // Wake the worker so re-processing is prompt, not poll-delayed.
      this.reprocessKicker?.();
      return { requeued: true, priorStatus: 'needs_triage' };
    }

    // No-op: the WHERE status='needs_triage' guard matched nothing. Read the
    // actual status so the previously-silent failure is observable per document.
    const current = await this.db
      .selectFrom('document')
      .select('status')
      .where('id', '=', id)
      .executeTakeFirst();
    const priorStatus = (current?.status ?? null) as DocumentStatus | null;
    this.logger.warn(
      `reprocessDocument(${id}): NO-OP — status is ` +
        `'${priorStatus ?? 'MISSING'}', not 'needs_triage'; rows=${rows}. ` +
        `Retry did not re-queue this document.`,
    );
    return { requeued: false, priorStatus };
  }

  /**
   * Atomically claim the oldest claimable 'pending' document for processing.
   *
   * Claimable = status 'pending', its bytes stored (storage_path NOT NULL),
   * attempts below the cap, and not currently in flight (processing_since NULL
   * or older than `staleSeconds` — the latter reclaims a document stranded by a
   * crash). On a win it stamps processing_since = now and increments
   * processing_attempts, then returns the id. Returns null when the queue is
   * empty or another claimer won the race.
   *
   * The storage_path guard closes an upload/worker race: `upload()` inserts the
   * document row as status='pending' with storage_path NULL and only sets
   * storage_path AFTER writing the file (two separate, autocommitted steps). A
   * poll landing in that window would otherwise claim a document with no stored
   * bytes, OCR would throw "has no stored file", and a perfectly readable
   * document would be mislabelled `ocr_failed`. Skipping storage_path-null rows
   * lets the very next poll (≤1.5s later, once upload finishes) claim it
   * cleanly.
   */
  async claimNextPending(
    staleSeconds: number,
    maxAttempts: number,
  ): Promise<{ id: number; claimant_id: number | null } | null> {
    const now = Math.floor(Date.now() / 1000);
    const cutoff = now - staleSeconds;

    const candidate = await this.db
      .selectFrom('document')
      .select(['id', 'claimant_id'])
      .where('status', '=', 'pending')
      .where('storage_path', 'is not', null)
      .where('processing_attempts', '<', maxAttempts)
      .where((eb) =>
        eb.or([
          eb('processing_since', 'is', null),
          eb('processing_since', '<', cutoff),
        ]),
      )
      .orderBy('created_at', 'asc')
      .limit(1)
      .executeTakeFirst();

    if (!candidate) {
      return null;
    }

    const res = await this.db
      .updateTable('document')
      .set({
        processing_since: now,
        processing_attempts: sql`processing_attempts + 1`,
      })
      .where('id', '=', candidate.id)
      .where('status', '=', 'pending')
      .where('storage_path', 'is not', null)
      .where('processing_attempts', '<', maxAttempts)
      .where((eb) =>
        eb.or([
          eb('processing_since', 'is', null),
          eb('processing_since', '<', cutoff),
        ]),
      )
      .executeTakeFirst();

    if (!res) return null;
    if (Number(res.numUpdatedRows) !== 1) return null;
    this.logger.debug(
      `claimNextPending: claimed document ${candidate.id} for processing ` +
        `(claimant_id=${candidate.claimant_id ?? 'null'})`,
    );
    return { id: candidate.id, claimant_id: candidate.claimant_id ?? null };
  }

  /** Read-only extraction evidence; never used to authorize supplier replay. */
  async setClassificationSnapshot(
    id: number,
    result: TriageResult,
    enrichment: Pass2Enrichment | null,
  ): Promise<void> {
    await this.db
      .updateTable('document')
      .set({
        classification_snapshot: JSON.stringify({
          triageResult: result,
          enrichment,
        }),
      })
      .where('id', '=', id)
      .execute();
  }

  async getClassificationSnapshot(
    id: number,
  ): Promise<PendingTriageReplay | null> {
    const row = await this.db
      .selectFrom('document')
      .select('classification_snapshot')
      .where('id', '=', id)
      .executeTakeFirst();
    if (row?.classification_snapshot == null) return null;
    const value = JSON.parse(row.classification_snapshot) as {
      triageResult: unknown;
      enrichment: unknown;
    };
    return {
      triageResult: triageResultSchema.parse(value.triageResult),
      enrichment:
        value.enrichment == null
          ? null
          : pass2EnrichmentSchema.parse(value.enrichment),
    };
  }

  /**
   * Store (or clear) the TriageResult that blocked this document on the
   * supplier-unresolved route. Pass `null` to clear it. Kept off the mapped
   * `Document` type on purpose: it is operational AI scratch data read only by
   * the resolution flow, never shipped in `list()`.
   */
  async setPendingTriageResult(
    id: number,
    result: TriageResult | null,
    enrichment?: Pass2Enrichment | null,
  ): Promise<void> {
    await this.db
      .updateTable('document')
      .set({
        pending_triage_result: result !== null ? JSON.stringify(result) : null,
        pending_triage_enrichment:
          result !== null && enrichment != null
            ? JSON.stringify(enrichment)
            : null,
      })
      .where('id', '=', id)
      .execute();
  }

  /**
   * Read back the stored proposal as a validated TriageResult, or null if the
   * document has none. Re-validates with the Zod schema so a malformed/stale
   * blob fails loudly rather than feeding a half-shaped object into the kernel.
   */
  async getPendingTriageResult(id: number): Promise<TriageResult | null> {
    const replay = await this.getPendingTriageReplay(id);
    return replay?.triageResult ?? null;
  }

  async getPendingTriageReplay(
    id: number,
  ): Promise<PendingTriageReplay | null> {
    const row = await this.db
      .selectFrom('document')
      .select(['pending_triage_result', 'pending_triage_enrichment'])
      .where('id', '=', id)
      .executeTakeFirst();
    if (!row || row.pending_triage_result == null) {
      return null;
    }
    return {
      triageResult: triageResultSchema.parse(
        JSON.parse(row.pending_triage_result),
      ),
      enrichment: this.parsePendingTriageEnrichment(
        row.pending_triage_enrichment,
      ),
    };
  }

  private parsePendingTriageEnrichment(
    blob: string | null,
  ): Pass2Enrichment | null {
    if (blob == null) {
      return null;
    }

    try {
      const parsed = pass2EnrichmentSchema.safeParse(JSON.parse(blob));
      return parsed.success ? parsed.data : null;
    } catch (error) {
      if (error instanceof SyntaxError) {
        return null;
      }
      throw error;
    }
  }

  /**
   * Step 1 of 2 for claimant expense approval.
   * Sets whether the Claimant paid out of pocket.
   *
   * - paidByClaimant=true  → keep claimant_id; SPA then calls manual-classify
   *                           to build the Expense from stored Pass-2 artefacts.
   * - paidByClaimant=false → clear claimant_id; document re-routes as normal
   *                           supplier expense (Cr AP).
   *
   * This method does NOT create an Expense — that is the manual-classify step.
   */
  async confirmPayment(
    documentId: number,
    paidByClaimant: boolean,
  ): Promise<void> {
    const doc = await this.db
      .selectFrom('document')
      .select('id')
      .where('id', '=', documentId)
      .executeTakeFirst();
    if (!doc) {
      throw new NotFoundException(`Document ${documentId} not found`);
    }

    if (!paidByClaimant) {
      await this.db
        .updateTable('document')
        .set({ claimant_id: null })
        .where('id', '=', documentId)
        .execute();
    }
    // paidByClaimant=true: claimant_id was already set at upload time; no change needed.
  }

  /**
   * Delete a document and its owned dependents (sources, OCR/artifact rows, the
   * internal OCR conversation, and the stored files). Atomic. The SPA is the
   * operator's admin surface, so the blocks are data integrity and an
   * in-flight processing run: a document that is still evidence for an
   * expense is refused (409) — detach/reverse the expense first — and a
   * delete racing an in-flight intake run is refused (409) via the
   * per-document exclusion (issue #248), so it cannot interleave with the
   * workflow's finding creation and status transitions (issue #407). Real
   * user threads (Telegram/email) are UNLINKED, not deleted. Throws 404 if
   * the document does not exist.
   *
   * The delete also resolves the document's open/snoozed AuditFindings
   * ATOMICALLY with the row delete (issue #407): a finding must never outlive
   * its document — an orphaned needs_triage item leaves a dead link in the
   * operator queue that 404s on open. Already-resolved findings keep their
   * original transition audit (the `status IN ('open','snoozed')` guard
   * matches only live findings).
   */
  async deleteDocument(id: number): Promise<void> {
    // An operator delete must not queue behind a minutes-long OCR run, and
    // must not interleave with one either: hold the document's exclusion for
    // the whole transaction so the intake workflow (which holds the same
    // exclusion for its route/status transitions) can never leave a finding
    // behind on a document this delete is about to remove.
    return this.tryRunExclusive(
      id,
      () => this.deleteDocumentTxn(id),
      () =>
        new ConflictException(
          `Document ${id} is currently being processed — retry the delete once processing completes`,
        ),
    );
  }

  private async deleteDocumentTxn(id: number): Promise<void> {
    const filePaths = await this.db.transaction().execute(async (trx) => {
      const doc = await trx
        .selectFrom('document')
        .select(['id', 'storage_path', 'preview_path', 'hash', 'mime_type'])
        .where('id', '=', id)
        .executeTakeFirst();
      if (!doc) throw new NotFoundException(`Document ${id} not found`);

      const expense = await trx
        .selectFrom('expense')
        .select(['id', 'status'])
        .where('document_id', '=', id)
        .executeTakeFirst();
      if (
        expense &&
        (expense.status === 'posted' || expense.status === 'reversed')
      ) {
        throw new ConflictException(
          `Document ${id} is evidence for expense #${expense.id} (${expense.status}) — reverse the expense before deleting`,
        );
      }

      // Every sales-invoice presentation revision is evidence, including the
      // ORIGINAL source and every superseded rendition (issue #429). A
      // superseded PDF is never deletable merely because it is no longer
      // current: history must keep pointing at immutable bytes.
      const rendition = await trx
        .selectFrom('sales_invoice_presentation_revision')
        .select(['sales_invoice_id', 'revision_number'])
        .where('document_id', '=', id)
        .orderBy('id', 'asc')
        .executeTakeFirst();
      if (rendition) {
        throw new ConflictException(
          `Document ${id} is revision ${rendition.revision_number} of sales invoice ` +
            `#${rendition.sales_invoice_id}'s customer-facing PDF — presentation ` +
            `history is immutable, so the document cannot be deleted.`,
        );
      }

      // The SPA is the operator's admin surface — a document can always be
      // deleted. The intake/OCR pipeline creates an INTERNAL conversation per
      // document (channel 'api', thread_key 'ocr:<id>') just to hold the OCR
      // artifact — that is part of the document and is cascade-deleted with it.
      // A REAL user thread (Telegram/email) is merely UNLINKED (its messages and
      // history are preserved); only the document↔thread attachment is removed.
      const links = await trx
        .selectFrom('conversation_document as cd')
        .innerJoin('conversation as c', 'c.id', 'cd.conversation_id')
        .select(['c.id as conversation_id', 'c.channel'])
        .where('cd.document_id', '=', id)
        .execute();
      const ocrConvIds = links
        .filter((l) => l.channel === 'api')
        .map((l) => l.conversation_id);

      const artifacts = await trx
        .selectFrom('artifact')
        .select('storage_path')
        .where((eb) =>
          eb.or([
            eb('document_id', '=', id),
            ...(ocrConvIds.length
              ? [eb('conversation_id', 'in', ocrConvIds)]
              : []),
          ]),
        )
        .execute();
      const paths = [
        doc.storage_path,
        doc.preview_path,
        // lg preview is never DB-tracked (storage existence is its own
        // cache) but its path is deterministic from the document's hash, so
        // it can always be listed for cleanup — DocumentStorageService.
        // deleteFile swallows ENOENT when it was never rendered.
        `${doc.id}/previews/${doc.hash}@lg.png`,
        // Include legacy and current revisions after lazy PDF regeneration.
        `${doc.id}/previews/${doc.hash}.png`,
        `${doc.id}/${previewFilename(doc, 'thumb')}`,
        `${doc.id}/${previewFilename(doc, 'lg')}`,
        ...artifacts.map((a) => a.storage_path),
      ].filter((p): p is string => p !== null);

      // Delete in FK-safe order: artifacts/messages/business-object links first,
      // then the document↔conversation links, the internal conversation, the
      // document's sources, and finally the document.
      await trx
        .deleteFrom('artifact')
        .where((eb) =>
          eb.or([
            eb('document_id', '=', id),
            ...(ocrConvIds.length
              ? [eb('conversation_id', 'in', ocrConvIds)]
              : []),
          ]),
        )
        .execute();
      if (ocrConvIds.length) {
        await trx
          .deleteFrom('message')
          .where('conversation_id', 'in', ocrConvIds)
          .execute();
        await trx
          .deleteFrom('conversation_business_object')
          .where('conversation_id', 'in', ocrConvIds)
          .execute();
      }
      await trx
        .deleteFrom('conversation_document')
        .where('document_id', '=', id)
        .execute();
      if (ocrConvIds.length) {
        await trx
          .deleteFrom('conversation')
          .where('id', 'in', ocrConvIds)
          .execute();
      }
      await trx
        .deleteFrom('document_source')
        .where('document_id', '=', id)
        .execute();
      // Resolve the document's live findings atomically WITH the delete,
      // BEFORE the document row goes away, so a mid-transaction failure
      // rolls the resolution back with everything else. This is a lifecycle
      // transition per FINDING_TRANSITIONS (open|snoozed -> resolved), recorded
      // through the transition audit columns rather than a blind UPDATE.
      const now = Math.floor(Date.now() / 1000);
      await trx
        .updateTable('audit_finding')
        .set({
          status: 'resolved',
          resolved_at: now,
          transitioned_by: 'system',
          transition_reason: DOCUMENT_DELETED_FINDING_REASON,
        })
        .where('referenced_object_type', '=', 'document')
        .where('referenced_object_id', '=', id)
        .where('status', 'in', ['open', 'snoozed'])
        .execute();
      await trx.deleteFrom('document').where('id', '=', id).execute();
      return paths;
    });

    // Best-effort file cleanup once the rows are committed.
    for (const p of filePaths) {
      await this.storage.deleteFile(p);
    }
  }

  async hydrate(document: Document): Promise<DocumentWithSources> {
    const sources = await this.db
      .selectFrom('document_source')
      .selectAll()
      .where('document_id', '=', document.id)
      .execute();

    return {
      ...document,
      sources: sources.map((s) => this.mapSourceRow(s)),
    };
  }

  private mapDocumentRow(row: {
    id: number;
    hash: string;
    filename: string;
    mime_type: string;
    size_bytes: number;
    storage_path: string | null;
    status: string;
    processing_since: number | null;
    created_at: number;
    claimant_id?: number | null;
    preview_path?: string | null;
  }): Document {
    return {
      id: row.id,
      hash: row.hash,
      filename: row.filename,
      mime_type: row.mime_type,
      size_bytes: row.size_bytes,
      storage_path: row.storage_path,
      status: this.validateDocumentStatus(row.status),
      processing_since: row.processing_since,
      created_at: row.created_at,
      claimant_id: row.claimant_id ?? null,
      preview_path: row.preview_path ?? null,
    };
  }

  private mapSourceRow(row: {
    id: number;
    document_id: number;
    channel: string;
    source_identifier: string | null;
    received_at: number;
    captured_at: number | null;
    precheck_json: string | null;
  }): DocumentSource {
    return {
      id: row.id,
      document_id: row.document_id,
      channel: this.validateChannel(row.channel),
      source_identifier: row.source_identifier,
      received_at: row.received_at,
      captured_at: row.captured_at,
      precheck_json: row.precheck_json,
    };
  }

  private validateDocumentStatus(status: string): DocumentStatus {
    if (
      status === 'pending' ||
      status === 'triaged' ||
      status === 'needs_triage' ||
      status === 'processed' ||
      status === 'error'
    ) {
      return status;
    }
    throw new Error(`Invalid document status: ${status}`);
  }

  private validateChannel(channel: string): Channel {
    if (
      channel === 'upload' ||
      channel === 'telegram' ||
      channel === 'email' ||
      channel === 'drive' ||
      channel === 'ios_photo_library' ||
      channel === 'email_sync' ||
      channel === 'email_push'
    ) {
      return channel;
    }
    throw new Error(`Invalid channel: ${channel}`);
  }

  private validateExpenseStatus(status: string): ExpenseStatus {
    if (
      status === 'draft' ||
      status === 'pending' ||
      status === 'posted' ||
      status === 'reversed'
    ) {
      return status;
    }
    throw new Error(`Invalid expense status: ${status}`);
  }
}
