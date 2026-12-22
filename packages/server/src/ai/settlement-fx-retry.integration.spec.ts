import { Test, TestingModule } from '@nestjs/testing';
import { KYSELY_MODULE_CONNECTION_TOKEN } from 'nestjs-kysely';
import { Kysely, SqliteDialect } from 'kysely';
import { Migrator } from 'kysely/migration';
import SqliteDb from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { AppModule } from '../app.module';
import { Database } from '../database/types';
import { migrations } from '../database/migrations';
import { DOCUMENT_STORAGE_ROOT } from '../documents/document-storage.service';
import { DocumentsService } from '../documents/documents.service';
import { DocumentTranscriber } from '../triage/document-transcriber.port';
import { triageResultSchema } from '../triage/types';
import { Pass2AgentService, Pass2Outcome } from './pass2-agent.service';
import { IntakeWorkflowService } from './intake-workflow.service';
import { MastraService } from './mastra.service';
import { fauxMastraService } from '../../test/faux-mastra.service';
import { FixtureFxRateSource } from '../../test/fx-fixtures';
import { FX_RATE_SOURCE } from '../fx/fx-rate.types';
import { ExpensesService } from '../expenses/expenses.service';
import { EntitiesService } from '../entities/entities.service';
import { ApprovalsService } from '../approvals/approvals.service';
import { VoucherRepository } from '../ledger/voucher/voucher.repository';
import { AuditFindingsService } from '../audit-findings/audit-findings.service';
import { UnresolvedVatTreatmentError } from '../plugins/vat-treatment.errors';
import { VoucherProjectionService } from '../ledger/projection/voucher-projection.service';

/** Real intake, Rules, Policy and SQLite. Only OCR/LLM and the rate authority
 * are fixtures. Module compilation without app.init keeps queue timing out of
 * the test: the same public retry/process methods are driven synchronously.
 */
describe('FX-held intake and retry (#403 RED)', () => {
  let module: TestingModule;
  let db: Kysely<Database>;
  let root: string;
  let documents: DocumentsService;
  let workflow: IntakeWorkflowService;
  let expenses: ExpensesService;
  let approvals: ApprovalsService;
  let vouchers: VoucherRepository;
  let rates: FixtureFxRateSource;
  let classification: Pass2Outcome;

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'fx403-retry-'));
    const sqlite = new SqliteDb(':memory:');
    sqlite.pragma('foreign_keys = ON');
    db = new Kysely<Database>({
      dialect: new SqliteDialect({ database: sqlite }),
    });
    const { error } = await new Migrator({
      db,
      provider: { getMigrations: () => Promise.resolve(migrations) },
    }).migrateToLatest();
    if (error) throw error;
    await db
      .updateTable('organization')
      .set({ country: 'EE', base_currency: null })
      .execute();
    // Require human approval, so a successful retry must still traverse Policy.
    await db
      .insertInto('policy_config')
      .values({ key: 'auto_post_enabled', value: 'false', updated_at: 0 })
      .onConflict((oc) => oc.column('key').doUpdateSet({ value: 'false' }))
      .execute();
    rates = new FixtureFxRateSource([], 'ECB', ['DKK']);
    module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(KYSELY_MODULE_CONNECTION_TOKEN())
      .useValue(db)
      .overrideProvider(DOCUMENT_STORAGE_ROOT)
      .useValue(root)
      .overrideProvider(MastraService)
      .useValue(fauxMastraService)
      .overrideProvider(Pass2AgentService)
      .useValue({ classify: async () => classification })
      .overrideProvider(DocumentTranscriber)
      .useValue({
        transcribe: async () => ({
          ok: true,
          markdown: 'Synthetic DKK receipt #403',
        }),
      })
      .overrideProvider(FX_RATE_SOURCE)
      .useValue(rates)
      .compile();
    documents = module.get(DocumentsService);
    workflow = module.get(IntakeWorkflowService);
    expenses = module.get(ExpensesService);
    approvals = module.get(ApprovalsService);
    vouchers = module.get(VoucherRepository);
    // Domestic supplier deliberately isolates retry from cross-border VAT.
    const supplier = await module.get(EntitiesService).onboard({
      role: 'supplier',
      name: 'Synthetic FX supplier',
      country: 'EE',
      registrationKey: 'EE100000003',
      goodsVsServices: 'services',
    });
    classification = {
      ok: true,
      result: triageResultSchema.parse({
        kind: 'new_expense',
        document_type: 'receipt',
        gross_amount: 6000,
        vat_amount: 0,
        currency: 'DKK',
        tax_point_date: '2026-06-19',
        category: 'software',
        confidence: 0.99,
        supplier_invoice_number: 'FX-403',
        supplier_proposal: { mode: 'match', match_entity_id: supplier.id },
      }),
    };
  });
  afterEach(async () => {
    await module?.close();
    await db?.destroy();
    rmSync(root, { recursive: true, force: true });
  });
  async function heldReceipt() {
    const upload = await documents.upload({
      buffer: Buffer.from('FX403 synthetic receipt'),
      filename: 'fx403.pdf',
      mimeType: 'application/pdf',
      channel: 'upload',
      sourceIdentifier: null,
    });
    expect(await workflow.process(upload.document.id)).toMatchObject({
      status: 'needs_triage',
    });
    expect(await vouchers.getVouchers()).toEqual([]);
    return upload.document.id;
  }

  it('holds a missing rate with actionable currency/date information and no invented posting', async () => {
    const id = await heldReceipt();
    const findings = await module.get(AuditFindingsService).list();
    expect(findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          description: expect.stringMatching(/DKK.*EUR/),
        }),
      ]),
    );
    expect(findings.some((f) => f.description.includes('2026-06-19'))).toBe(
      true,
    );
    expect(
      findings.some((f) => f.description.includes('Unexpected error')),
    ).toBe(false);
    expect(await documents.getById(id)).toMatchObject({
      status: 'needs_triage',
    });
    expect(await expenses.getExpenses()).toEqual([
      expect.objectContaining({
        currency: 'DKK',
        gross_amount: 6000,
        status: 'draft',
      }),
    ]);
  });

  it('control: a fresh DKK receipt with an available reference rate reaches normal approval', async () => {
    rates.publish({ quoteCurrency: 'DKK', rateDate: '2026-06-19', rate: 7.5 });
    const upload = await documents.upload({
      buffer: Buffer.from('fresh FX403 receipt'),
      filename: 'fresh.pdf',
      mimeType: 'application/pdf',
      channel: 'upload',
      sourceIdentifier: null,
    });
    await workflow.process(upload.document.id);
    expect(await expenses.getExpenses()).toEqual([
      expect.objectContaining({
        status: 'pending',
        currency: 'DKK',
        gross_amount: 6000,
      }),
    ]);
    expect(await approvals.listPendingApprovals()).toHaveLength(1);
    expect(await vouchers.getVouchers()).toEqual([]);
  });

  it('reuses the failed draft after rate resolution, retains its attachment and queues approval exactly once', async () => {
    const id = await heldReceipt();
    const [original] = await expenses.getExpenses();
    const attachment = await documents.getFile(id);
    // Synthetic reference observation, deliberately distinct from bank rate.
    rates.publish({ quoteCurrency: 'DKK', rateDate: '2026-06-19', rate: 7.5 });
    expect(await documents.reprocessDocument(id)).toMatchObject({
      requeued: true,
    });
    await workflow.process(id);
    expect(await expenses.getExpenses()).toEqual([
      expect.objectContaining({
        id: original.id,
        document_id: id,
        currency: 'DKK',
        gross_amount: 6000,
        status: 'pending',
      }),
    ]);
    expect(await documents.getFile(id)).toEqual(attachment);
    expect(await approvals.listPendingApprovals()).toHaveLength(1);
    expect(await vouchers.getVouchers()).toEqual([]);
    await documents.reprocessDocument(id);
    await workflow.process(id);
    expect(await expenses.getExpenses()).toHaveLength(1);
    expect(await approvals.listPendingApprovals()).toHaveLength(1);
    expect(await vouchers.getVouchers()).toEqual([]);
  });

  it('repeated retries while the reference source is unavailable never multiply drafts or approvals', async () => {
    // No supplier allows the test to distinguish true retry identity from the
    // supplier+invoice duplicate heuristic accidentally blocking a second row.
    if (!classification.ok) throw new Error('fixture');
    classification.result.supplier_proposal = undefined;
    const id = await heldReceipt();
    const [original] = await expenses.getExpenses();
    for (let attempt = 0; attempt < 2; attempt++) {
      await documents.reprocessDocument(id);
      await workflow.process(id);
    }
    expect(await expenses.getExpenses()).toEqual([
      expect.objectContaining({ id: original.id, status: 'draft' }),
    ]);
    expect(await approvals.listApprovals()).toEqual([]);
    expect(await vouchers.getVouchers()).toEqual([]);
  });

  it('never reverse-charges a Danish restaurant supply merely because its buyer is Estonian', async () => {
    rates.publish({ quoteCurrency: 'DKK', rateDate: '2026-06-19', rate: 7.5 });
    // A typed domain hold is acceptable until local catering is supported;
    // generating an EU reverse-charge voucher is not.
    const project = module.get(VoucherProjectionService).project(
      {
        category: 'meals',
        grossAmount: 6000,
        vatAmount: 1200,
        currency: 'DKK',
        taxPointDate: '2026-06-19',
        supplierCountry: 'DK',
        goodsVsServices: 'services',
        taxStatus: 'taxable_business',
        supplyType: 'services',
        servicePlaceRule: 'restaurant_catering',
      },
      'purchase',
    );
    const outcome = await project.then(
      (draft) => ({ draft, error: undefined }),
      (error: unknown) => ({ draft: undefined, error }),
    );
    if (outcome.draft) {
      expect(
        outcome.draft.lines.some((line) =>
          line.vat_code?.includes('REVERSE_CHARGE'),
        ),
      ).toBe(false);
    } else {
      expect(outcome.error).toBeInstanceOf(UnresolvedVatTreatmentError);
    }
  });
});
