import { FX_RATE_SOURCE } from '../src/fx/fx-rate.types';
import { ECB_FIXTURE_RATES, FixtureFxRateSource } from './fx-fixtures';
import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { Kysely, SqliteDialect } from 'kysely';
import { Migrator } from 'kysely/migration';
import { KYSELY_MODULE_CONNECTION_TOKEN } from 'nestjs-kysely';
import SqliteDb from 'better-sqlite3';
import { Database } from '../src/database/types';
import { migrations } from '../src/database/migrations';
import { AppModule } from '../src/app.module';
import { MastraService } from '../src/ai/mastra.service';
import { OcrService } from '../src/triage/ocr.service';
import { ApiTokenService } from '../src/auth/api-token.service';
import request from 'supertest';
import { App } from 'supertest/types';

const MARKDOWN = `INVOICE
Seller: IE Supplier Ltd, Dublin, Ireland
Buyer: Acme OÜ, Tallinn, Estonia
Consulting service
Total: EUR 100.00`;

/**
 * POST /api/expenses/:id/tax-suggestions over real HTTP and a REAL migrated
 * database. Only the model boundary (the Mastra agent) and the file-backed OCR
 * read are doubled; the API's body/id/status/auth behaviour is the app's own.
 */
describe('POST /api/expenses/:id/tax-suggestions (e2e)', () => {
  let app: INestApplication<App>;
  let db: Kysely<Database>;
  let bearerToken: string;

  const agentAnswer = {
    finishReason: 'stop',
    object: {
      suggestions: [
        {
          field: 'recipientStatus',
          value: 'taxable_business',
          reason: 'The buyer is our own VAT-registered organization.',
          evidence: [
            { source: 'document', reference: 'Buyer: Acme OÜ' },
            { source: 'organization', reference: 'vat_registered' },
          ],
        },
        {
          field: 'supplyType',
          value: 'services',
          reason: 'The line describes consulting services.',
          evidence: [{ source: 'document', reference: 'Consulting service' }],
        },
      ],
    },
  };

  beforeAll(async () => {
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
    if (error) throw error;

    await db
      .updateTable('organization')
      .set({
        country: 'EE',
        name: 'Acme OÜ',
        vat_registered: 1,
        vat_registration_kind: 'ordinary',
      } as never)
      .execute();

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(KYSELY_MODULE_CONNECTION_TOKEN())
      .useValue(db)
      .overrideProvider(FX_RATE_SOURCE)
      .useValue(new FixtureFxRateSource(ECB_FIXTURE_RATES))
      .overrideProvider(MastraService)
      .useValue({
        buildTaxFactSuggestionAgent: async () => ({
          generate: async () => agentAnswer,
        }),
      })
      .overrideProvider(OcrService)
      .useValue({
        readPersistedMarkdown: async () => ({
          ok: true,
          markdown: MARKDOWN,
        }),
      })
      .compile();

    app = moduleRef.createNestApplication();
    await app.init();
    const created = await app.get(ApiTokenService).create('e2e-tax-suggest');
    bearerToken = created.token;
  });

  afterAll(async () => {
    await app.close();
    await db.destroy();
  });

  const http = () => request(app.getHttpServer());
  const auth = (r: request.Test) =>
    r.set('Authorization', `Bearer ${bearerToken}`);

  async function insertExpense(over: Record<string, unknown> = {}) {
    const row = await db
      .insertInto('expense')
      .values({
        document_id: 4,
        supplier_id: null,
        category: 'software',
        gross_amount: 10000,
        vat_amount: 0,
        currency: 'EUR',
        tax_point_date: '2026-11-20',
        status: 'draft',
        voucher_id: null,
        document_vat_marking: null,
        supplier_invoice_number: null,
        asset_name: null,
        asset_useful_life_years: null,
        asset_residual_value_minor: null,
        claimant_id: null,
        company_addressed_receipt: null,
        service_place_rule: null,
        place_of_supply_country: null,
        eu_vat_facts: null,
        ai_confidence: null,
        ai_document_type: null,
        ai_kind: null,
        created_at: 1,
        updated_at: 1,
        ...over,
      } as never)
      .returning('id')
      .executeTakeFirstOrThrow();
    return row.id;
  }

  it('answers grounded suggestions (200) and records nothing', async () => {
    const expenseId = await insertExpense();
    const before = await db
      .selectFrom('expense')
      .selectAll()
      .where('id', '=', expenseId)
      .executeTakeFirstOrThrow();

    const res = await auth(
      http().post(`/api/expenses/${expenseId}/tax-suggestions`),
    )
      .send({})
      .expect(200);

    expect(res.body.suggestions).toHaveLength(2);
    expect(res.body.organizationEvidence).toEqual({ vat_registered: true });
    // The response identifies the SAVED facts it was computed from.
    expect(res.body.expenseContext).toMatchObject({
      id: expenseId,
      document_id: 4,
      status: 'draft',
      gross_amount: 10000,
    });
    expect(res.body.expenseContext).not.toHaveProperty('updated_at');
    const after = await db
      .selectFrom('expense')
      .selectAll()
      .where('id', '=', expenseId)
      .executeTakeFirstOrThrow();
    expect(after).toEqual(before);
  });

  it('refuses a body field, a bad id and an unknown expense', async () => {
    const expenseId = await insertExpense();
    await auth(http().post(`/api/expenses/${expenseId}/tax-suggestions`))
      .send({ value: 'taxable_business' })
      .expect(400);
    for (const bad of ['0', 'abc', '1.5']) {
      await auth(http().post(`/api/expenses/${bad}/tax-suggestions`))
        .send({})
        .expect(400);
    }
    await auth(http().post('/api/expenses/999999/tax-suggestions'))
      .send({})
      .expect(404);
  });

  it('refuses a posted expense and requires the API token', async () => {
    const postedId = await insertExpense({ status: 'posted' });
    const res = await auth(
      http().post(`/api/expenses/${postedId}/tax-suggestions`),
    ).send({});
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('tax_suggestions_status_unsupported');

    await http()
      .post(`/api/expenses/${postedId}/tax-suggestions`)
      .send({})
      .expect(401);
  });
});
