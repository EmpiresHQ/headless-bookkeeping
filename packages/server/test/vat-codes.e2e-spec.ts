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
import { fauxMastraService } from './faux-mastra.service';
import { DOCUMENT_STORAGE_ROOT } from '../src/documents/document-storage.service';
import { ApiTokenService } from '../src/auth/api-token.service';
import request from 'supertest';
import { App } from 'supertest/types';
import { mkdtempSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

const TODAY = () => new Date().toISOString().slice(0, 10);

describe('GET /api/vat-codes (e2e)', () => {
  let app: INestApplication<App>;
  let db: Kysely<Database>;
  let root: string;
  let bearerToken: string;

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
    if (error)
      throw error instanceof Error ? error : new Error('Migration failed');

    root = mkdtempSync(join(tmpdir(), 'vat-codes-e2e-'));

    const moduleRef: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(KYSELY_MODULE_CONNECTION_TOKEN())
      .useValue(db)
      .overrideProvider(DOCUMENT_STORAGE_ROOT)
      .useValue(root)
      .overrideProvider(MastraService)
      .useValue(fauxMastraService)
      .overrideProvider(FX_RATE_SOURCE)
      .useValue(new FixtureFxRateSource(ECB_FIXTURE_RATES))
      .compile();

    app = moduleRef.createNestApplication();
    await app.init();

    const created = await app.get(ApiTokenService).create('e2e-vat-codes');
    bearerToken = created.token;
  });

  afterAll(async () => {
    await app.close();
    await db.destroy();
    rmSync(root, { recursive: true, force: true });
  });

  const get = (url: string) =>
    request(app.getHttpServer())
      .get(url)
      .set('Authorization', `Bearer ${bearerToken}`);

  type Body = {
    plugin: {
      id: string;
      jurisdiction: string | null;
      statutory: boolean;
      note: string | null;
      capabilities: { oss: boolean; limitations: string[] };
    };
    as_of: string;
    codes: {
      code: string;
      label: string;
      direction: string;
      purpose: string;
      lifecycle: string;
      owner: string;
      rate: { value: number; basis: string };
      return_rows: {
        outputBaseRow: number | null;
        acquisitionRow: number | 'unresolved' | null;
        vdCode: string | null;
      };
    }[];
  };

  it('answers the neutral fallback honestly on the default deployment', async () => {
    const res = await get('/api/vat-codes').expect(200);
    const body = res.body as Body;
    expect(body.as_of).toBe(TODAY());
    expect(body.plugin).toMatchObject({
      id: 'null',
      jurisdiction: null,
      statutory: false,
      capabilities: { oss: false },
    });
    // The neutral fallback states its own limits honestly.
    expect(body.plugin.capabilities.limitations.join(' ')).toMatch(
      /neutral fallback/i,
    );
    expect(body.plugin.note).toMatch(/neutral fallback/i);
    expect(JSON.stringify(body)).not.toMatch(/ireland|irish/i);
    expect(body.codes.map((c) => c.code)).toEqual([
      'NULL_STANDARD',
      'IE_INPUT_23',
      'IE_OUTPUT_23',
    ]);
    for (const code of body.codes) {
      expect(code.label).not.toMatch(/%|\d/);
      expect(code.purpose.length).toBeGreaterThan(0);
      expect(typeof code.rate.value).toBe('number');
      expect(code.return_rows).toBeTruthy();
    }
    expect(body.codes.find((c) => c.code === 'NULL_STANDARD')?.owner).toBe(
      'kernel',
    );
  });

  it('reports the plugin-owned EE directory, dated by the requested day', async () => {
    await db.updateTable('organization').set({ country: 'EE' }).execute();

    const before = (await get('/api/vat-codes?on=2024-06-01').expect(200))
      .body as Body;
    expect(before.as_of).toBe('2024-06-01');
    expect(before.plugin).toMatchObject({
      id: 'EE',
      jurisdiction: 'EE',
      statutory: true,
      capabilities: { oss: false },
    });
    expect(before.plugin.capabilities.limitations.join(' ')).toMatch(
      /one stop shop/i,
    );
    const rateOf = (body: Body, code: string) =>
      body.codes.find((c) => c.code === code)?.rate;
    // 22% in 2024, 24% from 2025-07-01 — the plugin's own history.
    expect(rateOf(before, 'EE_OUTPUT_24')).toEqual({
      value: 0.22,
      basis: 'dated',
    });
    expect(rateOf(before, 'EE_OUTPUT_13')?.basis).toBe('static');
    expect(
      before.codes.find((c) => c.code === 'EE_REVERSE_CHARGE')?.lifecycle,
    ).toBe('legacy');
    expect(before.codes.find((c) => c.code === 'NULL_STANDARD')?.owner).toBe(
      'kernel',
    );
    // Rates are answered by getVatRate for the requested day.
    const later = (await get('/api/vat-codes?on=2025-08-01').expect(200))
      .body as Body;
    expect(rateOf(later, 'EE_OUTPUT_24')?.value).toBe(0.24);
  });

  it('refuses a malformed, impossible, repeated or nested "on" value', async () => {
    for (const query of [
      'on=2024-6-1',
      'on=2024-02-30',
      'on=0000-01-01',
      'on=today',
      'date=2024-06-01',
      'as_of=2024-06-01',
      'on=',
      'on=2024-06-01&on=2024-07-01',
      'on[x]=2024-06-01',
      'on[]=2024-06-01',
      'on.x=2024-06-01',
    ]) {
      await get(`/api/vat-codes?${query}`).expect(400);
    }
    // Syntactically valid dates outside the EE plugin's coverage are refused.
    await get('/api/vat-codes?on=0001-01-01').expect(400);
    await get('/api/vat-codes?on=9999-12-31').expect(400);
  });

  it('is read-only: no create/update/delete route exists', async () => {
    const server = app.getHttpServer();
    for (const method of ['post', 'put', 'patch', 'delete'] as const) {
      const res = await request(server)
        [method]('/api/vat-codes')
        .set('Authorization', `Bearer ${bearerToken}`)
        .send({ code: 'EE_OUTPUT_24' });
      expect([404, 405]).toContain(res.status);
    }
  });

  it('requires the API token', async () => {
    await request(app.getHttpServer()).get('/api/vat-codes').expect(401);
  });
});
