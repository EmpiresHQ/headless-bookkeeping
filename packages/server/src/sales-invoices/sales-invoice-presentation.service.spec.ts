import { Kysely, SqliteDialect } from 'kysely';
import { Migrator } from 'kysely/migration';
import SqliteDb from 'better-sqlite3';
import { Database } from '../database/types';
import { migrations } from '../database/migrations';
import { DocumentStorageService } from '../documents/document-storage.service';
import { DocumentsService } from '../documents/documents.service';
import { SalesInvoicePresentationService } from './sales-invoice-presentation.service';

describe('SalesInvoicePresentationService — storage rollback (issue #429)', () => {
  let db: Kysely<Database>;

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
  });

  afterEach(async () => db.destroy());

  /** Writes bytes, THEN throws — the partial-write case, not a pre-write throw. */
  class PartialWriteStorage {
    readonly files = new Map<string, Buffer>();

    pathFor(id: number, filename: string): string {
      return `${id}/${filename}`;
    }

    async saveFile(
      id: number,
      filename: string,
      buffer: Buffer,
    ): Promise<string> {
      const path = this.pathFor(id, filename);
      this.files.set(path, buffer);
      throw new Error('disk full after partial write');
    }

    async deleteFile(storagePath: string): Promise<void> {
      this.files.delete(storagePath);
    }
  }

  it('removes partial bytes and leaves no document/revision when a write fails', async () => {
    const now = Math.floor(Date.now() / 1000);
    const invoice = await db
      .insertInto('sales_invoice')
      .values({
        invoice_number: 'INV-ROLLBACK-1',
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
        document_id: null,
        supply_type: null,
        created_at: now,
        updated_at: now,
      })
      .returning('id')
      .executeTakeFirstOrThrow();

    const storage = new PartialWriteStorage();
    const documents = {
      tryRunExclusive<T>(_id: number, fn: () => Promise<T>): Promise<T> {
        return fn();
      },
    } as unknown as DocumentsService;
    const service = new SalesInvoicePresentationService(
      db,
      storage as unknown as DocumentStorageService,
      documents,
    );

    await expect(
      service.uploadRevision(invoice.id, {
        buffer: Buffer.from('%PDF-1.4 partial write test\n%%EOF\n', 'latin1'),
        filename: 'invoice-revised.pdf',
        mimeType: 'application/pdf',
        expected_revision_id: null,
        expected_document_id: null,
        idempotency_key: 'partial-write',
        reason: 'template restore',
      }),
    ).rejects.toThrow(/disk full after partial write/);

    expect(await db.selectFrom('document').select('id').execute()).toEqual([]);
    expect(
      await db
        .selectFrom('sales_invoice_presentation_revision')
        .select('id')
        .execute(),
    ).toEqual([]);
    const row = await db
      .selectFrom('sales_invoice')
      .select(['current_presentation_revision_id'])
      .where('id', '=', invoice.id)
      .executeTakeFirstOrThrow();
    expect(row.current_presentation_revision_id).toBeNull();
    // The partially written file was removed too.
    expect(storage.files.size).toBe(0);
  });
});
