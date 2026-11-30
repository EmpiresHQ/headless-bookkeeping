import { Kysely, sql } from 'kysely';
import { Database } from '../types';

/**
 * Issue #429: sales-invoice presentation revisions.
 *
 * The invoice's `document_id` stays the ORIGINAL source document and is never
 * rewritten. A customer-facing rendition can be replaced without touching the
 * posting: `sales_invoice.current_presentation_revision_id` points at the
 * current row of an append-only revision history, and every revision names the
 * document it uses plus that document's hash at the time.
 *
 * `sales_invoice_send_event` records which rendition was actually sent. Legacy
 * sends keep their known timestamp with a NULL revision — the migration does
 * not invent which version the customer received.
 */
export async function up(db: Kysely<Database>): Promise<void> {
  await db.schema
    .createTable('sales_invoice_presentation_revision')
    .addColumn('id', 'integer', (col) => col.primaryKey().autoIncrement())
    .addColumn('sales_invoice_id', 'integer', (col) =>
      col.notNull().references('sales_invoice.id'),
    )
    .addColumn('revision_number', 'integer', (col) => col.notNull())
    .addColumn('document_id', 'integer', (col) =>
      col.notNull().references('document.id'),
    )
    // Snapshot of the document's SHA-256 at revision time, so history stays
    // legible even if the document row is later inspected/changed elsewhere.
    .addColumn('document_hash', 'text', (col) => col.notNull())
    .addColumn('previous_revision_id', 'integer', (col) =>
      col.references('sales_invoice_presentation_revision.id'),
    )
    .addColumn('source', 'text', (col) =>
      col.notNull().check(sql`source IN ('original', 'selected', 'uploaded')`),
    )
    // The authenticated actor recorded by the server, never a body field.
    .addColumn('actor', 'text', (col) => col.notNull())
    .addColumn('reason', 'text', (col) => col.notNull())
    // Idempotency scope is one invoice; NULL for the backfilled original.
    .addColumn('idempotency_key', 'text')
    // Stable fingerprint of the request that produced this revision. A replay
    // with the same key must match it; a different request is a conflict.
    .addColumn('request_fingerprint', 'text')
    .addColumn('created_at', 'integer', (col) => col.notNull())
    .execute();

  await db.schema
    .createIndex('sales_invoice_presentation_revision_invoice_number_unique')
    .on('sales_invoice_presentation_revision')
    .columns(['sales_invoice_id', 'revision_number'])
    .unique()
    .execute();

  // SQLite's UNIQUE treats NULLs as distinct, so this permits one idempotency
  // key per invoice while leaving legacy/original rows without one.
  await db.schema
    .createIndex('sales_invoice_presentation_revision_idempotency_unique')
    .on('sales_invoice_presentation_revision')
    .columns(['sales_invoice_id', 'idempotency_key'])
    .unique()
    .execute();

  await db.schema
    .createIndex('sales_invoice_presentation_revision_document')
    .on('sales_invoice_presentation_revision')
    .column('document_id')
    .execute();

  await db.schema
    .alterTable('sales_invoice')
    .addColumn('current_presentation_revision_id', 'integer', (col) =>
      col.references('sales_invoice_presentation_revision.id'),
    )
    .execute();

  await db.schema
    .createTable('sales_invoice_send_event')
    .addColumn('id', 'integer', (col) => col.primaryKey().autoIncrement())
    .addColumn('sales_invoice_id', 'integer', (col) =>
      col.notNull().references('sales_invoice.id'),
    )
    // NULL means the version sent is unknown (backfilled historical send).
    .addColumn('presentation_revision_id', 'integer', (col) =>
      col.references('sales_invoice_presentation_revision.id'),
    )
    .addColumn('sent_at', 'integer', (col) => col.notNull())
    .addColumn('actor', 'text', (col) => col.notNull())
    .addColumn('created_at', 'integer', (col) => col.notNull())
    .execute();

  await db.schema
    .createIndex('sales_invoice_send_event_invoice')
    .on('sales_invoice_send_event')
    .columns(['sales_invoice_id', 'sent_at'])
    .execute();

  // Append-only at the DATABASE boundary, not only in service code. A revision
  // is never updated; it may only be removed when its still-`draft` invoice is
  // being deleted (NO DELETE on a posted/reversed invoice's history). The
  // parent row still exists at that point, so the trigger can read its status.
  await sql`
    CREATE TRIGGER sales_invoice_presentation_revision_no_update
    BEFORE UPDATE ON sales_invoice_presentation_revision
    BEGIN SELECT RAISE(ABORT, 'sales invoice presentation revisions are append-only'); END;
  `.execute(db);
  await sql`
    CREATE TRIGGER sales_invoice_presentation_revision_no_delete
    BEFORE DELETE ON sales_invoice_presentation_revision
    WHEN (
      SELECT status FROM sales_invoice WHERE id = OLD.sales_invoice_id
    ) <> 'draft'
    OR (
      SELECT sent_at FROM sales_invoice WHERE id = OLD.sales_invoice_id
    ) IS NOT NULL
    OR EXISTS (
      SELECT 1 FROM sales_invoice_send_event
      WHERE sales_invoice_id = OLD.sales_invoice_id
    )
    BEGIN SELECT RAISE(ABORT, 'sales invoice presentation revisions are append-only once sent'); END;
  `.execute(db);

  // Sent-version history is immutable too. Deleting an ordinary unsent draft
  // may remove its revision rows with the invoice; a sent draft may NOT — its
  // recorded delivery history survives, and deletion is refused in the service.
  await sql`
    CREATE TRIGGER sales_invoice_send_event_no_update
    BEFORE UPDATE ON sales_invoice_send_event
    BEGIN SELECT RAISE(ABORT, 'sales invoice send history is append-only'); END;
  `.execute(db);
  await sql`
    CREATE TRIGGER sales_invoice_send_event_no_delete
    BEFORE DELETE ON sales_invoice_send_event
    WHEN (
      SELECT status FROM sales_invoice WHERE id = OLD.sales_invoice_id
    ) <> 'draft'
    OR (
      SELECT sent_at FROM sales_invoice WHERE id = OLD.sales_invoice_id
    ) IS NOT NULL
    BEGIN SELECT RAISE(ABORT, 'sales invoice send history is append-only'); END;
  `.execute(db);

  // A document that backs a revision is evidence: direct DB deletion is
  // blocked even if some future code path forgets the service-level guard.
  await sql`
    CREATE TRIGGER document_block_delete_when_invoice_rendition
    BEFORE DELETE ON document
    WHEN EXISTS (
      SELECT 1 FROM sales_invoice_presentation_revision
      WHERE document_id = OLD.id
    )
    BEGIN SELECT RAISE(ABORT, 'document is a sales invoice rendition and cannot be deleted'); END;
  `.execute(db);

  // The reverse ownership direction: an allowance can never take a sales
  // invoice rendition as its supporting evidence. This is the atomic backstop
  // against a revision committing between AllowanceService's check and insert.
  await sql`
    CREATE TRIGGER allowance_block_sales_invoice_rendition
    BEFORE INSERT ON allowance
    WHEN NEW.supporting_document_id IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM sales_invoice_presentation_revision
        WHERE document_id = NEW.supporting_document_id
      )
    BEGIN SELECT RAISE(ABORT, 'sales invoice rendition cannot evidence an allowance'); END;
  `.execute(db);

  // Preserve every existing invoice that has a source document: the original
  // is revision 1 and the current rendition until a revision is explicitly
  // selected/uploaded. Invoices without a document keep no revision.
  await sql`
    INSERT INTO sales_invoice_presentation_revision (
      sales_invoice_id,
      revision_number,
      document_id,
      document_hash,
      previous_revision_id,
      source,
      actor,
      reason,
      idempotency_key,
      request_fingerprint,
      created_at
    )
    SELECT
      si.id,
      1,
      si.document_id,
      d.hash,
      NULL,
      'original',
      'system',
      'Original source document',
      NULL,
      NULL,
      si.created_at
    FROM sales_invoice AS si
    INNER JOIN document AS d ON d.id = si.document_id
  `.execute(db);

  await sql`
    UPDATE sales_invoice
    SET current_presentation_revision_id = (
      SELECT r.id
      FROM sales_invoice_presentation_revision AS r
      WHERE r.sales_invoice_id = sales_invoice.id
        AND r.revision_number = 1
    )
    WHERE document_id IS NOT NULL
  `.execute(db);

  // A sent invoice keeps its known sent_at. The migration does NOT invent which
  // rendition was sent: the revision stays NULL until the send operation runs
  // again (which records the current rendition, without sending mail).
  await sql`
    INSERT INTO sales_invoice_send_event (
      sales_invoice_id,
      presentation_revision_id,
      sent_at,
      actor,
      created_at
    )
    SELECT id, NULL, sent_at, 'system', sent_at
    FROM sales_invoice
    WHERE sent_at IS NOT NULL
  `.execute(db);
}

export async function down(db: Kysely<Database>): Promise<void> {
  await sql`DROP TRIGGER IF EXISTS sales_invoice_send_event_no_delete`.execute(
    db,
  );
  await sql`DROP TRIGGER IF EXISTS sales_invoice_send_event_no_update`.execute(
    db,
  );
  await sql`DROP TRIGGER IF EXISTS sales_invoice_presentation_revision_no_delete`.execute(
    db,
  );
  await sql`DROP TRIGGER IF EXISTS sales_invoice_presentation_revision_no_update`.execute(
    db,
  );
  await sql`DROP TRIGGER IF EXISTS document_block_delete_when_invoice_rendition`.execute(
    db,
  );
  await sql`DROP TRIGGER IF EXISTS allowance_block_sales_invoice_rendition`.execute(
    db,
  );
  await sql`DELETE FROM sales_invoice_send_event`.execute(db);
  await sql`UPDATE sales_invoice SET current_presentation_revision_id = NULL`.execute(
    db,
  );
  await sql`DELETE FROM sales_invoice_presentation_revision`.execute(db);

  await db.schema
    .dropIndex('sales_invoice_send_event_invoice')
    .ifExists()
    .execute();
  await db.schema.dropTable('sales_invoice_send_event').ifExists().execute();

  await db.schema
    .alterTable('sales_invoice')
    .dropColumn('current_presentation_revision_id')
    .execute();

  await db.schema
    .dropIndex('sales_invoice_presentation_revision_document')
    .ifExists()
    .execute();
  await db.schema
    .dropIndex('sales_invoice_presentation_revision_idempotency_unique')
    .ifExists()
    .execute();
  await db.schema
    .dropIndex('sales_invoice_presentation_revision_invoice_number_unique')
    .ifExists()
    .execute();
  await db.schema
    .dropTable('sales_invoice_presentation_revision')
    .ifExists()
    .execute();
}
