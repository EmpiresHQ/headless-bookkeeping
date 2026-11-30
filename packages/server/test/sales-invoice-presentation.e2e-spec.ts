import { FX_RATE_SOURCE } from '../src/fx/fx-rate.types';
import { expectDbRefusal } from './expect-db-refusal';
import { ECB_FIXTURE_RATES, FixtureFxRateSource } from './fx-fixtures';
import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, INestApplication } from '@nestjs/common';
import { Kysely, SqliteDialect } from 'kysely';
import { Migrator } from 'kysely/migration';
import { KYSELY_MODULE_CONNECTION_TOKEN } from 'nestjs-kysely';
import SqliteDb from 'better-sqlite3';
import { Database } from '../src/database/types';
import { migrations } from '../src/database/migrations';
import {
  DOCUMENT_STORAGE_ROOT,
  DocumentStorageService,
} from '../src/documents/document-storage.service';
import { AppModule } from '../src/app.module';
import { MastraService } from '../src/ai/mastra.service';
import { fauxMastraService } from './faux-mastra.service';
import { CategoryService } from '../src/categories/category.service';
import { ZodValidationPipe } from '../src/common/pipes/zod-validation.pipe';
import { buildOpenApiDocument } from '../src/swagger';
import request from 'supertest';
import { App } from 'supertest/types';
import { createHash } from 'crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { dirname, join } from 'path';
import { tmpdir } from 'os';

/**
 * Issue #429 — audited PDF revisions on posted sales invoices, plus the strict
 * correction boundary that refuses metadata/cosmetic/no-op requests.
 *
 * Everything runs over HTTP against real migrated SQLite: transaction
 * boundaries, CAS, idempotent replay, document claims and the append-only
 * triggers are the same code paths production uses.
 */
describe('Sales-invoice presentation revisions (issue #429) E2E', () => {
  let app: INestApplication<App>;
  let db: Kysely<Database>;
  let root: string;
  const token = 'test-token-presentation-429';
  const auth = { Authorization: `Bearer ${token}` };

  beforeEach(async () => {
    const rawDb = new SqliteDb(':memory:');
    rawDb.pragma('foreign_keys = ON');
    db = new Kysely<Database>({
      dialect: new SqliteDialect({ database: rawDb }),
    });
    const migrator = new Migrator({
      db,
      provider: { getMigrations: () => Promise.resolve(migrations) },
    });
    const { error } = await migrator.migrateToLatest();
    if (error)
      throw error instanceof Error ? error : new Error('Migration failed');

    root = mkdtempSync(join(tmpdir(), 'presentation-e2e-'));
    const module: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(KYSELY_MODULE_CONNECTION_TOKEN())
      .useValue(db)
      .overrideProvider(DOCUMENT_STORAGE_ROOT)
      .useValue(root)
      .overrideProvider(DocumentStorageService)
      .useValue(new DocumentStorageService(root))
      .overrideProvider(MastraService)
      .useValue(fauxMastraService)
      .overrideProvider(CategoryService)
      .useValue({
        list: () => Promise.resolve([]),
        isValid: (c: string) => Promise.resolve(c !== 'bogus'),
        assertValid: (c: string) =>
          c === 'bogus'
            ? Promise.reject(new BadRequestException(`Unknown category '${c}'`))
            : Promise.resolve(),
      })
      .overrideProvider(FX_RATE_SOURCE)
      .useValue(new FixtureFxRateSource(ECB_FIXTURE_RATES))
      .compile();

    app = module.createNestApplication();
    app.useGlobalPipes(new ZodValidationPipe());
    await app.init();

    await db
      .insertInto('api_token')
      .values({
        token_hash: createHash('sha256').update(token).digest('hex'),
        label: 'e2e-presentation',
      })
      .execute();

    await http()
      .put('/api/policy-config')
      .set(auth)
      .send({ auto_post_enabled: true })
      .expect(200);
  });

  afterEach(async () => {
    await app.close();
    await db.destroy();
    rmSync(root, { recursive: true, force: true });
  });

  const http = () => request(app.getHttpServer());

  function pdf(label: string): Buffer {
    return Buffer.from(`%PDF-1.4\n% ${label}\n%%EOF\n`, 'latin1');
  }

  async function seedDocument(
    label: string,
    status = 'processed',
    overrides: Partial<{
      mime_type: string;
      claimant_id: number | null;
      processing_since: number | null;
    }> = {},
  ): Promise<{ id: number; bytes: Buffer; storagePath: string }> {
    const bytes = pdf(label);
    const hash = createHash('sha256').update(bytes).digest('hex');
    const now = Math.floor(Date.now() / 1000);
    const row = await db
      .insertInto('document')
      .values({
        hash,
        filename: `${label}.pdf`,
        mime_type: overrides.mime_type ?? 'application/pdf',
        size_bytes: bytes.length,
        storage_path: null,
        status,
        created_at: now,
        claimant_id: overrides.claimant_id ?? null,
        processing_since: overrides.processing_since ?? null,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const storagePath = `${row.id}/${label}.pdf`;
    mkdirSync(dirname(join(root, storagePath)), { recursive: true });
    writeFileSync(join(root, storagePath), bytes);
    await db
      .updateTable('document')
      .set({ storage_path: storagePath })
      .where('id', '=', row.id)
      .execute();
    await db
      .insertInto('document_source')
      .values({
        document_id: row.id,
        channel: 'upload',
        source_identifier: null,
        received_at: now,
        captured_at: null,
        precheck_json: null,
      })
      .execute();
    return { id: row.id, bytes, storagePath };
  }

  async function createInvoice(
    invoiceNumber: string,
    documentId: number | null = null,
  ): Promise<number> {
    const res = await http()
      .post('/api/sales-invoices')
      .set(auth)
      .send({
        invoice_number: invoiceNumber,
        customer_id: null,
        gross_amount: 12400,
        vat_amount: 2400,
        currency: 'EUR',
        tax_point_date: '2026-06-09',
        ...(documentId !== null ? { document_id: documentId } : {}),
      })
      .expect(201);
    return res.body.id;
  }

  async function postInvoice(id: number): Promise<void> {
    const res = await http()
      .post(`/api/sales-invoices/${id}/post`)
      .set(auth)
      .send({})
      .expect(201);
    expect(res.body.voucher?.id).toBeDefined();
  }

  async function presentation(id: number): Promise<{
    current_revision_id: number | null;
    current_document_id: number | null;
    current_document_hash: string | null;
    original_document_id: number | null;
    current: {
      revision_id: number;
      revision_number: number;
      document_id: number;
      document_hash: string;
      source: string;
      actor: string;
      reason: string;
    } | null;
    history: Array<{
      revision_id: number;
      revision_number: number;
      document_id: number;
      document_hash: string;
      source: string;
      actor: string;
      reason: string;
    }>;
    sends: Array<{
      sent_at: number;
      presentation_revision_id: number | null;
      revision_number: number | null;
      document_id: number | null;
      document_hash: string | null;
      version_known: boolean;
    }>;
  }> {
    const res = await http()
      .get(`/api/sales-invoices/${id}/presentation`)
      .set(auth)
      .expect(200);
    return res.body;
  }

  async function invoice(id: number): Promise<Record<string, unknown>> {
    const res = await http().get('/api/sales-invoices').set(auth).expect(200);
    return res.body.invoices.find((row: { id: number }) => row.id === id);
  }

  async function ledgerSnapshot() {
    return {
      vouchers: await db
        .selectFrom('voucher')
        .selectAll()
        .orderBy('id', 'asc')
        .execute(),
      lines: await db
        .selectFrom('voucher_line')
        .selectAll()
        .orderBy('id', 'asc')
        .execute(),
      matches: await db
        .selectFrom('reconciliation_match')
        .selectAll()
        .orderBy('id', 'asc')
        .execute(),
    };
  }

  function uploadRevision(
    invoiceId: number,
    opts: {
      expectedRevisionId: number | null;
      expectedDocumentId: number | null;
      idempotencyKey: string;
      reason?: string;
      bytes?: Buffer;
      filename?: string;
    },
  ) {
    const body = http()
      .post(`/api/sales-invoices/${invoiceId}/presentation/upload`)
      .set(auth)
      .field(
        'expected_revision_id',
        opts.expectedRevisionId === null ? '' : String(opts.expectedRevisionId),
      )
      .field(
        'expected_document_id',
        opts.expectedDocumentId === null ? '' : String(opts.expectedDocumentId),
      )
      .field('idempotency_key', opts.idempotencyKey)
      .field('reason', opts.reason ?? 'Restore invoice template');
    return body.attach(
      'file',
      opts.bytes ?? pdf(`revised-${opts.idempotencyKey}`),
      opts.filename ?? 'revised.pdf',
    );
  }

  it('revises a posted invoice without touching vouchers, status, VAT or the original source', async () => {
    const original = await seedDocument('original');
    const id = await createInvoice('INV-PRES-1', original.id);
    await postInvoice(id);

    const beforeInvoice = await invoice(id);
    const beforeLedger = await ledgerSnapshot();
    const beforePresentation = await presentation(id);
    expect(beforePresentation.current?.revision_number).toBe(1);
    expect(beforePresentation.current?.document_id).toBe(original.id);
    expect(beforePresentation.current?.source).toBe('original');

    // Send the ORIGINAL first: its version must survive the coming revision.
    await http().post(`/api/sales-invoices/${id}/send`).set(auth).expect(201);
    const afterSend = await presentation(id);
    const afterSendInvoice = await invoice(id);
    expect(afterSend.sends).toHaveLength(1);
    expect(afterSend.sends[0].presentation_revision_id).toBe(
      beforePresentation.current_revision_id,
    );
    expect(afterSend.sends[0].revision_number).toBe(1);

    const revised = pdf('revised customer template');
    const upload = await uploadRevision(id, {
      expectedRevisionId: beforePresentation.current_revision_id,
      expectedDocumentId: original.id,
      idempotencyKey: 'rev-1',
      bytes: revised,
      reason: 'Combine descriptions and restore template',
    }).expect(201);

    expect(upload.body.outcome).toBe('revised');
    expect(upload.body.revision.revision_number).toBe(2);
    expect(upload.body.revision.document_id).not.toBe(original.id);
    expect(upload.body.revision.actor).toMatch(
      /^api-token:\d+:e2e-presentation$/,
    );
    expect(upload.body.revision.reason).toBe(
      'Combine descriptions and restore template',
    );

    // No financial/lifecycle mutation.
    const afterLedger = await ledgerSnapshot();
    expect(afterLedger).toEqual(beforeLedger);
    const afterInvoice = await invoice(id);
    expect(afterInvoice.status).toBe(beforeInvoice.status);
    expect(afterInvoice.voucher_id).toBe(beforeInvoice.voucher_id);
    expect(afterInvoice.gross_amount).toBe(beforeInvoice.gross_amount);
    expect(afterInvoice.vat_amount).toBe(beforeInvoice.vat_amount);
    expect(afterInvoice.document_id).toBe(original.id);
    expect(afterInvoice.sent_at).toBe(afterSendInvoice.sent_at);
    expect(afterInvoice.current_document_id).toBe(
      upload.body.revision.document_id,
    );
    expect(afterInvoice.current_document_hash).toBe(
      upload.body.revision.document_hash,
    );

    // History/current and sent-version history.
    const after = await presentation(id);
    expect(after.history.map((r) => r.revision_number)).toEqual([1, 2]);
    expect(after.history[0].document_id).toBe(original.id);
    expect(after.history[0].document_hash).toBe(
      beforePresentation.current_document_hash,
    );
    expect(after.current?.revision_number).toBe(2);
    expect(after.sends).toHaveLength(1);
    expect(after.sends[0].presentation_revision_id).toBe(
      beforePresentation.current_revision_id,
    );
    expect(after.sends[0].version_known).toBe(true);

    // The uploaded bytes became a PROCESSED document, never intake work.
    const uploadedDoc = await db
      .selectFrom('document')
      .selectAll()
      .where('id', '=', upload.body.revision.document_id)
      .executeTakeFirstOrThrow();
    expect(uploadedDoc.status).toBe('processed');
    expect(uploadedDoc.processing_since).toBeNull();

    // Current download is the revised PDF; the original bytes are untouched.
    const currentFile = await http()
      .get(`/api/sales-invoices/${id}/file`)
      .set(auth)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(currentFile.body).toEqual(revised);
    // The original bytes were never overwritten: read them directly from the
    // storage root the seed wrote to.
    expect(readFileSync(join(root, original.storagePath))).toEqual(
      original.bytes,
    );

    // Both original and superseded renditions are protected from deletion.
    await http().delete(`/api/documents/${original.id}`).set(auth).expect(409);
    await http()
      .delete(`/api/documents/${upload.body.revision.document_id}`)
      .set(auth)
      .expect(409);
  });

  it('replays an identical retry deterministically and rejects stale CAS without writes', async () => {
    const original = await seedDocument('original-replay');
    const id = await createInvoice('INV-PRES-2', original.id);
    const p1 = await presentation(id);

    const first = await uploadRevision(id, {
      expectedRevisionId: p1.current_revision_id,
      expectedDocumentId: original.id,
      idempotencyKey: 'retry-key',
      bytes: pdf('retry-revision'),
    }).expect(201);
    const p2 = await presentation(id);

    const documentsBefore = await db
      .selectFrom('document')
      .select('id')
      .execute();
    const revisionsBefore = await db
      .selectFrom('sales_invoice_presentation_revision')
      .select('id')
      .execute();

    const replay = await uploadRevision(id, {
      expectedRevisionId: p1.current_revision_id,
      expectedDocumentId: original.id,
      idempotencyKey: 'retry-key',
      bytes: pdf('retry-revision'),
    }).expect(201);
    expect(replay.body.outcome).toBe('replayed');
    expect(replay.body.revision.revision_id).toBe(
      first.body.revision.revision_id,
    );
    expect(replay.body.presentation.current_revision_id).toBe(
      p2.current_revision_id,
    );
    expect(await db.selectFrom('document').select('id').execute()).toEqual(
      documentsBefore,
    );
    expect(
      await db
        .selectFrom('sales_invoice_presentation_revision')
        .select('id')
        .execute(),
    ).toEqual(revisionsBefore);

    // Same key with different bytes is a conflict, not a silent second revision.
    await uploadRevision(id, {
      expectedRevisionId: p2.current_revision_id,
      expectedDocumentId: p2.current_document_id,
      idempotencyKey: 'retry-key',
      bytes: pdf('different-bytes'),
    }).expect(409);

    // Stale CAS: expected the old original after revision 2 exists.
    await uploadRevision(id, {
      expectedRevisionId: p1.current_revision_id,
      expectedDocumentId: original.id,
      idempotencyKey: 'stale-key',
      bytes: pdf('stale-attempt'),
    }).expect(409);
    expect(await presentation(id)).toEqual(p2);
    expect(await db.selectFrom('document').select('id').execute()).toEqual(
      documentsBefore,
    );

    // CONCURRENT stale writers: exactly one wins, the other gets 409 and the
    // ledger/history never gains two revisions for one expected state.
    const altA = await seedDocument('concurrent-a', 'needs_triage');
    const altB = await seedDocument('concurrent-b', 'needs_triage');
    const [a, b] = await Promise.all([
      http()
        .post(`/api/sales-invoices/${id}/presentation/select`)
        .set(auth)
        .send({
          document_id: altA.id,
          expected_revision_id: p2.current_revision_id,
          expected_document_id: p2.current_document_id,
          idempotency_key: 'concurrent-a',
          reason: 'concurrent A',
        }),
      http()
        .post(`/api/sales-invoices/${id}/presentation/select`)
        .set(auth)
        .send({
          document_id: altB.id,
          expected_revision_id: p2.current_revision_id,
          expected_document_id: p2.current_document_id,
          idempotency_key: 'concurrent-b',
          reason: 'concurrent B',
        }),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    const afterConcurrent = await presentation(id);
    expect(afterConcurrent.history).toHaveLength(3);
  });

  it('selects an idle needs_triage PDF by claiming it, and no-op selection is explicit', async () => {
    const original = await seedDocument('original-select');
    const id = await createInvoice('INV-PRES-3', original.id);
    const p1 = await presentation(id);

    const uploaded = await seedDocument(
      'uploaded-needs-triage',
      'needs_triage',
    );
    const now = Math.floor(Date.now() / 1000);
    const finding = await db
      .insertInto('audit_finding')
      .values({
        finding_type: 'needs_triage',
        status: 'open',
        description: 'Which accounting event is this document?',
        referenced_object_type: 'document',
        referenced_object_id: uploaded.id,
        created_at: now,
      } as never)
      .returning('id')
      .executeTakeFirstOrThrow();

    const selected = await http()
      .post(`/api/sales-invoices/${id}/presentation/select`)
      .set(auth)
      .send({
        document_id: uploaded.id,
        expected_revision_id: p1.current_revision_id,
        expected_document_id: original.id,
        idempotency_key: 'select-triage-pdf',
        reason: 'Use the revised PDF the customer already received',
      })
      .expect(201);
    expect(selected.body.outcome).toBe('revised');
    expect(selected.body.revision.document_id).toBe(uploaded.id);

    const claimed = await db
      .selectFrom('document')
      .select(['status', 'pending_triage_result'])
      .where('id', '=', uploaded.id)
      .executeTakeFirstOrThrow();
    expect(claimed.status).toBe('processed');
    expect(claimed.pending_triage_result).toBeNull();
    const resolved = await db
      .selectFrom('audit_finding')
      .select(['status', 'transition_reason'])
      .where('id', '=', finding.id)
      .executeTakeFirstOrThrow();
    expect(resolved.status).toBe('resolved');
    expect(resolved.transition_reason).toMatch(/current PDF of sales invoice/);

    const current = selected.body.presentation.current;
    const noOp = await http()
      .post(`/api/sales-invoices/${id}/presentation/select`)
      .set(auth)
      .send({
        document_id: uploaded.id,
        expected_revision_id: current.revision_id,
        expected_document_id: current.document_id,
        idempotency_key: 'no-op-key',
        reason: 'Already current',
      })
      .expect(201);
    expect(noOp.body.outcome).toBe('unchanged');
    expect(noOp.body.revision.revision_id).toBe(current.revision_id);

    // A retry of the same no-op key stays unchanged; no idempotency row is
    // invented and no third revision appears.
    const noOpAgain = await http()
      .post(`/api/sales-invoices/${id}/presentation/select`)
      .set(auth)
      .send({
        document_id: uploaded.id,
        expected_revision_id: current.revision_id,
        expected_document_id: current.document_id,
        idempotency_key: 'no-op-key',
        reason: 'Already current',
      })
      .expect(201);
    expect(noOpAgain.body.outcome).toBe('unchanged');
    expect((await presentation(id)).history).toHaveLength(2);
  });

  it('refuses reuse of a rendition by expenses, new invoices and attachment', async () => {
    const original = await seedDocument('reuse-original');
    const id = await createInvoice('INV-PRES-4', original.id);
    const p1 = await presentation(id);
    const upload = await uploadRevision(id, {
      expectedRevisionId: p1.current_revision_id,
      expectedDocumentId: original.id,
      idempotencyKey: 'reuse-revision',
      bytes: pdf('reuse-revision'),
    }).expect(201);
    const renditionDocId = upload.body.revision.document_id;
    const claimed = await db
      .selectFrom('document')
      .select('status')
      .where('id', '=', renditionDocId)
      .executeTakeFirstOrThrow();
    expect(claimed.status).toBe('processed');

    await http()
      .post('/api/expenses')
      .set(auth)
      .send({
        document_id: renditionDocId,
        category: 'software',
        gross_amount: 1000,
        vat_amount: 0,
        currency: 'EUR',
        tax_point_date: '2026-06-09',
      })
      .expect(409);

    await http()
      .post('/api/sales-invoices')
      .set(auth)
      .send({
        invoice_number: 'INV-REUSE-RENDITION',
        document_id: renditionDocId,
        gross_amount: 1000,
        vat_amount: 0,
        currency: 'EUR',
        tax_point_date: '2026-06-09',
      })
      .expect(409);

    await http()
      .post(`/api/expenses/999/attach-document`)
      .set(auth)
      .send({ document_id: renditionDocId })
      .expect(404);
    const candidateIds = await db
      .selectFrom('document')
      .select('id')
      .where('id', '=', renditionDocId)
      .execute();
    expect(candidateIds).toHaveLength(1);
  });

  it('preserves sent history on draft deletion refusal and deletes only unsent drafts', async () => {
    const sentDoc = await seedDocument('draft-sent');
    const sentId = await createInvoice('INV-PRES-DRAFT-SENT', sentDoc.id);
    await http()
      .post(`/api/sales-invoices/${sentId}/send`)
      .set(auth)
      .expect(201);
    const sentPresentation = await presentation(sentId);
    expect(sentPresentation.sends).toHaveLength(1);

    await http().delete(`/api/sales-invoices/${sentId}`).set(auth).expect(409);
    expect(await presentation(sentId)).toEqual(sentPresentation);

    // Database triggers enforce the same rule even if a future service path
    // forgets the guard.
    await expectDbRefusal(
      () =>
        db
          .deleteFrom('sales_invoice_send_event')
          .where('sales_invoice_id', '=', sentId)
          .execute(),
      /append-only/i,
    );

    const unsentDoc = await seedDocument('draft-unsent');
    const unsentId = await createInvoice('INV-PRES-DRAFT-UNSENT', unsentDoc.id);
    await http()
      .delete(`/api/sales-invoices/${unsentId}`)
      .set(auth)
      .expect(200);
    expect(
      await db
        .selectFrom('sales_invoice_presentation_revision')
        .select('id')
        .where('sales_invoice_id', '=', unsentId)
        .execute(),
    ).toHaveLength(0);

    // The document itself survives (revision rows are the link, not the bytes).
    expect(readFileSync(join(root, unsentDoc.storagePath))).toEqual(
      unsentDoc.bytes,
    );
  });

  it('rejects malformed metadata/cosmetic/no-op corrections before any ledger mutation', async () => {
    const original = await seedDocument('correction-boundary');
    const id = await createInvoice('INV-PRES-CORRECT', original.id);
    await postInvoice(id);
    const before = await invoice(id);
    const ledgerBefore = await ledgerSnapshot();

    await http()
      .post(`/api/sales-invoices/${id}/correct`)
      .set(auth)
      .send({
        kind: 'metadata',
        reason: 'Replace the customer-facing PDF only',
        patch: { document_id: original.id },
      })
      .expect(400);
    await http()
      .post(`/api/sales-invoices/${id}/correct`)
      .set(auth)
      .send({ kind: 'cosmetic', reason: 'typo' })
      .expect(400);
    await http()
      .post(`/api/sales-invoices/${id}/correct`)
      .set(auth)
      .send({
        kind: 'financial',
        reason: 'unknown field',
        patch: { gross_amount: 9999, document_id: original.id },
      })
      .expect(400);
    await http()
      .post(`/api/sales-invoices/${id}/correct`)
      .set(auth)
      .send({
        kind: 'financial',
        reason: 'no patch',
      })
      .expect(400);
    await http()
      .post(`/api/sales-invoices/${id}/correct`)
      .set(auth)
      .send({
        kind: 'financial',
        reason: 'equal values are not a correction',
        patch: {
          gross_amount: before.gross_amount,
          vat_amount: before.vat_amount,
        },
      })
      .expect(400);

    expect(await invoice(id)).toEqual(before);
    expect(await ledgerSnapshot()).toEqual(ledgerBefore);

    // A legitimate financial correction still works and leaves the corrected
    // receivable live (the object is terminal `reversed`, per ADR-0006).
    const corrected = await http()
      .post(`/api/sales-invoices/${id}/correct`)
      .set(auth)
      .send({
        kind: 'financial',
        reason: 'Wrong gross amount',
        patch: { gross_amount: 15000, vat_amount: 3000 },
      })
      .expect(201);
    expect(corrected.body.outcome).toBe('posted_reversal_and_correction');
    const afterCorrection = await invoice(id);
    expect(afterCorrection.status).toBe('reversed');
    expect(afterCorrection.voucher_id).toBe(corrected.body.correctedVoucherId);
    expect(afterCorrection.gross_amount).toBe(15000);

    // Prove the corrected receivable is LIVE through the open-item projection,
    // not just by voucher id: the corrected voucher is the collectible item at
    // the restated gross, and the control accounts still tie.
    const openItems = await http()
      .get('/api/bank-statements/open-items')
      .set(auth)
      .expect(200);
    const liveItem = openItems.body.items.find(
      (item: { voucherId: number }) =>
        item.voucherId === corrected.body.correctedVoucherId,
    );
    expect(liveItem).toMatchObject({
      objectType: 'sales_invoice',
      objectId: id,
      remaining: 15000,
      surplus: 0,
      cancelled: false,
    });
    expect(openItems.body.totals.unexplained).toBe(0);

    // A terminal corrected invoice still supports presentation-only revision,
    // with NO further voucher or financial delta.
    const ledgerAfterCorrection = await ledgerSnapshot();
    const presentationAfterCorrection = await presentation(id);
    await uploadRevision(id, {
      expectedRevisionId: presentationAfterCorrection.current_revision_id,
      expectedDocumentId: presentationAfterCorrection.current_document_id,
      idempotencyKey: 'corrected-invoice-pdf',
      bytes: pdf('corrected-invoice-final'),
      reason: 'Final customer PDF, accounting unchanged',
    }).expect(201);
    expect(await ledgerSnapshot()).toEqual(ledgerAfterCorrection);
    const afterRevision = await invoice(id);
    expect(afterRevision.status).toBe('reversed');
    expect(afterRevision.voucher_id).toBe(afterCorrection.voucher_id);
    expect(afterRevision.gross_amount).toBe(15000);
    const openItemsAgain = await http()
      .get('/api/bank-statements/open-items')
      .set(auth)
      .expect(200);
    expect(
      openItemsAgain.body.items.find(
        (item: { voucherId: number }) =>
          item.voucherId === corrected.body.correctedVoucherId,
      ),
    ).toMatchObject({ remaining: 15000, cancelled: false });
    expect(openItemsAgain.body.totals.unexplained).toBe(0);
  });

  it('permits a presentation revision while the invoice period is locked', async () => {
    const original = await seedDocument('locked-original');
    const id = await createInvoice('INV-PRES-LOCKED', original.id);
    await postInvoice(id);

    const now = Math.floor(Date.now() / 1000);
    await db
      .insertInto('reporting_period')
      .values({
        name: '2026-06',
        start_date: '2026-06-01',
        end_date: '2026-06-30',
        status: 'locked',
        filed_at: now,
        vat_report_snapshot_id: null,
        created_at: now,
      } as never)
      .execute();

    const before = await invoice(id);
    const ledgerBefore = await ledgerSnapshot();
    const p = await presentation(id);
    const result = await uploadRevision(id, {
      expectedRevisionId: p.current_revision_id,
      expectedDocumentId: original.id,
      idempotencyKey: 'locked-period-revision',
      bytes: pdf('locked-period-revision'),
      reason: 'Restore template only; period stays filed',
    }).expect(201);
    expect(result.body.outcome).toBe('revised');

    const after = await invoice(id);
    expect(after).toMatchObject({
      status: before.status,
      voucher_id: before.voucher_id,
      gross_amount: before.gross_amount,
      vat_amount: before.vat_amount,
      currency: before.currency,
      tax_point_date: before.tax_point_date,
      document_id: before.document_id,
      sent_at: before.sent_at,
      current_document_id: result.body.revision.document_id,
    });
    expect(await ledgerSnapshot()).toEqual(ledgerBefore);
    const period = await db
      .selectFrom('reporting_period')
      .select(['status', 'vat_report_snapshot_id'])
      .where('name', '=', '2026-06')
      .executeTakeFirstOrThrow();
    expect(period).toEqual({ status: 'locked', vat_report_snapshot_id: null });
  });

  it('refuses invalid, claimant, processing, foreign and absent documents', async () => {
    const original = await seedDocument('refusal-original');
    const id = await createInvoice('INV-PRES-REFUSALS', original.id);
    const p = await presentation(id);

    const now = Math.floor(Date.now() / 1000);
    const claimant = await db
      .insertInto('entity')
      .values({
        role: 'employee',
        country: 'EE',
        name: 'Claimant 429',
        goods_vs_services: null,
        tax_status: null,
        created_at: now,
        updated_at: now,
      } as never)
      .returning('id')
      .executeTakeFirstOrThrow();
    const claimantDoc = await seedDocument('claimant-rendition', 'processed', {
      claimant_id: claimant.id,
    });
    await http()
      .post(`/api/sales-invoices/${id}/presentation/select`)
      .set(auth)
      .send({
        document_id: claimantDoc.id,
        expected_revision_id: p.current_revision_id,
        expected_document_id: original.id,
        idempotency_key: 'claimant-doc',
        reason: 'claimant',
      })
      .expect(409);

    const processingDoc = await seedDocument(
      'processing-rendition',
      'pending',
      {
        processing_since: now,
      },
    );
    await http()
      .post(`/api/sales-invoices/${id}/presentation/select`)
      .set(auth)
      .send({
        document_id: processingDoc.id,
        expected_revision_id: p.current_revision_id,
        expected_document_id: original.id,
        idempotency_key: 'processing-doc',
        reason: 'processing',
      })
      .expect(409);

    // A mislabelled application/pdf whose STORED BYTES are not a PDF must also
    // be rejected: MIME alone is not evidence.
    const fakePdf = await seedDocument('fake-pdf-bytes', 'processed');
    await db
      .updateTable('document')
      .set({ hash: 'f'.repeat(64) })
      .where('id', '=', fakePdf.id)
      .execute();
    writeFileSync(
      join(root, fakePdf.storagePath),
      Buffer.from('not really a PDF'),
    );
    await http()
      .post(`/api/sales-invoices/${id}/presentation/select`)
      .set(auth)
      .send({
        document_id: fakePdf.id,
        expected_revision_id: p.current_revision_id,
        expected_document_id: original.id,
        idempotency_key: 'fake-pdf-bytes',
        reason: 'fake pdf bytes',
      })
      .expect(400);

    const nonPdf = await seedDocument('not-a-pdf', 'processed', {
      mime_type: 'text/plain',
    });
    await http()
      .post(`/api/sales-invoices/${id}/presentation/select`)
      .set(auth)
      .send({
        document_id: nonPdf.id,
        expected_revision_id: p.current_revision_id,
        expected_document_id: original.id,
        idempotency_key: 'non-pdf-doc',
        reason: 'not a pdf',
      })
      .expect(400);

    const foreignExpenseDoc = await seedDocument('foreign-expense');
    await db
      .insertInto('expense')
      .values({
        document_id: foreignExpenseDoc.id,
        supplier_id: null,
        category: 'software',
        gross_amount: 1000,
        vat_amount: 0,
        currency: 'EUR',
        tax_point_date: '2026-06-09',
        status: 'draft',
        voucher_id: null,
        document_vat_marking: null,
        created_at: now,
        updated_at: now,
      })
      .execute();
    await http()
      .post(`/api/sales-invoices/${id}/presentation/select`)
      .set(auth)
      .send({
        document_id: foreignExpenseDoc.id,
        expected_revision_id: p.current_revision_id,
        expected_document_id: original.id,
        idempotency_key: 'foreign-expense',
        reason: 'foreign expense',
      })
      .expect(409);

    const otherInvoiceDoc = await seedDocument('other-invoice-source');
    await db
      .insertInto('sales_invoice')
      .values({
        invoice_number: 'INV-OTHER-SOURCE',
        customer_id: null,
        gross_amount: 1000,
        vat_amount: 0,
        currency: 'EUR',
        tax_point_date: '2026-06-09',
        due_date: null,
        status: 'draft',
        sent_at: null,
        voucher_id: null,
        document_vat_marking: null,
        document_id: otherInvoiceDoc.id,
        supply_type: null,
        created_at: now,
        updated_at: now,
      })
      .execute();
    await http()
      .post(`/api/sales-invoices/${id}/presentation/select`)
      .set(auth)
      .send({
        document_id: otherInvoiceDoc.id,
        expected_revision_id: p.current_revision_id,
        expected_document_id: original.id,
        idempotency_key: 'other-invoice',
        reason: 'other invoice source',
      })
      .expect(409);

    await http()
      .post(`/api/sales-invoices/${id}/presentation/select`)
      .set(auth)
      .send({
        document_id: 999999,
        expected_revision_id: p.current_revision_id,
        expected_document_id: original.id,
        idempotency_key: 'absent-doc',
        reason: 'absent',
      })
      .expect(404);

    const documentCountBefore = (
      await db.selectFrom('document').select('id').execute()
    ).length;
    await uploadRevision(id, {
      expectedRevisionId: p.current_revision_id,
      expectedDocumentId: original.id,
      idempotencyKey: 'non-pdf-upload',
      bytes: Buffer.from('plain text, not a PDF'),
    }).expect(400);
    expect(
      (await db.selectFrom('document').select('id').execute()).length,
    ).toBe(documentCountBefore);
    expect(await presentation(id)).toEqual(p);
  });

  it('publishes the new operations, strict request schemas and response shapes in OpenAPI', () => {
    const doc = buildOpenApiDocument(app);
    const presentationGet = doc.paths['/api/sales-invoices/{id}/presentation'];
    expect(presentationGet?.get?.responses['200']).toBeDefined();
    expect(doc.components?.schemas?.SalesInvoicePresentationDto).toBeDefined();
    expect(
      doc.components?.schemas?.PresentationRevisionResultDto,
    ).toBeDefined();
    expect(
      doc.paths['/api/sales-invoices/{id}/presentation/select']?.post
        ?.requestBody,
    ).toBeDefined();
    expect(
      doc.paths['/api/sales-invoices/{id}/presentation/upload']?.post
        ?.requestBody,
    ).toBeDefined();
    const correction = doc.paths['/api/sales-invoices/{id}/correct']?.post;
    expect(correction?.requestBody).toBeDefined();
    expect(JSON.stringify(correction?.requestBody)).toContain(
      'CorrectSalesInvoiceDto',
    );
    const correctSchema = JSON.stringify(
      doc.components?.schemas?.CorrectSalesInvoiceDto,
    );
    expect(correctSchema).toContain('kind');
    expect(correctSchema).toContain('patch');
    expect(correctSchema).toContain('creditNote');
  });
});
