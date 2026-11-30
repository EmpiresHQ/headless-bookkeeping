import { Kysely, SqliteDialect, sql } from 'kysely';
import { Migrator } from 'kysely/migration';
import SqliteDb from 'better-sqlite3';
import { Database } from '../types';
import { migrations } from './index';
import { expectDbRefusal } from '../../../test/expect-db-refusal';
import * as m091 from './091_create_sales_invoice_presentation_revision';

/**
 * Issue #429. The migration must preserve every existing invoice: its original
 * document becomes revision 1, its known sent_at becomes a send event with an
 * UNKNOWN rendition (NULL — never an invented version), and the append-only
 * guards are real database triggers, not service discipline.
 */
describe('migration 091 — sales-invoice presentation revisions', () => {
  let db: Kysely<Database>;

  beforeEach(async () => {
    db = new Kysely<Database>({
      dialect: new SqliteDialect({ database: new SqliteDb(':memory:') }),
    });
  });

  afterEach(async () => db.destroy());

  it('is registered in the migrations index', () => {
    expect(migrations['091_create_sales_invoice_presentation_revision']).toBe(
      m091,
    );
  });

  it('backfills the original revision and a known sent timestamp without inventing a version', async () => {
    const migrator = new Migrator({
      db,
      provider: { getMigrations: () => Promise.resolve(migrations) },
    });
    expect(
      (await migrator.migrateTo('090_create_bank_mapping_profile')).error,
    ).toBeUndefined();

    const now = Math.floor(Date.now() / 1000);
    const doc = await db
      .insertInto('document')
      .values({
        hash: 'a'.repeat(64),
        filename: 'original.pdf',
        mime_type: 'application/pdf',
        size_bytes: 10,
        storage_path: '1/original.pdf',
        status: 'processed',
        created_at: now,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const invoice = await db
      .insertInto('sales_invoice')
      .values({
        invoice_number: 'INV-LEGACY-1',
        customer_id: null,
        gross_amount: 12300,
        vat_amount: 2300,
        currency: 'EUR',
        tax_point_date: '2026-01-15',
        due_date: null,
        status: 'posted',
        sent_at: now - 100,
        voucher_id: null,
        document_vat_marking: null,
        document_id: doc.id,
        supply_type: null,
        created_at: now - 200,
        updated_at: now - 200,
      })
      .returning('id')
      .executeTakeFirstOrThrow();

    expect((await migrator.migrateToLatest()).error).toBeUndefined();

    const revision = await db
      .selectFrom('sales_invoice_presentation_revision')
      .selectAll()
      .where('sales_invoice_id', '=', invoice.id)
      .executeTakeFirstOrThrow();
    expect(revision).toMatchObject({
      revision_number: 1,
      document_id: doc.id,
      document_hash: 'a'.repeat(64),
      previous_revision_id: null,
      source: 'original',
      actor: 'system',
      reason: 'Original source document',
      idempotency_key: null,
      created_at: now - 200,
    });

    const current = await db
      .selectFrom('sales_invoice')
      .select('current_presentation_revision_id')
      .where('id', '=', invoice.id)
      .executeTakeFirstOrThrow();
    expect(current.current_presentation_revision_id).toBe(revision.id);

    const send = await db
      .selectFrom('sales_invoice_send_event')
      .selectAll()
      .where('sales_invoice_id', '=', invoice.id)
      .executeTakeFirstOrThrow();
    expect(send).toMatchObject({
      presentation_revision_id: null,
      sent_at: now - 100,
      actor: 'system',
    });

    // Append-only at the DB boundary (realm-independent refusal assertion).
    await expectDbRefusal(
      () =>
        db
          .updateTable('sales_invoice_presentation_revision')
          .set({ reason: 'rewritten' })
          .where('id', '=', revision.id)
          .execute(),
      /append-only/i,
    );
    await expectDbRefusal(
      () =>
        db
          .deleteFrom('sales_invoice_presentation_revision')
          .where('id', '=', revision.id)
          .execute(),
      /append-only/i,
    );
    await expectDbRefusal(
      () =>
        db
          .deleteFrom('sales_invoice_send_event')
          .where('id', '=', send.id)
          .execute(),
      /append-only/i,
    );

    // An unsent draft's history may be removed with the draft: the same delete
    // is allowed once the invoice is a plain unsent draft.
    const draft = await db
      .insertInto('sales_invoice')
      .values({
        invoice_number: 'INV-LEGACY-DRAFT',
        customer_id: null,
        gross_amount: 1000,
        vat_amount: 0,
        currency: 'EUR',
        tax_point_date: '2026-02-15',
        due_date: null,
        status: 'draft',
        sent_at: null,
        voucher_id: null,
        document_vat_marking: null,
        document_id: doc.id,
        supply_type: null,
        created_at: now,
        updated_at: now,
      } as never)
      .returning('id')
      .executeTakeFirstOrThrow();
    const draftRevision = await db
      .insertInto('sales_invoice_presentation_revision')
      .values({
        sales_invoice_id: draft.id,
        revision_number: 1,
        document_id: doc.id,
        document_hash: 'a'.repeat(64),
        previous_revision_id: null,
        source: 'original',
        actor: 'system',
        reason: 'Original source document',
        idempotency_key: null,
        request_fingerprint: null,
        created_at: now,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .updateTable('sales_invoice')
      .set({ current_presentation_revision_id: draftRevision.id })
      .where('id', '=', draft.id)
      .execute();
    await db
      .updateTable('sales_invoice')
      .set({ current_presentation_revision_id: null })
      .where('id', '=', draft.id)
      .execute();
    await db
      .deleteFrom('sales_invoice_presentation_revision')
      .where('id', '=', draftRevision.id)
      .execute();
  });

  it('down removes the pointer, history tables and triggers', async () => {
    const migrator = new Migrator({
      db,
      provider: { getMigrations: () => Promise.resolve(migrations) },
    });
    expect((await migrator.migrateToLatest()).error).toBeUndefined();
    expect(
      (await migrator.migrateTo('090_create_bank_mapping_profile')).error,
    ).toBeUndefined();
    const tables = await sql<{ name: string }>`
      select name from sqlite_master
      where type = 'table'
        and name in (
          'sales_invoice_presentation_revision',
          'sales_invoice_send_event'
        )
    `.execute(db);
    expect(tables.rows).toHaveLength(0);
    const triggers = await sql<{ name: string }>`
      select name from sqlite_master
      where type = 'trigger' and name like '%sales_invoice%'
    `.execute(db);
    expect(triggers.rows).toHaveLength(0);
    const columns = await sql<{ name: string }>`
      pragma table_info(sales_invoice)
    `.execute(db);
    expect(columns.rows.map((c) => c.name)).not.toContain(
      'current_presentation_revision_id',
    );
  });
});
