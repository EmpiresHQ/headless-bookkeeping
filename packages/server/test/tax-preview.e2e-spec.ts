import { FX_RATE_SOURCE } from '../src/fx/fx-rate.types';
import {
  ECB_FIXTURE_RATES,
  FixtureFxRateSource,
  SETTLEMENT_SCENARIO_RATES,
} from './fx-fixtures';
import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { Kysely, SqliteDialect, sql } from 'kysely';
import { Migrator } from 'kysely/migration';
import { KYSELY_MODULE_CONNECTION_TOKEN } from 'nestjs-kysely';
import SqliteDb from 'better-sqlite3';
import { Database } from '../src/database/types';
import { migrations } from '../src/database/migrations';
import { DOCUMENT_STORAGE_ROOT } from '../src/documents/document-storage.service';
import { AppModule } from '../src/app.module';
import { MastraService } from '../src/ai/mastra.service';
import { fauxMastraService } from './faux-mastra.service';
import request from 'supertest';
import { App } from 'supertest/types';
import { mkdtempSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { createHash } from 'crypto';

/**
 * Packet 09a — the saved-document tax projection over HTTP.
 *
 * The projection must be a READ: the same facts, the same builder posting uses,
 * and no operational write of any kind. The tables are enumerated from the
 * schema (so a new table is covered automatically); only the existing FX
 * reference cache may grow, and only when a real rate lookup happens.
 */
describe('Saved-document tax preview (packet 09a) E2E', () => {
  let app: INestApplication<App>;
  let db: Kysely<Database>;
  let root: string;
  const token = 'test-token-tax-preview-09a';
  const auth = { Authorization: `Bearer ${token}` };

  /** The existing FX reference cache: permitted to grow on a real lookup. */
  const FX_TABLES = new Set(['fx_reference_rate', 'fx_rate_probe']);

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

    root = mkdtempSync(join(tmpdir(), 'tax-preview-e2e-'));
    const module: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(KYSELY_MODULE_CONNECTION_TOKEN())
      .useValue(db)
      .overrideProvider(DOCUMENT_STORAGE_ROOT)
      .useValue(root)
      .overrideProvider(MastraService)
      .useValue(fauxMastraService)
      .overrideProvider(FX_RATE_SOURCE)
      .useValue(
        new FixtureFxRateSource([
          ...ECB_FIXTURE_RATES,
          // The 2026-05-20 USD publication (0.92 EUR per USD), used by the
          // foreign-currency scenario below.
          ...SETTLEMENT_SCENARIO_RATES,
        ]),
      )
      .compile();

    app = module.createNestApplication();
    await app.init();

    await db
      .insertInto('api_token')
      .values({
        token_hash: createHash('sha256').update(token).digest('hex'),
        label: 'e2e-test',
      })
      .execute();

    // The default deployment is the NULL fallback ('IE' country). These
    // scenarios exercise the REAL statutory plugin, so the organisation runs
    // as an Estonian company (matching the acceptance fixture).
    await db
      .updateTable('organization')
      .set({
        country: 'EE',
        base_currency: 'EUR',
        vat_registered: 1,
        vat_registration_kind: 'ordinary',
        input_vat_entitlement: 'full',
        input_vat_deduction_permille: null,
      } as never)
      .execute();
  });

  afterEach(async () => {
    await app.close();
    await db.destroy();
    rmSync(root, { recursive: true, force: true });
  });

  const http = () => request(app.getHttpServer());

  async function entity(values: {
    role: 'supplier' | 'customer';
    country: string;
    tax_status: string | null;
    goods_vs_services?: string | null;
    name: string;
  }): Promise<number> {
    const now = Math.floor(Date.now() / 1000);
    const row = await db
      .insertInto('entity')
      .values({
        role: values.role,
        country: values.country,
        name: values.name,
        goods_vs_services: values.goods_vs_services ?? null,
        tax_status: values.tax_status,
        created_at: now,
        updated_at: now,
      } as never)
      .returning('id')
      .executeTakeFirstOrThrow();
    return row.id;
  }

  async function createExpense(body: Record<string, unknown>): Promise<number> {
    const res = await http()
      .post('/api/expenses')
      .set(auth)
      .send({
        category: 'software',
        currency: 'EUR',
        tax_point_date: '2026-11-28',
        ...body,
      })
      .expect(201);
    return (res.body as { id: number }).id;
  }

  async function createInvoice(body: Record<string, unknown>): Promise<number> {
    const res = await http()
      .post('/api/sales-invoices')
      .set(auth)
      .send({
        invoice_number: `INV-${Math.random().toString(36).slice(2, 9)}`,
        currency: 'EUR',
        tax_point_date: '2026-11-28',
        ...body,
      })
      .expect(201);
    return (res.body as { id: number }).id;
  }

  /** Every table in the schema, optionally excluding the FX reference cache. */
  async function schemaTables(allowFxGrowth: boolean): Promise<string[]> {
    const res = await sql<{ name: string }>`
      select name from sqlite_master
      where type = 'table' and name not like 'sqlite_%'
      order by name
    `.execute(db);
    return res.rows
      .map((r) => r.name)
      .filter((name) => !allowFxGrowth || !FX_TABLES.has(name));
  }

  /**
   * A content snapshot: per table, every row (order-independent). Comparing
   * this catches both new rows and edits, including the object's own row.
   */
  async function snapshot(
    allowFxGrowth = false,
  ): Promise<Record<string, string>> {
    const tables = await schemaTables(allowFxGrowth);
    const out: Record<string, string> = {};
    for (const table of tables) {
      const res = await sql<Record<string, unknown>>`
        select * from ${sql.table(table)}
      `.execute(db);
      const rows = res.rows.map((r) => JSON.stringify(r)).sort();
      out[table] = createHash('sha256').update(rows.join('\n')).digest('hex');
    }
    return out;
  }

  async function fxRows(): Promise<Record<string, string[]>> {
    const result: Record<string, string[]> = {};
    for (const table of FX_TABLES) {
      const rows = await sql<
        Record<string, unknown>
      >`select * from ${sql.table(table)}`.execute(db);
      result[table] = rows.rows.map((row) => JSON.stringify(row));
    }
    return result;
  }

  function expectOnlyFxAdditions(
    before: Record<string, string[]>,
    after: Record<string, string[]>,
  ) {
    for (const table of FX_TABLES) {
      expect(after[table]).toEqual(expect.arrayContaining(before[table]));
    }
  }

  function expectNoWrites(
    before: Record<string, string>,
    after: Record<string, string>,
  ): void {
    expect(after).toEqual(before);
  }

  function balanced(
    lines: { amount: number; base_amount: number; is_debit: boolean }[],
  ) {
    const debit = (key: 'amount' | 'base_amount') =>
      lines.filter((l) => l.is_debit).reduce((s, l) => s + l[key], 0);
    const credit = (key: 'amount' | 'base_amount') =>
      lines.filter((l) => !l.is_debit).reduce((s, l) => s + l[key], 0);
    expect(debit('amount')).toBe(credit('amount'));
    expect(debit('base_amount')).toBe(credit('base_amount'));
  }

  it('reports the effective base currency when it is inherited from the country plugin', async () => {
    await db.updateTable('organization').set({ base_currency: null }).execute();
    const id = await createExpense({ gross_amount: 12400, vat_amount: 2400 });
    const before = await snapshot();
    const preview = await http()
      .post(`/api/expenses/${id}/tax-preview`)
      .set(auth)
      .send({})
      .expect(200);
    expect(preview.body.base_currency).toBe('EUR');
    expect(preview.body.measured_basis.base_currency).toBeNull();
    const org = await http().get('/api/organization').set(auth).expect(200);
    expect(org.body.effective_base_currency).toBe('EUR');
    expectNoWrites(before, await snapshot());
  });

  it('projects a domestic purchase from the saved facts and writes nothing', async () => {
    const supplierId = await entity({
      role: 'supplier',
      country: 'EE',
      tax_status: 'taxable_business',
      goods_vs_services: 'services',
      name: 'EE Supplier OÜ',
    });
    const expenseId = await createExpense({
      supplier_id: supplierId,
      gross_amount: 12400,
      vat_amount: 2400,
    });

    const before = await snapshot();
    const res = await http()
      .post(`/api/expenses/${expenseId}/tax-preview`)
      .set(auth)
      .send({})
      .expect(200);
    const after = await snapshot();

    expect(res.body.status).toBe('projected');
    expect(res.body.object).toEqual({
      type: 'expense',
      id: expenseId,
      status: 'draft',
    });
    expect(res.body.provisional).toBe(true);
    expect(res.body.notice).toMatch(/Nothing was posted, approved, reserved/);
    expect(res.body.facts_fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(res.body.lines).toHaveLength(3);
    expect(res.body.vat_decision).toBeUndefined();
    expect(res.body.input_vat_entitlement).toMatchObject({
      numerator: 1,
      denominator: 1,
    });
    balanced(res.body.lines);
    // No invented voucher identity or number.
    expect(JSON.stringify(res.body)).not.toContain('PENDING');
    expect(res.body).not.toHaveProperty('voucher_number');
    expect(res.body).not.toHaveProperty('voucher_id');
    // One rate per projection, and the base-currency identity rate here.
    expect(
      new Set(res.body.lines.map((l: { fx_rate: number }) => l.fx_rate)).size,
    ).toBe(1);
    expect(res.body.lines[0].fx_rate).toBe(1);
    expectNoWrites(before, after);
  });

  it('preview lines equal the posting builder’s lines for unchanged facts', async () => {
    const supplierId = await entity({
      role: 'supplier',
      country: 'EE',
      tax_status: 'taxable_business',
      goods_vs_services: 'services',
      name: 'EE Supplier OÜ',
    });
    const expenseId = await createExpense({
      supplier_id: supplierId,
      gross_amount: 12400,
      vat_amount: 2400,
    });

    const preview = await http()
      .post(`/api/expenses/${expenseId}/tax-preview`)
      .set(auth)
      .send({})
      .expect(200);
    // Preview FIRST: the generator is the (potentially writing) comparison.
    const generated = await http()
      .post(`/api/expenses/${expenseId}/generate-draft`)
      .set(auth)
      .send({})
      .expect(201);

    expect(preview.body.lines).toEqual(generated.body.lines);
    expect(preview.body.tax_point_date).toBe(generated.body.tax_point_date);
  });

  it('projects a reverse charge with the recorded partial-deduction context', async () => {
    const supplierId = await entity({
      role: 'supplier',
      country: 'IE',
      tax_status: 'taxable_business',
      goods_vs_services: 'services',
      name: 'IE Supplier Ltd',
    });
    const expenseId = await createExpense({
      supplier_id: supplierId,
      gross_amount: 10000,
      vat_amount: 0,
      eu_vat_facts: {
        recipientStatus: 'taxable_business',
        receivingEstablishmentCountry: 'EE',
        supplierEstablishmentCountry: 'IE',
        supplierNonEstablishedInPlace: true,
        businessPurpose: true,
        buyerEvidence: true,
      },
    });
    await db
      .updateTable('organization')
      .set({
        input_vat_entitlement: 'partial',
        input_vat_deduction_permille: 333,
      } as never)
      .execute();

    const before = await snapshot();
    const res = await http()
      .post(`/api/expenses/${expenseId}/tax-preview`)
      .set(auth)
      .send({})
      .expect(200);
    const after = await snapshot();

    expect(res.body.status).toBe('projected');
    expect(res.body.input_vat_entitlement).toMatchObject({
      numerator: 333,
      denominator: 1000,
    });
    balanced(res.body.lines);
    const receivable = res.body.lines.find(
      (l: { account_code: string }) => l.account_code === 'VAT_RECEIVABLE',
    );
    // 2400 self-assessed, 333‰ deductible → 799.
    expect(receivable.amount).toBe(799);
    expect(res.body.vat_decision?.ruleId).toBeTruthy();
    expectNoWrites(before, after);
  });

  it('projects a sale and preserves the plugin’s refusal for incoherent VAT', async () => {
    const customerId = await entity({
      role: 'customer',
      country: 'EE',
      tax_status: 'taxable_business',
      goods_vs_services: 'services',
      name: 'EE Customer OÜ',
    });
    const invoiceId = await createInvoice({
      customer_id: customerId,
      gross_amount: 12400,
      vat_amount: 2400,
    });

    const before = await snapshot();
    const res = await http()
      .post(`/api/sales-invoices/${invoiceId}/tax-preview`)
      .set(auth)
      .send({})
      .expect(200);
    const after = await snapshot();
    expect(res.body.status).toBe('projected');
    balanced(res.body.lines);
    expect(res.body.input_vat_entitlement).toBeUndefined();
    expectNoWrites(before, after);

    // A draft whose printed VAT contradicts the resolved treatment: the
    // plugin's typed refusal must reach the caller unchanged (never a
    // zero-tax projection).
    const wrongId = await createInvoice({
      customer_id: customerId,
      gross_amount: 12400,
      vat_amount: 2000,
    });
    const refused = await http()
      .post(`/api/sales-invoices/${wrongId}/tax-preview`)
      .set(auth)
      .send({});
    expect(refused.status).toBe(422);
    expect(refused.body.code).toBe('vat_amount_conflicts_with_treatment');
    expect(typeof refused.body.how_to_resolve).toBe('string');
  });

  it('holds when the saved facts cannot decide the VAT, and writes nothing', async () => {
    const supplierId = await entity({
      role: 'supplier',
      country: 'IE',
      tax_status: null,
      goods_vs_services: 'services',
      name: 'Unknown-status Supplier',
    });
    const expenseId = await createExpense({
      supplier_id: supplierId,
      gross_amount: 10000,
      vat_amount: 0,
    });

    const before = await snapshot();
    const res = await http()
      .post(`/api/expenses/${expenseId}/tax-preview`)
      .set(auth)
      .send({});
    const after = await snapshot();

    expect(res.status).toBe(422);
    expect(res.body.code).toBe('supplier_tax_status_unknown');
    expect(Array.isArray(res.body.missing_facts)).toBe(true);
    expect(res.body.missing_facts.length).toBeGreaterThan(0);
    expect(typeof res.body.how_to_resolve).toBe('string');
    expect(res.body.status).not.toBe('projected');
    expectNoWrites(before, after);
  });

  it('refuses posted objects, bad ids and any body field', async () => {
    const supplierId = await entity({
      role: 'supplier',
      country: 'EE',
      tax_status: 'taxable_business',
      goods_vs_services: 'services',
      name: 'EE Supplier OÜ',
    });
    const expenseId = await createExpense({
      supplier_id: supplierId,
      gross_amount: 1000,
      vat_amount: 240,
    });

    // Positive integer ids only.
    for (const bad of ['0', 'abc', '1.5', '-1']) {
      await http()
        .post(`/api/expenses/${bad}/tax-preview`)
        .set(auth)
        .send({})
        .expect(400);
    }
    await http()
      .post('/api/expenses/999999/tax-preview')
      .set(auth)
      .send({})
      .expect(404);
    // Unknown input is refused, not ignored.
    await http()
      .post(`/api/expenses/${expenseId}/tax-preview`)
      .set(auth)
      .send({ gross_amount: 1 })
      .expect(400);
    // An empty body (or none) is the accepted form.
    await http()
      .post(`/api/expenses/${expenseId}/tax-preview`)
      .set(auth)
      .send({})
      .expect(200);

    // Posted objects have immutable ledger reads, not recalculated history.
    await http()
      .put('/api/policy-config')
      .set(auth)
      .send({ auto_post_enabled: true })
      .expect(200);
    await http()
      .post(`/api/expenses/${expenseId}/post`)
      .set(auth)
      .send({})
      .expect(201);
    const posted = await http()
      .post(`/api/expenses/${expenseId}/tax-preview`)
      .set(auth)
      .send({});
    expect(posted.status).toBe(409);
    expect(posted.body.message).toMatch(/draft or pending/);
    expect(posted.body).toMatchObject({
      code: 'tax_preview_status_unsupported',
      retryable: false,
    });
  });

  it('exposes the rate the builder used for a foreign-currency document', async () => {
    const supplierId = await entity({
      role: 'supplier',
      country: 'EE',
      tax_status: 'taxable_business',
      goods_vs_services: 'services',
      name: 'EE Supplier OÜ',
    });
    const expenseId = await createExpense({
      supplier_id: supplierId,
      gross_amount: 10000,
      vat_amount: 0,
      currency: 'USD',
      tax_point_date: '2026-05-20',
    });

    // The FX reference cache is the ONE permitted side effect of this read.
    const before = await snapshot(true);
    const res = await http()
      .post(`/api/expenses/${expenseId}/tax-preview`)
      .set(auth)
      .send({})
      .expect(200);
    const after = await snapshot(true);

    expect(res.body.status).toBe('projected');
    balanced(res.body.lines);
    expect(res.body.fx).toMatchObject({
      rate: 0.92,
      rate_date: '2026-05-20',
    });
    expect(res.body.fx.source).toBeTruthy();
    // Only the builder's own rate facts: no invented provisionality metadata.
    expect(res.body.fx).not.toHaveProperty('provisional');
    expect(res.body.provisional).toBe(true);
    expectNoWrites(before, after);
    const cached = await fxRows();
    expect(cached.fx_reference_rate.length).toBeGreaterThan(0);
    await http()
      .post(`/api/expenses/${expenseId}/tax-preview`)
      .set(auth)
      .send({})
      .expect(200);
    expectOnlyFxAdditions(cached, await fxRows());
    expectNoWrites(before, await snapshot(true));
  });

  it('shows bank-settlement valuation without claiming the line or changing operational tables', async () => {
    const supplierId = await entity({
      role: 'supplier',
      country: 'DK',
      tax_status: 'taxable_business',
      goods_vs_services: 'services',
      name: 'Next House Copenhagen',
    });
    const account = await db
      .selectFrom('account')
      .select('id')
      .where('code', '=', 'BANK_EUR')
      .executeTakeFirstOrThrow();
    const statement = await db
      .insertInto('bank_statement')
      .values({
        account_id: account.id,
        start_date: '2026-06-19',
        end_date: '2026-06-19',
        uploaded_at: 1,
        file_path: null,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const bank = await db
      .insertInto('bank_transaction')
      .values({
        statement_id: statement.id,
        account_id: account.id,
        transaction_date: '2026-06-19',
        description: 'Synthetic hotel settlement',
        amount: -811,
        currency: 'EUR',
        source_currency: 'DKK',
        source_amount: 6000,
        fx_rate: 0.1338333,
        fx_rate_decimals: 7,
        conversion_fee: 8,
        counterparty_iban: null,
        counterparty_descriptor: 'NEXT HOUSE COPENHAGEN',
        reference: null,
        status: 'open',
        created_at: 1,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const expenseId = await createExpense({
      supplier_id: supplierId,
      category: 'travel',
      gross_amount: 6000,
      vat_amount: 1200,
      currency: 'DKK',
      tax_point_date: '2026-06-19',
      service_place_rule: 'immovable_property',
      place_of_supply_country: 'DK',
    });
    const before = await snapshot(true);
    const cache = await fxRows();
    const res = await http()
      .post(`/api/expenses/${expenseId}/tax-preview`)
      .set(auth)
      .send({})
      .expect(200);
    expect(res.body.bank_settlement).toEqual({
      bank_transaction_id: bank.id,
      statement_id: statement.id,
      claimed: false,
    });
    expect(res.body.fx.source).toBe('bank_statement');
    expect(res.body.lines).toHaveLength(2);
    for (const line of res.body.lines) {
      expect(line).toMatchObject({
        amount: 6000,
        base_amount: 803,
        currency: 'DKK',
        vat_code: null,
      });
    }
    balanced(res.body.lines);
    expectNoWrites(before, await snapshot(true));
    expectOnlyFxAdditions(cache, await fxRows());
    expect(
      await db.selectFrom('bank_settlement_usage').selectAll().execute(),
    ).toEqual([]);
  });
});
