import {
  DocumentAnalysisOutcome,
  DocumentAnalysisService,
} from './document-analysis.service';
import { EXTRACTION_STEP, TRIAGE_STEP, pagesMessage } from './session-messages';

const ORG = {
  name: 'Override OÜ',
  vat_registration_number: 'EE102983355',
  registry_code: null,
  iban: null,
  country: 'EE',
};

const PAGES = [{ buffer: Buffer.from('x'), mimeType: 'image/png' as const }];

const triageAnswer = (p: Record<string, unknown> = {}) => ({
  document_class: 'invoice',
  concerns_us: 'yes',
  reason: 'r',
  ...p,
});

const extractionAnswer = (seller: Record<string, unknown> = {}) => ({
  document_type: 'invoice',
  document_number: 'INV-1',
  issue_date: '2026-10-30',
  tax_point_date: null,
  due_date: '2026-11-13',
  currency: 'EUR',
  order_reference: null,
  original_invoice_number: null,
  seller: {
    name: 'OpenAI Ireland',
    registration_number: '123',
    vat_number: 'IE4143435AH',
    country: 'IE',
    address: null,
    iban: null,
    email: null,
    phone: null,
    ...seller,
  },
  buyer: {
    name: null,
    registration_number: null,
    vat_number: null,
    country: null,
    address: null,
    iban: null,
    email: null,
    phone: null,
  },
  lines: [
    {
      description: 'API usage',
      quantity: 1,
      unit: null,
      unit_price: 18468,
      discount: null,
      net: 18468,
      vat_rate_percent: 0,
      vat: 0,
      gross: 18468,
      page: 1,
    },
  ],
  totals: {
    net: 18468,
    vat: 0,
    gross: 18468,
    prepaid: null,
    amount_due: 18468,
    vat_breakdown: [],
  },
  payment: { iban: null, reference: null, status: 'unknown' },
  issues: [],
});

const classificationAnswer = (p: Record<string, unknown> = {}) => ({
  kind: 'new_expense',
  document_type: 'invoice',
  gross_amount: 18468,
  vat_amount: 0,
  tax_point_date: '2026-11-03',
  category: 'software',
  currency: 'EUR',
  supplier_invoice_number: 'QXX',
  confidence: 0.9,
  supplier_proposal: {
    mode: 'create',
    create_name: 'OpenAI Ireland',
    create_country: 'IE',
    create_registration_key: 'IE4143435AH',
    create_email: null,
    create_phone: null,
    create_address: null,
  },
  document_vat_marking: null,
  line_categories: [
    { line_index: 0, category: 'software', confidence: 0.9, explanation: 'e' },
  ],
  ...p,
});

const setup = () => {
  const generate = jest.fn();
  const mastra = {
    buildDocumentAnalysisAgent: jest.fn(async () => ({ generate })),
    resolveSupplierContext: jest.fn(async () => ({
      supplier: { resolution: 'unmatched' as const },
      classificationMemory: [],
    })),
    resolveDocumentAnalysisClassification: jest.fn(async () => ({
      rules: 'RULES',
      categoryKeys: ['software', 'other'],
    })),
  };
  const pages = { pagesFor: jest.fn(), pagesOf: jest.fn() };
  const organizations = {
    getOrganization: jest.fn(async () => ORG),
  };
  const service = new DocumentAnalysisService(
    mastra as never,
    pages as never,
    organizations as never,
  );
  const reply = (object: unknown, finishReason = 'stop') => ({
    object,
    text: JSON.stringify(object),
    finishReason,
    usage: {},
  });
  return { service, mastra, generate, reply };
};

const classified = (outcome: DocumentAnalysisOutcome) => {
  if (!outcome.ok || outcome.status !== 'classified') {
    throw new Error(`expected classified, got ${JSON.stringify(outcome)}`);
  }
  return outcome;
};

const failure = (outcome: DocumentAnalysisOutcome) => {
  if (outcome.ok) throw new Error('expected a failure outcome');
  return outcome;
};

describe('DocumentAnalysisService.analysePages — the session', () => {
  it('runs triage, extraction and classification into a classified result', async () => {
    const { service, mastra, generate, reply } = setup();
    generate
      .mockResolvedValueOnce(reply(triageAnswer()))
      .mockResolvedValueOnce(reply(extractionAnswer()))
      .mockResolvedValueOnce(reply(classificationAnswer()));

    const outcome = classified(await service.analysePages(PAGES));

    expect(outcome.direction).toBe('incoming');
    expect(outcome.result.gross_amount).toBe(18468);
    expect(outcome.lineCategories).toHaveLength(1);
    expect(outcome.trace.steps.map((s) => s.step)).toEqual([
      'triage',
      'extraction',
      'classification',
    ]);
    expect(mastra.resolveSupplierContext).toHaveBeenNthCalledWith(1, {
      registrationKey: 'IE4143435AH',
      country: 'IE',
    });
  });

  it('looks the seller up by VAT number, then by registry number when unmatched', async () => {
    const { service, mastra, generate, reply } = setup();
    generate
      .mockResolvedValueOnce(reply(triageAnswer()))
      .mockResolvedValueOnce(reply(extractionAnswer()))
      .mockResolvedValueOnce(reply(classificationAnswer()));

    await service.analysePages(PAGES);

    expect(mastra.resolveSupplierContext).toHaveBeenCalledTimes(2);
    expect(mastra.resolveSupplierContext).toHaveBeenNthCalledWith(2, {
      registrationKey: '123',
      country: 'IE',
    });
  });

  it('appends each step to the same conversation so the prefix stays stable', async () => {
    const { service, generate, reply } = setup();
    generate
      .mockResolvedValueOnce(reply(triageAnswer()))
      .mockResolvedValueOnce(reply(extractionAnswer()))
      .mockResolvedValueOnce(reply(classificationAnswer()));

    await service.analysePages(PAGES);

    const messagesOf = (call: number): unknown[] =>
      generate.mock.calls[call][0] as unknown[];
    const triage = messagesOf(0);
    const extraction = messagesOf(1);
    const classification = messagesOf(2);

    expect(triage).toHaveLength(2);
    expect(triage[0]).toEqual(pagesMessage(PAGES));
    expect(triage[1]).toEqual({ role: 'user', content: TRIAGE_STEP });
    expect(extraction).toHaveLength(4);
    expect(extraction.slice(0, 2)).toEqual(triage);
    expect(extraction[2]).toMatchObject({ role: 'assistant' });
    expect(extraction[3]).toEqual({ role: 'user', content: EXTRACTION_STEP });
    expect(classification).toHaveLength(6);
    expect(classification[4]).toMatchObject({ role: 'assistant' });
    expect(classification[5]).toMatchObject({ role: 'user' });
    expect(JSON.stringify(classification[5])).toContain('RULES');
  });

  it('stops after triage when the file is not a business document', async () => {
    const { service, generate, reply } = setup();
    generate.mockResolvedValueOnce(
      reply(
        triageAnswer({ document_class: 'not_business', concerns_us: 'no' }),
      ),
    );

    const outcome = await service.analysePages(PAGES);

    expect(outcome).toMatchObject({
      ok: true,
      status: 'early-exit',
      reason: 'not_business',
    });
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it('gives up after two invalid triage answers', async () => {
    const { service, generate, reply } = setup();
    generate.mockResolvedValue(reply({}));

    const outcome = failure(await service.analysePages(PAGES));

    expect(outcome.category).toBe('invalid-output');
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it('classifies our own document as an outgoing invoice without a supplier lookup', async () => {
    const { service, mastra, generate, reply } = setup();
    generate
      .mockResolvedValueOnce(reply(triageAnswer()))
      .mockResolvedValueOnce(
        reply(extractionAnswer({ vat_number: ORG.vat_registration_number })),
      )
      .mockResolvedValueOnce(
        reply(
          classificationAnswer({
            kind: 'new_sales_invoice',
            supplier_proposal: undefined,
          }),
        ),
      );

    const outcome = classified(await service.analysePages(PAGES));

    expect(outcome.direction).toBe('outgoing');
    expect(mastra.resolveSupplierContext).not.toHaveBeenCalled();
  });

  it('retries a classification the reconciliation rejects and keeps it out of the conversation', async () => {
    const { service, generate, reply } = setup();
    generate
      .mockResolvedValueOnce(reply(triageAnswer()))
      .mockResolvedValueOnce(reply(extractionAnswer()))
      .mockResolvedValueOnce(
        reply(
          classificationAnswer({
            supplier_proposal: {
              mode: 'match',
              match_entity_id: 5,
              observed_country: 'IE',
              observed_registration_key: 'IE4143435AH',
            },
          }),
        ),
      )
      .mockResolvedValueOnce(reply(classificationAnswer()));

    const outcome = classified(await service.analysePages(PAGES));

    expect(outcome.trace.steps).toHaveLength(4);
    expect(outcome.trace.steps[2].rejected).toBe(
      'Model proposed an existing supplier without a deterministic match',
    );
    expect(generate.mock.calls[3][0]).toHaveLength(6);
  });

  it('fails with context-failed when the supplier lookup throws', async () => {
    const { service, mastra, generate, reply } = setup();
    mastra.resolveSupplierContext.mockRejectedValue(new Error('db down'));
    generate
      .mockResolvedValueOnce(reply(triageAnswer()))
      .mockResolvedValueOnce(reply(extractionAnswer()));

    const outcome = failure(await service.analysePages(PAGES));

    expect(outcome.category).toBe('context-failed');
  });

  it('fails with model-refusal when the model declines the triage', async () => {
    const { service, generate, reply } = setup();
    generate.mockResolvedValueOnce(reply(triageAnswer(), 'content-filter'));

    const outcome = failure(await service.analysePages(PAGES));

    expect(outcome.category).toBe('model-refusal');
  });

  it('fails with agent-unavailable when the agent cannot be built', async () => {
    const { service, mastra, generate } = setup();
    mastra.buildDocumentAnalysisAgent.mockRejectedValue(
      new Error('no endpoint'),
    );

    const outcome = failure(await service.analysePages(PAGES));

    expect(outcome.category).toBe('agent-unavailable');
    expect(generate).not.toHaveBeenCalled();
  });
});
