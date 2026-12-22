import { z } from 'zod';
import { MastraService } from './mastra.service';
import { Pass2AgentService } from './pass2-agent.service';
import {
  RELEVANCE_GATE_CONTRACT,
  triageEvidenceSchema,
} from './triage-context';

const evidence = {
  kind: 'new_expense',
  category: 'software',
  evidence: {
    registrationKey: 'EE100000001',
    name: 'Seller',
    country: 'EE',
    goodsVsServices: 'services',
  },
};
const context = {
  supplier: {
    resolution: 'matched',
    matchEntityId: 37,
    name: 'Seller',
    country: 'EE',
  },
  classificationMemory: [{ category: 'software', count: 2 }],
};
type Turn = { role: 'user' | 'assistant'; content: string };
/** The conversation a mocked generate() call received. */
const turns = (mock: jest.Mock, call = 0) => mock.mock.calls[call][0] as Turn[];
const documentOf = (turn: Turn) =>
  (JSON.parse(turn.content) as { document: string }).document;

const steps = {
  evidence: 'EVIDENCE STEP PROMPT',
  classification: 'CLASSIFICATION STEP PROMPT',
  documentHints: 'DOCUMENT-TYPE GUIDANCE (test)',
  hasCategories: true,
};
const classification = {
  kind: 'new_expense',
  category: 'software',
  gross_amount: 400,
  vat_amount: 0,
  currency: 'EUR',
  tax_point_date: '2026-09-10',
  document_type: 'invoice',
  supplier_proposal: { mode: 'match', match_entity_id: 705731 },
};

describe('failed purchase amount evidence (issue #405)', () => {
  const extract = jest.fn();
  const classify = jest.fn();
  const lookup = jest.fn();
  const factory = {
    buildTriageEnrichmentAgent: jest.fn(),
    buildTriageClassificationAgent: jest.fn(),
    resolveTriageContext: lookup,
    resolveTriageStepInstructions: jest.fn(),
  };
  let service: Pass2AgentService;
  beforeEach(() => {
    jest.resetAllMocks();
    extract.mockResolvedValue({ object: evidence });
    classify.mockResolvedValue({ object: classification });
    lookup.mockResolvedValue(context);
    factory.buildTriageEnrichmentAgent.mockResolvedValue({ generate: extract });
    factory.buildTriageClassificationAgent.mockResolvedValue({
      generate: classify,
    });
    factory.resolveTriageStepInstructions.mockResolvedValue(steps);
    service = new Pass2AgentService(factory as unknown as MastraService);
  });

  it('accepts the document 305 non-accounting response at BOTH SDK and application validation boundaries', async () => {
    const raw = {
      kind: 'not_a_document',
      document_type: 'other',
      gross_amount: 0,
      vat_amount: 0,
      currency: 'EUR',
      tax_point_date: null,
      category: '',
      document_vat_marking: 'not_a_document',
      supplier_invoice_number: null,
      confidence: 0,
      supplier_proposal: null,
      customer_proposal: null,
    };
    classify.mockImplementation(
      async (
        _prompt: string,
        options: { structuredOutput: { schema: z.ZodType } },
      ) => ({
        // Mastra validates here BEFORE Pass2 can normalize the output.
        object: options.structuredOutput.schema.parse(raw),
      }),
    );
    const outcome = await service.classify(
      'Informational Bolt summary, not a tax invoice',
    );
    expect(outcome).toMatchObject({
      ok: true,
      result: {
        kind: 'not_a_document',
        tax_point_date: '',
        gross_amount: 0,
        vat_amount: 0,
      },
    });
    if (outcome.ok) {
      expect(outcome.result.supplier_proposal).toBeUndefined();
      expect(outcome.result.customer_proposal).toBeUndefined();
    }
    expect(classify).toHaveBeenCalledTimes(1);
  });

  it.each(['new_expense', 'new_sales_invoice'])(
    'never accepts a null tax date for %s',
    async (kind) => {
      classify.mockImplementation(
        async (
          _prompt: string,
          options: { structuredOutput: { schema: z.ZodType } },
        ) => ({
          object: options.structuredOutput.schema.parse({
            ...classification,
            kind,
            tax_point_date: null,
          }),
        }),
      );
      expect(
        await service.classify('Invoice with unreadable date'),
      ).toMatchObject({ ok: false });
      expect(classify).toHaveBeenCalledTimes(3);
    },
  );

  it.each([undefined, null, ''])(
    'classifies a missing/empty model purchase total (%p) as evidence-invalid, not invalid-output',
    async (gross) => {
      classify.mockResolvedValue({
        object: { ...classification, gross_amount: gross },
      });
      const outcome = await service.classify(
        'A real purchase invoice whose total the model could not read',
      );
      expect(outcome).toMatchObject({
        ok: false,
        category: 'evidence-invalid',
        cause: 'purchase-total',
      });
      // Plain observed/failed-total reason, not validation-stack detail.
      if (!outcome.ok) {
        expect(outcome.detail).not.toMatch(
          /expected number|Invalid input|path/i,
        );
        expect(outcome.detail).toMatch(/purchase total/i);
      }
    },
  );

  it('keeps GENERIC evidence-schema failures cause-less (ordinary presentation)', async () => {
    // A malformed supplier/country extraction is not a money/total problem:
    // no typed purchase-total cause, so it keeps the ordinary
    // classification-failed presentation downstream.
    extract.mockResolvedValue({
      object: {
        ...evidence,
        evidence: { ...evidence.evidence, country: 'EU' },
      },
    });
    const outcome = await service.classify('receipt');
    expect(outcome).toMatchObject({ ok: false, category: 'evidence-invalid' });
    if (!outcome.ok) {
      expect(outcome.cause).toBeUndefined();
    }
  });

  it('keeps ordinary malformed output in ANOTHER field as invalid-output with retry semantics', async () => {
    classify.mockResolvedValue({
      object: { ...classification, tax_point_date: 12345 },
    });
    const outcome = await service.classify('invoice');
    expect(outcome).toMatchObject({ ok: false, category: 'invalid-output' });
  });

  it('feeds every step the canonical label/value view for glued value-before-label text, as one shared document turn', async () => {
    // The issue #405 columnar invoice: every value glued to the label that
    // FOLLOWS it in one text run. Both the evidence agent input and the
    // final classification prompt must carry the canonical association
    // BEFORE the preserved raw text (a label-anchored reader takes the first
    // `label:` it meets).
    const raw =
      '5001799762Arve number:\n' +
      '02.10.2026Kuupäev:\n' +
      '6221000702446172Viitenumber:\n' +
      '91,00Kokku:';
    await service.classify(raw);

    const evidenceDoc = documentOf(turns(extract)[0]);
    expect(evidenceDoc).toContain('Arve number: 5001799762');
    expect(evidenceDoc).toContain('Kokku: 91,00');
    expect(evidenceDoc.endsWith(raw)).toBe(true);
    expect(evidenceDoc.indexOf('Arve number: 5001799762')).toBeLessThan(
      evidenceDoc.indexOf('5001799762Arve number:'),
    );

    // The classification step reuses the very same document turn.
    expect(turns(classify)[0]).toEqual(turns(extract)[0]);
  });

  it('passes plain text through byte-for-byte when no glued junction exists', async () => {
    await service.classify('Arve number: 5001799763\nKokku: 91,00');
    expect(turns(extract)[0]).toEqual({
      role: 'user',
      content: JSON.stringify({
        document: 'Arve number: 5001799763\nKokku: 91,00',
      }),
    });
  });
});

describe('Pass2 application-owned context', () => {
  const extract = jest.fn();
  const classify = jest.fn();
  const lookup = jest.fn();
  const factory = {
    buildTriageEnrichmentAgent: jest.fn(),
    buildTriageClassificationAgent: jest.fn(),
    resolveTriageContext: lookup,
    resolveTriageStepInstructions: jest.fn(),
  };
  let service: Pass2AgentService;
  beforeEach(() => {
    jest.resetAllMocks();
    extract.mockResolvedValue({ object: evidence });
    classify.mockResolvedValue({ object: classification });
    lookup.mockResolvedValue(context);
    factory.buildTriageEnrichmentAgent.mockResolvedValue({ generate: extract });
    factory.buildTriageClassificationAgent.mockResolvedValue({
      generate: classify,
    });
    factory.resolveTriageStepInstructions.mockResolvedValue(steps);
    service = new Pass2AgentService(factory as unknown as MastraService);
  });

  it('extracts without toolChoice, performs one lookup and passes typed context directly', async () => {
    const result = await service.classify('receipt');
    expect(extract).toHaveBeenCalledWith(
      [
        { role: 'user', content: JSON.stringify({ document: 'receipt' }) },
        {
          role: 'user',
          content: expect.stringContaining('EVIDENCE STEP PROMPT'),
        },
      ],
      {
        structuredOutput: { schema: triageEvidenceSchema },
        modelSettings: { temperature: 0, maxOutputTokens: 4096 },
        abortSignal: expect.any(AbortSignal),
      },
    );
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(lookup).toHaveBeenCalledWith(evidence);
    // The document is NOT repeated: the step carries only the validated
    // evidence and the lookup context, after the document turn.
    const finalStep = turns(classify).at(-1)!;
    expect(finalStep.role).toBe('user');
    expect(
      JSON.parse(finalStep.content.slice(finalStep.content.indexOf('{'))),
    ).toEqual({ extractedEvidence: evidence, lookupContext: context });
    expect(result).toMatchObject({
      ok: true,
      result: {
        supplier_proposal: {
          mode: 'match',
          match_entity_id: 37,
          observed_registration_key: 'EE100000001',
        },
      },
      enrichment: { supplier: { matchEntityId: 37 } },
    });
  });

  it.each([
    undefined,
    {},
    { ...evidence, matchEntityId: 705731 },
    { ...evidence, evidence: { ...evidence.evidence, country: 'Estonia' } },
    { ...evidence, evidence: { ...evidence.evidence, country: 'EU' } },
  ])('rejects malformed/forged evidence before lookup: %j', async (object) => {
    extract.mockResolvedValue({ object });
    expect(await service.classify('receipt')).toMatchObject({
      ok: false,
      category: 'evidence-invalid',
    });
    expect(extract).toHaveBeenCalledTimes(2);
    expect(lookup).not.toHaveBeenCalled();
    expect(classify).not.toHaveBeenCalled();
  });

  it.each([
    undefined,
    {},
    { ...context, supplier: { resolution: 'matched' } },
    { ...context, supplier: { ...context.supplier, matchEntityId: -1 } },
    { ...context, classificationMemory: [{ category: 'software', count: 0 }] },
  ])('fails closed on invalid lookup response: %j', async (response) => {
    lookup.mockResolvedValue(response);
    expect(await service.classify('receipt')).toMatchObject({
      ok: false,
      category: 'context-failed',
    });
    expect(classify).not.toHaveBeenCalled();
  });

  it('distinguishes a failed lookup from an unmatched supplier', async () => {
    lookup.mockRejectedValue(new Error('database unavailable'));
    expect(await service.classify('receipt')).toMatchObject({
      ok: false,
      category: 'context-failed',
    });
    expect(classify).not.toHaveBeenCalled();
  });

  it('holds an unidentified supplier with no country before asking the model to invent one', async () => {
    extract.mockResolvedValue({
      object: {
        ...evidence,
        evidence: {
          ...evidence.evidence,
          country: null,
          registrationKey: null,
        },
      },
    });
    lookup.mockResolvedValue({
      supplier: { resolution: 'unmatched' },
      classificationMemory: [],
    });
    expect(await service.classify('receipt')).toEqual({
      ok: false,
      category: 'context-failed',
      detail: 'Supplier country missing; manual triage required',
    });
    expect(classify).not.toHaveBeenCalled();
  });

  it('rejects a fabricated existing supplier when lookup found no match', async () => {
    lookup.mockResolvedValue({
      supplier: { resolution: 'unmatched' },
      classificationMemory: [],
    });
    expect(await service.classify('receipt')).toMatchObject({
      ok: false,
      category: 'invalid-output',
    });
    expect(classify).toHaveBeenCalledTimes(3);
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it('does not overwrite contradictory final supplier evidence with an earlier match', async () => {
    classify.mockResolvedValue({
      object: {
        ...classification,
        supplier_proposal: {
          mode: 'match',
          match_entity_id: 37,
          observed_registration_key: 'EE999999999',
          observed_country: 'EE',
        },
      },
    });
    expect(await service.classify('receipt')).toMatchObject({
      ok: false,
      category: 'invalid-output',
      detail: 'Final supplier evidence contradicts deterministic lookup',
    });
  });

  it('allows a new supplier proposal without promoting a model ID', async () => {
    lookup.mockResolvedValue({
      supplier: { resolution: 'unmatched' },
      classificationMemory: [],
    });
    classify.mockResolvedValue({
      object: {
        ...classification,
        supplier_proposal: {
          mode: 'create',
          create_name: 'Seller',
          create_country: 'EE',
          create_registration_key: 'EE100000001',
        },
      },
    });
    expect(await service.classify('receipt')).toMatchObject({
      ok: true,
      result: { supplier_proposal: { mode: 'create' } },
    });
  });

  it('rejects a fabricated registration key in a new supplier proposal', async () => {
    lookup.mockResolvedValue({
      supplier: { resolution: 'unmatched' },
      classificationMemory: [],
    });
    classify.mockResolvedValue({
      object: {
        ...classification,
        supplier_proposal: {
          mode: 'create',
          create_name: 'Seller',
          create_country: 'EE',
          create_registration_key: 'EE999999999',
        },
      },
    });
    expect(await service.classify('receipt')).toMatchObject({
      ok: false,
      category: 'invalid-output',
    });
  });

  it('handles Mastra embedded errors as failures, not missing structured output', async () => {
    extract.mockResolvedValue({
      object: undefined,
      error: new Error('provider timeout'),
    });
    expect(await service.classify('receipt')).toMatchObject({
      ok: false,
      category: 'enrichment-failed',
      detail: expect.stringContaining('provider timeout'),
    });
    extract.mockResolvedValue({ object: evidence });
    classify.mockResolvedValue({
      object: undefined,
      error: new Error('provider timeout'),
    });
    expect(await service.classify('receipt')).toMatchObject({
      ok: false,
      category: 'transient',
    });
  });

  it('retries transient extraction, not a whole agent tool loop', async () => {
    extract.mockRejectedValueOnce(new Error('timeout'));
    expect(await service.classify('receipt')).toMatchObject({ ok: true });
    expect(extract).toHaveBeenCalledTimes(2);
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it('reports unavailable agent and exhausted extraction distinctly', async () => {
    factory.buildTriageEnrichmentAgent.mockRejectedValueOnce(
      new Error('no model'),
    );
    expect(await service.classify('receipt')).toMatchObject({
      ok: false,
      category: 'agent-unavailable',
    });
    extract.mockRejectedValue(new Error('timeout'));
    expect(await service.classify('receipt')).toMatchObject({
      ok: false,
      category: 'enrichment-failed',
    });
  });

  it('retries invalid final output with the same retrieved context', async () => {
    classify.mockResolvedValueOnce({ object: {} });
    expect(await service.classify('receipt')).toMatchObject({ ok: true });
    expect(classify).toHaveBeenCalledTimes(2);
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it('allows irrelevant documents but refuses upgrading them to expenses without context', async () => {
    extract.mockResolvedValue({
      object: { ...evidence, kind: 'not_a_document', category: null },
    });
    lookup.mockResolvedValue({
      supplier: { resolution: 'unmatched' },
      classificationMemory: [],
    });
    expect(await service.classify('newsletter')).toMatchObject({
      ok: false,
      category: 'invalid-output',
    });
    classify.mockResolvedValue({
      object: {
        ...classification,
        kind: 'not_a_document',
        category: '',
        supplier_proposal: undefined,
      },
    });
    expect(await service.classify('newsletter')).toMatchObject({
      ok: true,
      result: { kind: 'not_a_document' },
    });
  });

  it.each([{ currency: 'EURO' }, { confidence: 1.5 }, { kind: 'invalid' }])(
    'preserves final schema validation: %j',
    async (invalid) => {
      classify.mockResolvedValue({ object: { ...classification, ...invalid } });
      expect(await service.classify('receipt')).toMatchObject({
        ok: false,
        category: 'invalid-output',
      });
      expect(classify).toHaveBeenCalledTimes(3);
    },
  );
  it('reports exhausted final generation failures and unavailable classifier', async () => {
    classify.mockRejectedValue(new Error('timeout'));
    expect(await service.classify('receipt')).toMatchObject({
      ok: false,
      category: 'transient',
    });
    factory.buildTriageClassificationAgent.mockRejectedValue(
      new Error('no model'),
    );
    expect(await service.classify('receipt')).toMatchObject({
      ok: false,
      category: 'agent-unavailable',
    });
  });

  it('removes actionable accounting proposals from irrelevant files', async () => {
    extract.mockResolvedValue({
      object: { ...evidence, kind: 'not_a_document', category: null },
    });
    lookup.mockResolvedValue({
      supplier: { resolution: 'unmatched' },
      classificationMemory: [],
    });
    classify.mockResolvedValue({
      object: {
        ...classification,
        kind: 'not_a_document',
        customer_proposal: { mode: 'match', match_entity_id: 999 },
      },
    });
    const outcome = await service.classify('newsletter');
    expect(outcome).toMatchObject({
      ok: true,
      result: {
        kind: 'not_a_document',
        gross_amount: 0,
        vat_amount: 0,
        category: '',
      },
    });
    if (!outcome.ok) throw new Error('expected classification');
    expect(outcome.result.supplier_proposal).toBeUndefined();
    expect(outcome.result.customer_proposal).toBeUndefined();
  });

  it('gives the agents the stable org identity, and the per-document direction only in step turns', async () => {
    const ctx = {
      orgContext: {
        name: 'Buyer',
        vatNumber: 'EE100000002',
        iban: null,
      },
      directionHint: 'outgoing' as const,
    };
    // Use the public type rather than relying on optional identity fields here.
    await service.classify(
      'invoice',
      ctx as unknown as Parameters<Pass2AgentService['classify']>[1],
    );
    // The system prompt is built from the identity alone, so it stays the
    // same for incoming and outgoing documents.
    expect(factory.buildTriageEnrichmentAgent).toHaveBeenCalledWith(
      ctx.orgContext,
    );
    expect(factory.buildTriageClassificationAgent).toHaveBeenCalledWith(
      ctx.orgContext,
    );
    expect(turns(extract).at(-1)!.content).toContain('direction="outgoing"');
    expect(turns(classify).at(-1)!.content).toContain('direction="outgoing"');
    expect(turns(extract)[0].content).not.toContain('direction=');
  });
});

// ── Issue #406: model refusal (finishReason=tripwire) & relevance gate ──
describe('Pass2 model refusal and the application-owned relevance gate', () => {
  const extract = jest.fn();
  const classify = jest.fn();
  const relevance = jest.fn();
  const lookup = jest.fn();
  const factory = {
    buildTriageRelevanceAgent: jest.fn(),
    buildTriageEnrichmentAgent: jest.fn(),
    buildTriageClassificationAgent: jest.fn(),
    resolveTriageContext: lookup,
    resolveTriageStepInstructions: jest.fn(),
  };
  let service: Pass2AgentService;
  beforeEach(() => {
    jest.resetAllMocks();
    // The gate accepts by default: existing enrichment/classification flows
    // run unchanged behind an accepted gate.
    relevance.mockResolvedValue({ object: { kind: 'business_document' } });
    factory.buildTriageRelevanceAgent.mockResolvedValue({
      generate: relevance,
    });
    factory.buildTriageEnrichmentAgent.mockResolvedValue({
      generate: extract,
    });
    factory.buildTriageClassificationAgent.mockResolvedValue({
      generate: classify,
    });
    lookup.mockResolvedValue(context);
    extract.mockResolvedValue({ object: evidence });
    classify.mockResolvedValue({ object: classification });
    factory.resolveTriageStepInstructions.mockResolvedValue(steps);
    service = new Pass2AgentService(factory as unknown as MastraService);
  });

  afterEach(() => jest.restoreAllMocks());

  it.each(['extraction', 'classification'])(
    'reports a %s timeout even when Mastra returns tripwire and a valid-looking object',
    async (stage) => {
      const aborted = AbortSignal.abort(
        new DOMException('Timed out', 'TimeoutError'),
      );
      const live = new AbortController().signal;
      let call = 0;
      jest.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
        call++;
        return call === (stage === 'extraction' ? 2 : 3) ? aborted : live;
      });
      const generate = stage === 'extraction' ? extract : classify;
      generate.mockResolvedValue({
        finishReason: 'tripwire',
        tripwire: { reason: 'Processor tripwire triggered' },
        object: stage === 'extraction' ? evidence : classification,
      });
      expect(await service.classify('invoice')).toMatchObject({
        ok: false,
        category: 'timeout',
      });
      expect(generate).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['extraction', 'classification'])(
    'reports a thrown %s timeout without retrying a ten-minute request',
    async (stage) => {
      const aborted = AbortSignal.abort(
        new DOMException('Timed out', 'TimeoutError'),
      );
      let call = 0;
      jest
        .spyOn(AbortSignal, 'timeout')
        .mockImplementation(() =>
          ++call === (stage === 'extraction' ? 2 : 3)
            ? aborted
            : new AbortController().signal,
        );
      const generate = stage === 'extraction' ? extract : classify;
      generate.mockRejectedValue(aborted.reason);
      expect(await service.classify('invoice')).toMatchObject({
        ok: false,
        category: 'timeout',
      });
      expect(generate).toHaveBeenCalledTimes(1);
    },
  );

  it('ignores a tripwire gate even when its residual object rejects the document', async () => {
    relevance.mockResolvedValue({
      finishReason: 'tripwire',
      object: { kind: 'not_a_document' },
    });
    expect(await service.classify('invoice')).toMatchObject({
      ok: true,
      result: { kind: 'new_expense' },
    });
    expect(extract).toHaveBeenCalledTimes(1);
  });

  it('does not describe a structured-output processor failure as a model refusal', async () => {
    extract.mockResolvedValue({
      finishReason: 'tripwire',
      tripwire: { reason: 'Structured output validation failed' },
      object: evidence,
    });
    expect(await service.classify('invoice')).toMatchObject({
      ok: false,
      category: 'transient',
      detail: expect.stringContaining('Structured output validation failed'),
    });
    expect(lookup).not.toHaveBeenCalled();
  });

  it('allows ten minutes in all three generation phases', async () => {
    const timeout = jest.spyOn(AbortSignal, 'timeout');
    expect(await service.classify('invoice')).toMatchObject({ ok: true });
    expect(timeout.mock.calls).toEqual([[600_000], [600_000], [600_000]]);
  });

  it('a validated gate rejection skips enrichment entirely: a privacy-policy PDF never reaches a refusing enrichment model', async () => {
    relevance.mockResolvedValue({ object: { kind: 'not_a_document' } });
    // The enrichment model WOULD refuse this file (issue #406 production
    // documents 272/273) — the gate rejection must route around it.
    extract.mockResolvedValue({
      finishReason: 'content-filter',
      object: undefined,
    });
    const outcome = await service.classify('Privacy policy PDF text');
    expect(outcome).toMatchObject({
      ok: true,
      result: {
        kind: 'not_a_document',
        gross_amount: 0,
        vat_amount: 0,
        category: '',
      },
    });
    expect(relevance).toHaveBeenCalledTimes(1);
    expect(extract).not.toHaveBeenCalled();
    expect(classify).not.toHaveBeenCalled();
    expect(lookup).not.toHaveBeenCalled();
  });

  it('a refusal on a gate-accepted document is a typed, plain-language outcome — never evidence validation detail — and is not retried internally', async () => {
    extract.mockResolvedValue({
      finishReason: 'content-filter',
      object: undefined,
    });
    const outcome = await service.classify(
      'A genuine business invoice which the model declines to read',
    );
    expect(outcome).toMatchObject({
      ok: false,
      category: 'model-refusal',
    });
    if (!outcome.ok) {
      expect(outcome.detail).not.toMatch(
        /Invalid extracted evidence|finishReason=/,
      );
      expect(outcome.detail).toContain('declined to read');
    }
    // A refusal will refuse again: no internal retry loop burns a second call.
    expect(extract).toHaveBeenCalledTimes(1);
    expect(classify).not.toHaveBeenCalled();
    expect(lookup).not.toHaveBeenCalled();
  });

  it('recognizes the provider content-filter refusal shape as a model refusal', async () => {
    extract.mockResolvedValue({
      finishReason: 'content-filter',
      object: undefined,
    });
    expect(await service.classify('A business invoice')).toMatchObject({
      ok: false,
      category: 'model-refusal',
    });
    expect(extract).toHaveBeenCalledTimes(1);
  });

  it('a refusal in the final classification phase is typed as model-refusal too, distinct from invalid-output', async () => {
    classify.mockResolvedValue({
      finishReason: 'content-filter',
      object: undefined,
    });
    const outcome = await service.classify('A genuine business invoice');
    expect(outcome).toMatchObject({ ok: false, category: 'model-refusal' });
    if (!outcome.ok) expect(outcome.detail).toContain('declined to read');
    expect(classify).toHaveBeenCalledTimes(1);
    expect(extract).toHaveBeenCalledTimes(1);
  });

  it('a gate refusal or ambiguous gate answer must NOT fabricate not_a_document — safe validated processing continues', async () => {
    // The gate itself refuses: fall through to the ordinary pipeline, where
    // the enrichment refusal is reported as the typed model-refusal outcome.
    relevance.mockResolvedValue({
      finishReason: 'content-filter',
      object: undefined,
    });
    extract.mockResolvedValue({
      finishReason: 'content-filter',
      object: undefined,
    });
    expect(await service.classify('Terms of sale PDF text')).toMatchObject({
      ok: false,
      category: 'model-refusal',
    });
    expect(relevance).toHaveBeenCalledTimes(1);
    expect(extract).toHaveBeenCalledTimes(1);

    // An ambiguous gate answer is equally not a rejection: enrich normally.
    relevance.mockResolvedValue({ object: { kind: 'unknown' } });
    extract.mockResolvedValue({ object: evidence });
    expect(await service.classify('A genuine business invoice')).toMatchObject({
      ok: true,
      result: { kind: 'new_expense' },
    });
  });

  it('keeps ordinary malformed evidence and provider failures distinguishable from refusals', async () => {
    extract.mockResolvedValue({ object: {} });
    expect(await service.classify('receipt')).toMatchObject({
      ok: false,
      category: 'evidence-invalid',
    });
    extract.mockResolvedValue({
      object: undefined,
      error: new Error('provider timeout'),
    });
    expect(await service.classify('receipt')).toMatchObject({
      ok: false,
      category: 'enrichment-failed',
    });
  });

  it('a gate-accepted preliminary document keeps its order_confirmation routing — the coarse gate must not junk it', async () => {
    // Order confirmations/proformas are business_document for the gate and
    // not_a_document for the final classification; the workflow routes them
    // via the specific non-postable hold, NOT the generic junk reason.
    relevance.mockResolvedValue({ object: { kind: 'business_document' } });
    classify.mockResolvedValue({
      object: {
        ...classification,
        kind: 'not_a_document',
        category: '',
        document_type: 'order_confirmation',
        supplier_proposal: undefined,
      },
    });
    const outcome = await service.classify('Order confirmation T42');
    expect(outcome).toMatchObject({
      ok: true,
      result: { kind: 'not_a_document', document_type: 'order_confirmation' },
    });
    expect(extract).toHaveBeenCalledTimes(1);
    expect(classify).toHaveBeenCalledTimes(1);
  });

  it('refusal takes precedence over a provider error and over valid-looking output in every phase', async () => {
    // Root-review regressions: a recognized refusal is checked FIRST — a
    // refused generation must never become accepted evidence/proposal, and
    // must not be flattened into a provider error or retried.
    // (a) content-filter + valid evidence object → refusal, not accepted evidence.
    extract.mockResolvedValue({
      finishReason: 'content-filter',
      object: evidence,
    });
    expect(await service.classify('invoice')).toMatchObject({
      ok: false,
      category: 'model-refusal',
    });
    expect(extract).toHaveBeenCalledTimes(1);
    expect(classify).not.toHaveBeenCalled();

    // (b) content-filter + valid final proposal → refusal, not an accepted
    // proposal.
    extract.mockResolvedValue({ object: evidence });
    classify.mockResolvedValue({
      finishReason: 'content-filter',
      object: classification,
    });
    expect(await service.classify('invoice')).toMatchObject({
      ok: false,
      category: 'model-refusal',
    });
    expect(classify).toHaveBeenCalledTimes(1);

    // (c) tripwire + embedded provider error → classified refusal, never
    // enrichment-failed, never retried.
    extract.mockResolvedValue({
      finishReason: 'content-filter',
      object: undefined,
      error: new Error('provider timeout'),
    });
    extract.mockClear();
    const outcome = await service.classify('invoice');
    expect(outcome).toMatchObject({ ok: false, category: 'model-refusal' });
    if (!outcome.ok) expect(outcome.detail).toContain('declined to read');
    expect(extract).toHaveBeenCalledTimes(1);
  });

  it('a refused gate answer with a residual not_a_document object is never trusted as a rejection', async () => {
    relevance.mockResolvedValue({
      finishReason: 'content-filter',
      object: { kind: 'not_a_document' },
    });
    extract.mockResolvedValue({ object: evidence });
    expect(await service.classify('Terms of sale PDF text')).toMatchObject({
      ok: true,
      result: { kind: 'new_expense' },
    });
    expect(extract).toHaveBeenCalledTimes(1);
  });

  it('forwards organization/direction context to the relevance gate', async () => {
    relevance.mockResolvedValue({ object: { kind: 'not_a_document' } });
    await service.classify('Terms of sale PDF text', {
      orgContext: {
        name: 'Buyer',
        vatNumber: 'EE100000002',
        iban: null,
      },
      directionHint: 'outgoing',
    });
    expect(factory.buildTriageRelevanceAgent).toHaveBeenCalledWith({
      name: 'Buyer',
      vatNumber: 'EE100000002',
      iban: null,
    });
    const gateStep = turns(relevance).at(-1)!.content;
    expect(gateStep).toContain(RELEVANCE_GATE_CONTRACT);
    expect(gateStep).toContain('ISSUED by your organization');
    // The gate step never carries the later steps' kind rules (issue #406).
    expect(gateStep).not.toMatch(
      /direction=|new_sales_invoice|customer_proposal|DOCUMENT-TYPE GUIDANCE/,
    );
  });

  it('runs the steps as ONE conversation: all share the document prefix, classification extends evidence byte for byte, the gate branches off', async () => {
    relevance.mockResolvedValue({
      object: { kind: 'business_document' },
      text: '{"kind": "business_document"}',
    });
    extract.mockResolvedValue({ object: evidence, text: 'EVIDENCE RAW TEXT' });
    await service.classify('Arve 1, Kokku 91,00');

    const gate = turns(relevance);
    const extraction = turns(extract);
    const final = turns(classify);
    expect(gate).toHaveLength(2);
    // Same document turn for every step.
    expect(extraction[0]).toEqual(gate[0]);
    // Issue #406: the gate's turn and answer never reach the later steps.
    expect(extraction).toHaveLength(2);
    expect(JSON.stringify(final)).not.toContain('business_document');
    expect(JSON.stringify(final)).not.toContain('relevance gate');
    // Classification extends the evidence request, carrying the model's own
    // generated text verbatim.
    expect(final.slice(0, 2)).toEqual(extraction);
    expect(final[2]).toEqual({
      role: 'assistant',
      content: 'EVIDENCE RAW TEXT',
    });
    expect(final).toHaveLength(4);
  });

  it('restates every rule the classification step relies on instead of pointing back at the evidence step', async () => {
    await service.classify('Ettemaksuarve 7, Kokku 91,00', {
      orgContext: { name: 'Buyer', vatNumber: 'EE100000002', iban: null },
      directionHint: 'incoming',
    });
    const finalStep = turns(classify).at(-1)!.content;
    // document_type is produced only here, so its plugin guidance must be here.
    expect(finalStep).toContain('DOCUMENT-TYPE GUIDANCE (test)');
    expect(finalStep).toContain(
      'Judge accounting relevance from the whole document',
    );
    expect(finalStep).toContain('CLASSIFICATION STEP PROMPT');
    expect(finalStep).toMatch(/`category` field MUST be EXACTLY ONE/);
    expect(finalStep).toContain('direction="incoming"');
    expect(finalStep).not.toMatch(/still apply/);
    const evidenceStep = turns(extract).at(-1)!.content;
    expect(evidenceStep).toContain('DOCUMENT-TYPE GUIDANCE (test)');
    expect(evidenceStep).toMatch(/`category` field MUST be EXACTLY ONE/);
  });

  it('never carries a failed attempt or an unusable gate answer into the conversation', async () => {
    relevance.mockRejectedValue(new Error('gate down'));
    extract
      .mockResolvedValueOnce({ object: { kind: 'garbage' }, text: 'BAD' })
      .mockResolvedValueOnce({ object: evidence, text: 'GOOD' });
    await service.classify('Arve 1, Kokku 91,00');

    // Both extraction attempts send the same request: document + step.
    expect(turns(extract, 0)).toHaveLength(2);
    expect(turns(extract, 0)[0]).toEqual(turns(relevance)[0]);
    expect(turns(extract, 1)).toEqual(turns(extract, 0));
    const final = turns(classify);
    expect(final.map((t) => t.content)).not.toContain('BAD');
    expect(final.slice(0, 2)).toEqual(turns(extract, 1));
    expect(final[2]).toEqual({ role: 'assistant', content: 'GOOD' });
  });
});
