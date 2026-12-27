import { Test, TestingModule } from '@nestjs/testing';
import { Kysely, SqliteDialect, sql } from 'kysely';
import { Migrator } from 'kysely/migration';
import { KYSELY_MODULE_CONNECTION_TOKEN } from 'nestjs-kysely';
import SqliteDb from 'better-sqlite3';
import { Kysely as KyselyType } from 'kysely';
import { NotFoundException } from '@nestjs/common';
import { createHash } from 'crypto';
import { migrations } from '../../database/migrations';
import { Database } from '../../database/types';
import { OcrService } from '../../triage/ocr.service';
import { MastraService } from '../mastra.service';
import { TaxFactSuggestionService } from './tax-fact-suggestion.service';
import {
  ORGANIZATION_EVIDENCE_FIELDS,
  SUGGESTABLE_FIELDS,
  taxFactSuggestionsSchema,
} from './tax-fact-suggestion.schema';

/**
 * The read-only tax-fact suggestion seam, over a REAL migrated database.
 *
 * Only two boundaries are doubled:
 * - the Mastra agent (the MODEL boundary — its answer is scripted), and
 * - OcrService's persisted-markdown read (the file-backed evidence source);
 *   its *contract* (ok / missing / unreadable) is exercised as-is.
 * Every fact the service compares, filters or verifies comes from real rows.
 */

const DOCUMENT_MARKDOWN = `| Invoice |
| Seller | IE Supplier Ltd, Dublin |
| Buyer | **Acme OÜ** |
| Service | consulting |
| Total | EUR 100.00 |`;

interface GenerateAnswer {
  object?: unknown;
  finishReason?: string;
  error?: unknown;
}

const row = (body: Record<string, unknown>) => body;

describe('TaxFactSuggestionService (read-only AI proposals)', () => {
  let db: KyselyType<Database>;
  let service: TaxFactSuggestionService;
  let generate: jest.Mock;
  let ocrRead: jest.Mock;
  let moduleRef: TestingModule;

  const hash = (rows: unknown) =>
    createHash('sha256').update(JSON.stringify(rows)).digest('hex');

  async function schemaTables(): Promise<string[]> {
    const res = await sql<{ name: string }>`
      select name from sqlite_master
      where type = 'table' and name not like 'sqlite_%'
      order by name
    `.execute(db);
    return res.rows.map((r) => r.name);
  }

  async function snapshot(): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const table of await schemaTables()) {
      const res = await sql<Record<string, unknown>>`
        select * from ${sql.table(table)}
      `.execute(db);
      out[table] = hash(res.rows.map((r) => JSON.stringify(r)).sort());
    }
    return out;
  }

  async function insertExpense(over: Record<string, unknown> = {}) {
    const inserted = await db
      .insertInto('expense')
      .values({
        document_id: null,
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
    return inserted.id;
  }

  async function setOrganization(over: Record<string, unknown> = {}) {
    await db
      .updateTable('organization')
      .set({
        country: 'EE',
        name: 'Acme OÜ',
        vat_registered: 1,
        vat_registration_kind: 'ordinary',
        vat_registration_number: 'EE123456789',
        registry_code: '12345678',
        org_type: 'company',
        ...over,
      } as never)
      .execute();
  }

  /** A well-formed, GROUNDED answer (the model boundary's output). */
  const groundedAnswer = (
    over: Partial<GenerateAnswer> = {},
  ): GenerateAnswer => ({
    finishReason: 'stop',
    object: {
      suggestions: [
        row({
          field: 'recipientStatus',
          value: 'taxable_business',
          reason:
            'The buyer in the document is our own VAT-registered organization.',
          evidence: [
            { source: 'document', reference: 'Buyer | **Acme OÜ**' },
            { source: 'organization', reference: 'vat_registered' },
          ],
        }),
        row({
          field: 'supplyType',
          value: 'services',
          reason: 'The line describes a consulting service.',
          evidence: [{ source: 'document', reference: 'Service | consulting' }],
        }),
      ],
    },
    ...over,
  });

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
    if (error) throw error;
    await setOrganization();

    generate = jest.fn(async () => groundedAnswer());
    ocrRead = jest.fn(async () => ({ ok: true, markdown: DOCUMENT_MARKDOWN }));
    moduleRef = await Test.createTestingModule({
      providers: [
        TaxFactSuggestionService,
        { provide: KYSELY_MODULE_CONNECTION_TOKEN(), useValue: db },
        {
          provide: MastraService,
          useValue: {
            buildTaxFactSuggestionAgent: async () => ({ generate }),
          },
        },
        { provide: OcrService, useValue: { readPersistedMarkdown: ocrRead } },
      ],
    }).compile();
    service = moduleRef.get(TaxFactSuggestionService);
  });

  afterEach(async () => {
    await moduleRef.close();
    await db.destroy();
  });

  it('returns grounded suggestions, the captured expense context, and writes nothing', async () => {
    const expenseId = await insertExpense({ document_id: 1 });
    const before = await snapshot();

    const result = await service.suggest(expenseId);
    const after = await snapshot();

    expect(result.suggestions.map((s) => s.field)).toEqual([
      'recipientStatus',
      'supplyType',
    ]);
    expect(result.unavailableReason).toBeUndefined();
    // The response carries the SAVED facts it was computed from (no revision).
    expect(result.expenseContext).toEqual({
      id: expenseId,
      document_id: 1,
      supplier_id: null,
      category: 'software',
      gross_amount: 10000,
      vat_amount: 0,
      currency: 'EUR',
      tax_point_date: '2026-11-20',
      status: 'draft',
      service_place_rule: null,
      place_of_supply_country: null,
      eu_vat_facts: null,
    });
    expect(result.expenseContext).not.toHaveProperty('updated_at');
    // Only the organization values actually cited are echoed to the operator.
    expect(result.organizationEvidence).toEqual({ vat_registered: true });
    // Suggestions are not facts: every stored table is unchanged.
    expect(after).toEqual(before);
  });

  it('tolerates markdown emphasis, pipes and whitespace when verifying a quote', async () => {
    const expenseId = await insertExpense({ document_id: 1 });
    generate.mockResolvedValue({
      finishReason: 'stop',
      object: {
        suggestions: [
          row({
            field: 'supplyType',
            value: 'services',
            reason: 'Consulting service.',
            // Line breaks, a pipe and ** markers: normalized, still the same text.
            evidence: [
              { source: 'document', reference: '| Service |*\n* consulting |' },
            ],
          }),
        ],
      },
    });
    const result = await service.suggest(expenseId);
    expect(result.suggestions).toHaveLength(1);
    expect(result.suggestions[0].value).toBe('services');
  });

  it('omits an unverifiable suggestion instead of failing the valid ones', async () => {
    const expenseId = await insertExpense({ document_id: 1 });
    generate.mockResolvedValue({
      finishReason: 'stop',
      object: {
        suggestions: [
          row({
            field: 'supplyType',
            value: 'services',
            reason: 'Consulting service.',
            evidence: [
              { source: 'document', reference: 'Service | consulting' },
            ],
          }),
          row({
            field: 'receivingEstablishmentCountry',
            value: 'EE',
            reason: 'Our organization is in Estonia.',
            evidence: [
              // No buyer identity in this quote → cannot attribute the buyer.
              { source: 'document', reference: 'Total | EUR 100.00' },
            ],
          }),
        ],
      },
    });
    const result = await service.suggest(expenseId);
    expect(result.suggestions.map((s) => s.field)).toEqual(['supplyType']);
    expect(result.unavailableReason).toBeUndefined();
  });

  it('returns an honest unavailableReason when every suggestion is unverifiable', async () => {
    const expenseId = await insertExpense({ document_id: 1 });
    generate.mockResolvedValue({
      finishReason: 'stop',
      object: {
        suggestions: [
          row({
            field: 'supplyType',
            value: 'goods',
            reason: 'Not in the document.',
            evidence: [
              { source: 'document', reference: 'I could not read this' },
            ],
          }),
        ],
      },
    });
    const result = await service.suggest(expenseId);
    expect(result.suggestions).toEqual([]);
    expect(result.unavailableReason).toMatch(/could not be verified/i);
    // The honest empty answer still identifies the saved facts it is about.
    expect(result.expenseContext.id).toBe(expenseId);
  });

  it('requires the buyer to be OUR organization before recipient/country suggestions', async () => {
    const expenseId = await insertExpense({ document_id: 1 });
    // The quote is real but does not identify our organization as the buyer.
    generate.mockResolvedValue({
      finishReason: 'stop',
      object: {
        suggestions: [
          row({
            field: 'recipientStatus',
            value: 'taxable_business',
            reason: 'The document states a taxable business.',
            evidence: [
              {
                source: 'document',
                reference: 'Buyer | **Acme OÜ**'.replace(
                  'Acme OÜ',
                  'Someone Else',
                ),
              },
            ],
          }),
        ],
      },
    });
    const result = await service.suggest(expenseId);
    expect(result.suggestions).toEqual([]);
    expect(result.unavailableReason).toMatch(/could not be verified/i);
  });

  it('accepts a buyer quote that carries the VAT number instead of the name', async () => {
    const expenseId = await insertExpense({ document_id: 1 });
    ocrRead.mockResolvedValue({
      ok: true,
      markdown: 'Buyer VAT: EE123456789\nService consulting',
    });
    generate.mockResolvedValue({
      finishReason: 'stop',
      object: {
        suggestions: [
          row({
            field: 'recipientStatus',
            value: 'taxable_business',
            reason: 'The buyer is our VAT-registered organization.',
            evidence: [
              { source: 'document', reference: 'Buyer VAT: EE123456789' },
              { source: 'organization', reference: 'vat_registered' },
            ],
          }),
        ],
      },
    });
    const result = await service.suggest(expenseId);
    expect(result.suggestions).toHaveLength(1);

    // Entity VAT/registration data alone is NOT buyer evidence: with no
    // document identity, the suggestion is omitted.
    generate.mockResolvedValue({
      finishReason: 'stop',
      object: {
        suggestions: [
          row({
            field: 'recipientStatus',
            value: 'taxable_business',
            reason: 'VAT-registered organization.',
            evidence: [{ source: 'organization', reference: 'vat_registered' }],
          }),
        ],
      },
    });
    const orgOnly = await service.suggest(expenseId);
    expect(orgOnly.suggestions).toEqual([]);
    expect(orgOnly.unavailableReason).toMatch(/could not be verified/i);
  });

  it('requires a cited organization country to equal the proposed country', async () => {
    const expenseId = await insertExpense({ document_id: 1 });
    ocrRead.mockResolvedValue({
      ok: true,
      markdown: 'Bill to Acme OÜ\nServices provided remotely',
    });
    const suggestion = (value: string) =>
      row({
        field: 'receivingEstablishmentCountry',
        value,
        reason: 'Our organization is in Estonia.',
        evidence: [
          { source: 'document', reference: 'Bill to Acme OÜ' },
          { source: 'organization', reference: 'country' },
        ],
      });
    generate.mockResolvedValue({
      finishReason: 'stop',
      object: { suggestions: [suggestion('DE')] },
    });
    const mismatch = await service.suggest(expenseId);
    expect(mismatch.suggestions).toEqual([]);

    generate.mockResolvedValue({
      finishReason: 'stop',
      object: { suggestions: [suggestion('EE')] },
    });
    const match = await service.suggest(expenseId);
    expect(match.suggestions).toHaveLength(1);
  });

  it('drops a suggestion quoting less than 8 substantive characters', async () => {
    const expenseId = await insertExpense({ document_id: 1 });
    // The schema itself refuses a short quote — a clearly invalid answer.
    generate.mockResolvedValue({
      finishReason: 'stop',
      object: {
        suggestions: [
          row({
            field: 'supplyType',
            value: 'services',
            reason: 'Too short a quote.',
            evidence: [{ source: 'document', reference: 'Serv' }],
          }),
        ],
      },
    });
    await expect(service.suggest(expenseId)).rejects.toMatchObject({
      status: 502,
      response: expect.objectContaining({
        code: 'tax_suggestions_invalid_output',
      }),
    });
  });

  it('filters recorded concrete facts but keeps an "unknown" recipient suggestable', async () => {
    const expenseId = await insertExpense({
      document_id: 1,
      eu_vat_facts: JSON.stringify({ recipientStatus: 'unknown' }),
    });
    const result = await service.suggest(expenseId);
    expect(result.suggestions.map((s) => s.field)).toEqual([
      'recipientStatus',
      'supplyType',
    ]);

    const recordedId = await insertExpense({
      document_id: 1,
      eu_vat_facts: JSON.stringify({ supplyType: 'services' }),
    });
    const again = await service.suggest(recordedId);
    expect(again.suggestions.map((s) => s.field)).toEqual(['recipientStatus']);

    // A recorded value (including a boolean) is not replaced even if the
    // model suggests a different one — the recorded fact is dropped, never
    // contradicted.
    const bothId = await insertExpense({
      document_id: 1,
      eu_vat_facts: JSON.stringify({
        recipientStatus: 'unknown',
        supplyType: 'goods',
      }),
    });
    const kept = await service.suggest(bothId);
    expect(kept.suggestions.map((s) => s.field)).toEqual(['recipientStatus']);
  });

  it('says why when the persisted OCR is unavailable and never calls the model', async () => {
    const expenseId = await insertExpense({ document_id: 7 });
    ocrRead.mockResolvedValue({
      ok: false,
      reason: 'missing',
      detail: 'no artifact',
    });
    const result = await service.suggest(expenseId);
    expect(result.suggestions).toEqual([]);
    expect(result.unavailableReason).toMatch(
      /persisted OCR evidence is missing/i,
    );
    expect(result.expenseContext.document_id).toBe(7);
    expect(generate).not.toHaveBeenCalled();
  });

  it('refuses a stale answer when the saved facts moved during the model call', async () => {
    const expenseId = await insertExpense({ document_id: 1 });
    generate.mockImplementation(async () => {
      await db
        .updateTable('expense')
        .set({ gross_amount: 20000, updated_at: 99 } as never)
        .where('id', '=', expenseId)
        .execute();
      return groundedAnswer();
    });
    await expect(service.suggest(expenseId)).rejects.toMatchObject({
      status: 409,
      response: expect.objectContaining({
        code: 'tax_suggestions_facts_moved',
        retryable: true,
      }),
    });
  });

  it('refuses an invalid stored eu_vat_facts blob instead of guessing {}', async () => {
    const expenseId = await insertExpense({
      document_id: 1,
      eu_vat_facts: '{"supplyType":"bogus"}',
    });
    await expect(service.suggest(expenseId)).rejects.toMatchObject({
      status: 409,
      response: expect.objectContaining({
        code: 'tax_suggestions_stored_facts_invalid',
      }),
    });
    expect(generate).not.toHaveBeenCalled();
  });

  it('uses a dedicated 60-second timeout, not the 10-minute triage budget', async () => {
    const expenseId = await insertExpense({ document_id: 1 });
    const aborted = new AbortController();
    aborted.abort();
    const timeoutSpy = jest
      .spyOn(AbortSignal, 'timeout')
      .mockReturnValue(aborted.signal);
    try {
      await expect(service.suggest(expenseId)).rejects.toMatchObject({
        status: 504,
        response: expect.objectContaining({
          code: 'tax_suggestions_timeout',
          retryable: true,
        }),
      });
      expect(timeoutSpy).toHaveBeenCalledWith(60_000);
    } finally {
      timeoutSpy.mockRestore();
    }
  });

  it('dedupes concurrent callers for the same expense into ONE model call', async () => {
    const expenseId = await insertExpense({ document_id: 1 });
    let release!: (value: unknown) => void;
    generate.mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    const first = service.suggest(expenseId);
    const second = service.suggest(expenseId);
    // Let both callers pass the initial read; they must share ONE generation.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(generate).toHaveBeenCalledTimes(1);
    release(groundedAnswer());
    const [a, b] = await Promise.all([first, second]);
    expect(a).toEqual(b);
    expect(generate).toHaveBeenCalledTimes(1);
    // The guard is released in `finally`: a later request starts a new call
    // (no persistent cache of the answer).
    generate.mockResolvedValue(groundedAnswer());
    await service.suggest(expenseId);
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['content-filter', 'tax_suggestions_model_refused'],
    ['tripwire', 'tax_suggestions_model_failed'],
  ])(
    'maps a %s finish reason to a typed failure',
    async (finishReason, code) => {
      const expenseId = await insertExpense({ document_id: 1 });
      generate.mockResolvedValue({ finishReason });
      await expect(service.suggest(expenseId)).rejects.toMatchObject({
        status: 502,
        response: expect.objectContaining({ code }),
      });
    },
  );

  it('maps a provider error and an invalid output to typed failures', async () => {
    const expenseId = await insertExpense({ document_id: 1 });
    generate.mockResolvedValue({ finishReason: 'stop', error: new Error('x') });
    await expect(service.suggest(expenseId)).rejects.toMatchObject({
      status: 502,
      response: expect.objectContaining({
        code: 'tax_suggestions_model_failed',
      }),
    });
    generate.mockResolvedValue({
      finishReason: 'stop',
      object: {
        suggestions: [{ field: 'supplierEstablishmentCountry', value: 'IE' }],
      },
    });
    await expect(service.suggest(expenseId)).rejects.toMatchObject({
      status: 502,
      response: expect.objectContaining({
        code: 'tax_suggestions_invalid_output',
      }),
    });
  });

  it('404s an unknown expense and 409s a posted one', async () => {
    await expect(service.suggest(999)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    const postedId = await insertExpense({ document_id: 1, status: 'posted' });
    await expect(service.suggest(postedId)).rejects.toMatchObject({
      status: 409,
      response: expect.objectContaining({
        code: 'tax_suggestions_status_unsupported',
      }),
    });
  });

  it('refuses an over-long reason, quote or evidence list as invalid output', async () => {
    const expenseId = await insertExpense({ document_id: 1 });
    const valid = row({
      field: 'supplyType',
      value: 'services',
      reason: 'Consulting service.',
      evidence: [{ source: 'document', reference: 'Service | consulting' }],
    });
    const cases: unknown[] = [
      { ...valid, reason: 'x'.repeat(501) },
      {
        ...valid,
        evidence: [{ source: 'document', reference: 'x'.repeat(2001) }],
      },
      {
        ...valid,
        evidence: Array.from({ length: 9 }, () => ({
          source: 'document',
          reference: 'Service | consulting',
        })),
      },
    ];
    for (const suggestion of cases) {
      generate.mockResolvedValue({
        finishReason: 'stop',
        object: { suggestions: [suggestion] },
      });
      await expect(service.suggest(expenseId)).rejects.toMatchObject({
        status: 502,
        response: expect.objectContaining({
          code: 'tax_suggestions_invalid_output',
        }),
      });
    }
  });

  it('keeps the model contract strict and narrow (three fields, real evidence)', () => {
    expect([...SUGGESTABLE_FIELDS]).toEqual([
      'recipientStatus',
      'receivingEstablishmentCountry',
      'supplyType',
    ]);
    expect([...ORGANIZATION_EVIDENCE_FIELDS]).not.toContain('iban');
    const parse = (value: unknown) => taxFactSuggestionsSchema.safeParse(value);
    expect(
      parse({
        suggestions: [
          row({
            field: 'recipientStatus',
            value: 'taxable_business',
            reason: 'ok',
            evidence: [{ source: 'document', reference: 'Buyer: Acme OÜ' }],
          }),
        ],
      }).success,
    ).toBe(true);
    // Fields outside the first version are refused by the schema.
    for (const field of [
      'businessPurpose',
      'buyerEvidence',
      'supplierEstablishmentCountry',
      'supplierNonEstablishedInPlace',
    ]) {
      expect(
        parse({
          suggestions: [
            row({
              field,
              value: true,
              reason: 'x',
              evidence: [{ source: 'document', reference: 'Buyer: Acme OÜ' }],
            }),
          ],
        }).success,
      ).toBe(false);
    }
    // A short quote is not evidence; an empty list must say why.
    expect(
      parse({
        suggestions: [
          row({
            field: 'supplyType',
            value: 'services',
            reason: 'x',
            evidence: [{ source: 'document', reference: 'Serv' }],
          }),
        ],
      }).success,
    ).toBe(false);
    expect(parse({ suggestions: [] }).success).toBe(false);
    expect(
      parse({ suggestions: [], unavailableReason: 'nothing grounded' }).success,
    ).toBe(true);
  });
});
