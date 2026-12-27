/**
 * Runs real document files through the vision document-analysis session
 * (ADR-0046) and, with --legacy, through today's OCR + Pass 2 path, and prints
 * what each produced and how long it took. The comparison step of the ADR's
 * migration: results are judged against what a human reads on the document.
 *
 *   AI_BASE_URL=https://llm.example/v1 AI_API_KEY=... AI_MODEL=openai/<model> \
 *   [AI_MODEL_OCR=openai/<ocr-model>] \
 *   ORG_NAME='Example OÜ' ORG_VAT=EE123 ORG_REGISTRY=123 ORG_IBAN=EE... \
 *   npx ts-node --transpile-only scripts/run-document-analysis.ts \
 *     [--legacy] [--json out.jsonl] file.pdf [file.jpg ...]
 *
 * The database is an in-memory SQLite with no suppliers: every seller is
 * "unmatched", as for a first upload. Files are sent to the configured
 * endpoint only.
 */
import { Test } from '@nestjs/testing';
import { Kysely, SqliteDialect } from 'kysely';
import { Migrator } from 'kysely/migration';
import { KYSELY_MODULE_CONNECTION_TOKEN } from 'nestjs-kysely';
import SqliteDb from 'better-sqlite3';
import { appendFileSync, readFileSync } from 'node:fs';
import { basename, extname } from 'node:path';
import { Database } from '../src/database/types';
import { migrations } from '../src/database/migrations';
import { EntitiesService } from '../src/entities/entities.service';
import { ExpensesService } from '../src/expenses/expenses.service';
import { AuditLogService } from '../src/audit-log/audit-log.service';
import { VoucherProjectionService } from '../src/ledger/projection/voucher-projection.service';
import { PluginLoader } from '../src/plugins/plugin-loader.service';
import { NullCountryPlugin } from '../src/plugins/null-country.plugin';
import { EstoniaCountryPlugin } from '../src/plugins/estonia-country.plugin';
import { CurrencyService } from '../src/currency/currency.service';
import { OrganizationService } from '../src/organization/organization.service';
import { OrgContextResolver } from '../src/organization/org-context.resolver';
import { PeriodLockService } from '../src/reporting-periods/period-lock.service';
import { CategoryService } from '../src/categories/category.service';
import { AgentConfigService } from '../src/ai/agent-config.service';
import { MastraService } from '../src/ai/mastra.service';
import { Pass2AgentService } from '../src/ai/pass2-agent.service';
import { DocumentsService } from '../src/documents/documents.service';
import { DocumentPagesService } from '../src/ai/document-analysis/document-pages.service';
import {
  DocumentAnalysisOutcome,
  DocumentAnalysisService,
} from '../src/ai/document-analysis/document-analysis.service';
import { PdfRasterizer } from '../src/triage/pdf-rasterizer';
import { HeicDecoder } from '../src/triage/heic-decoder';
import { ImageScaler } from '../src/triage/image-scaler';
import { PdfTextExtractor } from '../src/triage/pdf-text-extractor';
import { LlmVisionTranscriber } from '../src/triage/llm-vision-transcriber';
import { MimeRoutingTranscriber } from '../src/triage/mime-routing-transcriber';
import { matchesOrgIban } from '../src/intake/iban-match';
import { TriageResult } from '../src/triage/types';
import { fxTestProviders } from '../test/fx-fixtures';

const MIME: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.heic': 'image/heic',
  '.webp': 'image/webp',
};

/** The fields a reviewer compares first (ADR-0046 acceptance). */
function summary(r: TriageResult) {
  const supplier =
    r.supplier_proposal?.mode === 'create'
      ? `${r.supplier_proposal.create_name} [${r.supplier_proposal.create_country}/${r.supplier_proposal.create_registration_key ?? '-'}]`
      : r.supplier_proposal?.mode === 'match'
        ? `entity#${r.supplier_proposal.match_entity_id}`
        : '-';
  return {
    kind: r.kind,
    document_type: r.document_type,
    gross: r.gross_amount,
    vat: r.vat_amount,
    currency: r.currency,
    date: r.tax_point_date,
    number: r.supplier_invoice_number,
    category: r.category,
    supplier,
  };
}

function visionLine(out: DocumentAnalysisOutcome) {
  const ms = [
    `source:${out.trace.source ?? '-'}`,
    ...out.trace.steps.map(
      (s) => `${s.step}${s.rejected ? '✗' : ''}:${Math.round(s.ms / 1000)}s`,
    ),
  ];
  if (!out.ok)
    return {
      status: `FAILED ${out.category}: ${out.detail.slice(0, 160)}`,
      steps: ms,
    };
  if (out.status === 'early-exit') {
    return { status: `EXIT ${out.reason}: ${out.triage.reason}`, steps: ms };
  }
  return {
    status: 'classified',
    direction: out.direction,
    ...summary(out.result),
    lines: out.extraction.lines.length,
    line_categories: out.lineCategories.map((l) => l.category).join(','),
    issues: out.extraction.issues.map((i) => `${i.kind}:${i.field}`).join(','),
    steps: ms,
  };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const legacy = args.includes('--legacy');
  const jsonAt = args.indexOf('--json');
  const jsonOut = jsonAt >= 0 ? args[jsonAt + 1] : null;
  const files = args.filter(
    (a, i) => !a.startsWith('--') && (jsonAt < 0 || i !== jsonAt + 1),
  );
  if (files.length === 0) {
    process.stderr.write(
      'usage: run-document-analysis.ts [--legacy] [--json out.jsonl] files...\n',
    );
    process.exitCode = 2;
    return;
  }

  const rawDb = new SqliteDb(':memory:');
  rawDb.pragma('foreign_keys = ON');
  const db = new Kysely<Database>({
    dialect: new SqliteDialect({ database: rawDb }),
  });
  try {
    const { error } = await new Migrator({
      db,
      provider: { getMigrations: () => Promise.resolve(migrations) },
    }).migrateToLatest();
    if (error)
      throw error instanceof Error ? error : new Error('Migration failed');

    const module = await Test.createTestingModule({
      providers: [
        { provide: KYSELY_MODULE_CONNECTION_TOKEN(), useValue: db },
        // Only pagesOf() is used here; no stored documents are read.
        { provide: DocumentsService, useValue: {} },
        OrganizationService,
        NullCountryPlugin,
        EstoniaCountryPlugin,
        PluginLoader,
        OrgContextResolver,
        CurrencyService,
        VoucherProjectionService,
        EntitiesService,
        AuditLogService,
        ExpensesService,
        PeriodLockService,
        CategoryService,
        AgentConfigService,
        MastraService,
        Pass2AgentService,
        PdfRasterizer,
        HeicDecoder,
        ImageScaler,
        PdfTextExtractor,
        LlmVisionTranscriber,
        MimeRoutingTranscriber,
        DocumentPagesService,
        DocumentAnalysisService,
        ...fxTestProviders(),
      ],
    }).compile();

    const orgs = module.get(OrganizationService);
    await orgs.updateOrganization({
      country: 'EE',
      name: process.env.ORG_NAME ?? null,
      vat_registration_number: process.env.ORG_VAT ?? null,
      registry_code: process.env.ORG_REGISTRY ?? null,
      iban: process.env.ORG_IBAN ?? null,
    });
    const now = Math.floor(Date.now() / 1000);
    const settings: Array<[string, string | undefined]> = [
      ['ai_model', process.env.AI_MODEL],
      ['ai_base_url', process.env.AI_BASE_URL],
      ['ai_api_key', process.env.AI_API_KEY],
      ['ai_model.document_analysis', process.env.AI_MODEL_VISION],
      ['ai_model.ocr', process.env.AI_MODEL_OCR],
    ];
    for (const [key, value] of settings) {
      if (value)
        await db
          .insertInto('setting')
          .values({ key, value, updated_at: now })
          .execute();
    }

    const vision = module.get(DocumentAnalysisService);
    const transcriber = module.get(MimeRoutingTranscriber);
    const pass2 = module.get(Pass2AgentService);
    const org = await orgs.getOrganization();

    for (const file of files) {
      const mimeType =
        MIME[extname(file).toLowerCase()] ?? 'application/octet-stream';
      const buffer = readFileSync(file);
      process.stdout.write(`\n=== ${basename(file)}\n`);

      const t0 = Date.now();
      const out = await vision.analyseFile(buffer, mimeType);
      const visionMs = Date.now() - t0;
      process.stdout.write(
        `vision  ${Math.round(visionMs / 1000)}s  ${JSON.stringify(visionLine(out))}\n`,
      );

      let legacyRecord: unknown = null;
      if (legacy) {
        const t1 = Date.now();
        const ocr = await transcriber.transcribe({
          buffer,
          mimeType,
          filename: basename(file),
        } as never);
        if (!ocr.ok) {
          legacyRecord = {
            status: `OCR FAILED ${ocr.category}: ${ocr.detail}`,
          };
        } else {
          const p2 = await pass2.classify(ocr.markdown, {
            orgContext: {
              name: org.name,
              vatNumber: org.vat_registration_number,
              iban: org.iban,
            },
            directionHint: matchesOrgIban(ocr.markdown, org.iban)
              ? 'outgoing'
              : 'incoming',
          });
          legacyRecord = p2.ok
            ? { status: 'classified', ...summary(p2.result) }
            : { status: `FAILED ${p2.category}: ${p2.detail.slice(0, 160)}` };
        }
        process.stdout.write(
          `legacy  ${Math.round((Date.now() - t1) / 1000)}s  ${JSON.stringify(legacyRecord)}\n`,
        );
      }
      if (jsonOut) {
        appendFileSync(
          jsonOut,
          JSON.stringify({
            file,
            visionMs,
            vision: out,
            legacy: legacyRecord,
          }) + '\n',
        );
      }
    }
    await module.close();
  } finally {
    await db.destroy();
  }
}

void main();
