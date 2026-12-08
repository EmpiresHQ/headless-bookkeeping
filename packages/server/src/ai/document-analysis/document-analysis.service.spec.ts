import {
  DocumentAnalysisOutcome,
  DocumentAnalysisService,
} from './document-analysis.service';
import {
  EXTRACTION_STEP,
  SessionMessage,
  TRIAGE_STEP,
  pagesMessage,
} from './session-messages';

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

/** The model's wire answer leaves out what is not printed: no nulls. */
const stripNulls = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(stripNulls);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, v]) => v !== null)
        .map(([k, v]) => [k, stripNulls(v)]),
    );
  }
  return value;
};

/** Wire form: no nulls, except the always-written header facts. */
const toWire = (
  full: Record<string, unknown> & {
    lines: unknown[];
    totals: { gross: number | null; vat: number | null };
  },
) => {
  const wire = stripNulls(full) as Record<string, unknown> & {
    totals: Record<string, unknown>;
  };
  for (const key of [
    'document_number',
    'issue_date',
    'tax_point_date',
    'currency',
    'vat_marking',
  ] as const) {
    wire[key] = full[key];
  }
  wire.lines = (full.lines as { net: unknown; gross: unknown }[]).map(
    (line, i) => ({
      ...(wire.lines as object[])[i],
      net: line.net,
      gross: line.gross,
    }),
  );
  wire.totals.gross = full.totals.gross;
  wire.totals.vat = full.totals.vat;
  return wire;
};

const extractionAnswer = (seller: Record<string, unknown> = {}) =>
  toWire(fullExtraction(seller));

const fullExtraction = (seller: Record<string, unknown> = {}) => ({
  document_type: 'invoice',
  document_number: 'INV-1',
  issue_date: '2026-10-30',
  tax_point_date: null,
  due_date: '2026-11-13',
  currency: 'EUR',
  order_reference: null,
  original_invoice_number: null,
  vat_marking: null,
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
  category: 'software',
  confidence: 0.9,
  service_place_rule: null,
  place_of_supply_country: null,
  eu_vat_facts: null,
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
    documentAnalysisCategoryKeys: jest.fn(async () => ['software', 'other']),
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

  it('sends the extraction back once when the lines do not add up to the total', async () => {
    const { service, generate, reply } = setup();
    const off = fullExtraction();
    off.totals.gross = 20000;
    generate
      .mockResolvedValueOnce(reply(triageAnswer()))
      .mockResolvedValueOnce(reply(toWire(off)))
      .mockResolvedValueOnce(reply(extractionAnswer()))
      .mockResolvedValueOnce(reply(classificationAnswer()));

    const outcome = classified(await service.analysePages(PAGES));

    const retry = generate.mock.calls[2][0] as SessionMessage[];
    expect(String(retry[retry.length - 1].content)).toContain(
      'add up to 18468, but totals.gross is 20000',
    );
    expect(outcome.extraction.issues).toEqual([]);
    expect(outcome.result.confidence).toBe(0.9);
  });

  it('keeps a mismatch that survives the re-read as an issue and books nothing unseen', async () => {
    const { service, generate, reply } = setup();
    const off = fullExtraction();
    off.totals.gross = 20000;
    off.totals.amount_due = 20000;
    generate
      .mockResolvedValueOnce(reply(triageAnswer()))
      .mockResolvedValueOnce(reply(toWire(off)))
      .mockResolvedValueOnce(reply(toWire(off)))
      .mockResolvedValueOnce(reply(classificationAnswer()));

    const outcome = classified(await service.analysePages(PAGES));

    expect(outcome.extraction.issues).toEqual([
      expect.objectContaining({ kind: 'contradictory', field: 'totals.gross' }),
    ]);
    expect(outcome.result.gross_amount).toBe(20000);
    expect(outcome.result.confidence).toBe(0);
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
    expect(JSON.stringify(classification[5])).toContain('STEP: classification');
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

  it('retries a classification reply Mastra did not accept as the schema', async () => {
    const { service, generate, reply } = setup();
    const unaccepted = classificationAnswer({ category: 'snacks' });
    generate
      .mockResolvedValueOnce(reply(triageAnswer()))
      .mockResolvedValueOnce(reply(extractionAnswer()))
      // errorStrategy 'warn': no object, the raw reply only.
      .mockResolvedValueOnce({
        ...reply(unaccepted),
        object: undefined,
      })
      .mockResolvedValueOnce(reply(classificationAnswer()));

    const outcome = classified(await service.analysePages(PAGES));

    const attempts = outcome.trace.steps.filter(
      (s) => s.step === 'classification',
    );
    expect(attempts).toHaveLength(2);
    expect(attempts[0].rejected).toContain('category');
    expect(generate.mock.calls[2][1]).toMatchObject({
      structuredOutput: { errorStrategy: 'warn' },
    });
    // The retry shows the rejected answer and why, after the step message;
    // the request is otherwise the first attempt's, so its prefix is cached.
    const first = generate.mock.calls[2][0] as SessionMessage[];
    const retry = generate.mock.calls[3][0] as SessionMessage[];
    expect(retry.slice(0, first.length)).toEqual(first);
    expect(retry).toHaveLength(first.length + 2);
    expect(retry[first.length]).toMatchObject({ role: 'assistant' });
    expect(retry[first.length + 1].content).toContain('category:');
  });

  it('shows a reconciliation rejection back to the model on the retry', async () => {
    const { service, generate, reply } = setup();
    generate
      .mockResolvedValueOnce(reply(triageAnswer()))
      .mockResolvedValueOnce(reply(extractionAnswer()))
      .mockResolvedValue(reply(classificationAnswer({ category: null })));

    const outcome = failure(await service.analysePages(PAGES));

    expect(outcome.category).toBe('invalid-output');
    expect(generate).toHaveBeenCalledTimes(2 + 3);
    const last = generate.mock.calls[4][0] as SessionMessage[];
    expect(String(last[last.length - 1].content)).toMatch(
      /^That answer was rejected/,
    );
  });

  it('reads a born-digital text input without any image', async () => {
    const { service, generate, reply } = setup();
    generate
      .mockResolvedValueOnce(reply(triageAnswer()))
      .mockResolvedValueOnce(reply(extractionAnswer()))
      .mockResolvedValueOnce(reply(classificationAnswer()));

    const outcome = classified(
      await service.analyseInput({
        kind: 'text',
        text: 'Invoice QXXLW4HY-0005',
        pageCount: 1,
      }),
    );

    expect(outcome.trace).toMatchObject({ source: 'text', pages: 1 });
    const first = (generate.mock.calls[0][0] as { content: unknown }[])[0];
    expect(typeof first.content).toBe('string');
    expect(first.content).toContain('Invoice QXXLW4HY-0005');
  });

  it('classifies our own document as an outgoing invoice without a supplier lookup', async () => {
    const { service, mastra, generate, reply } = setup();
    generate
      .mockResolvedValueOnce(reply(triageAnswer()))
      .mockResolvedValueOnce(
        reply(extractionAnswer({ vat_number: ORG.vat_registration_number })),
      )
      .mockResolvedValueOnce(
        reply(classificationAnswer({ category: null, line_categories: [] })),
      );

    const outcome = classified(await service.analysePages(PAGES));

    expect(outcome.direction).toBe('outgoing');
    expect(outcome.result.kind).toBe('new_sales_invoice');
    // The fixture prints no buyer: no customer to propose.
    expect(outcome.result.customer_proposal).toBeUndefined();
    expect(mastra.resolveSupplierContext).not.toHaveBeenCalled();
  });

  it('keeps a rejection short: no list of allowed enum values', async () => {
    const { service, generate, reply } = setup();
    generate
      .mockResolvedValueOnce(reply(triageAnswer()))
      .mockResolvedValueOnce(reply(extractionAnswer({ country: 'Ireland' })))
      .mockResolvedValueOnce(reply(extractionAnswer()))
      .mockResolvedValueOnce(reply(classificationAnswer()));

    const outcome = classified(await service.analysePages(PAGES));

    expect(outcome.trace.steps[1].rejected).toBe(
      'seller.country: not one of the allowed values',
    );
    const retry = generate.mock.calls[2][0] as SessionMessage[];
    expect(String(retry[retry.length - 1].content).length).toBeLessThan(400);
  });

  it('asks again, with the reason, when a purchase gets no category', async () => {
    const { service, generate, reply } = setup();
    generate
      .mockResolvedValueOnce(reply(triageAnswer()))
      .mockResolvedValueOnce(reply(extractionAnswer()))
      .mockResolvedValueOnce(reply(classificationAnswer({ category: null })))
      .mockResolvedValueOnce(reply(classificationAnswer()));

    const outcome = classified(await service.analysePages(PAGES));

    expect(outcome.trace.steps[2].rejected).toContain('category is null');
    const retry = generate.mock.calls[3][0] as SessionMessage[];
    expect(retry.slice(0, 6)).toEqual(generate.mock.calls[2][0]);
    expect(retry).toHaveLength(8);
    expect(String(retry[7].content)).toContain('choose the closest category');
  });

  it('assembles the Pass 2 result from the extraction and the judgement', async () => {
    const { service, generate, reply } = setup();
    generate
      .mockResolvedValueOnce(reply(triageAnswer()))
      .mockResolvedValueOnce(
        reply({ ...extractionAnswer(), vat_marking: 'Reverse charge' }),
      )
      .mockResolvedValueOnce(reply(classificationAnswer()));

    const { result } = classified(await service.analysePages(PAGES));

    expect(result).toMatchObject({
      kind: 'new_expense',
      document_type: 'invoice',
      gross_amount: 18468,
      vat_amount: 0,
      currency: 'EUR',
      category: 'software',
      document_vat_marking: 'Reverse charge',
      supplier_proposal: {
        mode: 'create',
        create_country: 'IE',
        create_registration_key: 'IE4143435AH',
      },
    });
  });

  it('fails as evidence-invalid, without retrying, when the document prints no total', async () => {
    const { service, generate, reply } = setup();
    const full = fullExtraction();
    generate
      .mockResolvedValueOnce(reply(triageAnswer()))
      .mockResolvedValueOnce(
        reply(toWire({ ...full, totals: { ...full.totals, gross: null } })),
      )
      .mockResolvedValueOnce(reply(classificationAnswer()));

    const outcome = failure(await service.analysePages(PAGES));

    expect(outcome.category).toBe('evidence-invalid');
    expect(generate).toHaveBeenCalledTimes(3);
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
