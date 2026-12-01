import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { setToken, HttpError } from './auth';
import { apiFetch } from './auth';

/** The structured problem a typed server refusal now carries (packet 09b). */
function jsonResponse(body: unknown, status = 400): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('HttpError.problem', () => {
  beforeEach(() => {
    localStorage.clear();
    setToken('tok');
  });
  afterEach(() => vi.restoreAllMocks());

  it('keeps the existing message shape and exposes the typed missing facts', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse(
        {
          statusCode: 422,
          message: 'The supplier tax status is unknown.',
          code: 'supplier_tax_status_unknown',
          missing_facts: ['entity.tax_status'],
          how_to_resolve:
            'Record the supplier’s tax status, then preview again.',
        },
        422,
      ),
    );
    const error = await apiFetch('/api/x').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpError);
    const http = error as HttpError;
    // The long-standing contract is unchanged.
    expect(http.status).toBe(422);
    expect(http.message).toMatch(
      /^422 .*: The supplier tax status is unknown\.$/,
    );
    expect(http.validation).toBeNull();
    // …and the actionable facts are typed.
    expect(http.problem).toEqual({
      code: 'supplier_tax_status_unknown',
      missingFacts: ['entity.tax_status'],
      howToResolve: 'Record the supplier’s tax status, then preview again.',
      reason: null,
      retryable: null,
    });
  });

  it('carries an FX refusal’s reason and retryability', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse(
        {
          statusCode: 503,
          message: 'No authoritative FX rate',
          code: 'FX_RATE_UNAVAILABLE',
          reason: 'upstream_unavailable',
          retryable: true,
        },
        503,
      ),
    );
    const http = (await apiFetch('/api/x').catch(
      (e: unknown) => e,
    )) as HttpError;
    expect(http.problem?.code).toBe('FX_RATE_UNAVAILABLE');
    expect(http.problem?.reason).toBe('upstream_unavailable');
    expect(http.problem?.retryable).toBe(true);
    expect(http.problem?.missingFacts).toEqual([]);
  });

  it('carries the preview race refusals verbatim', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse(
        {
          statusCode: 409,
          message: 'Facts moved while projecting.',
          code: 'tax_preview_facts_moved',
          retryable: true,
        },
        409,
      ),
    );
    const http = (await apiFetch('/api/x').catch(
      (e: unknown) => e,
    )) as HttpError;
    expect(http.status).toBe(409);
    expect(http.problem?.code).toBe('tax_preview_facts_moved');
    expect(http.problem?.retryable).toBe(true);
  });

  it('leaves field-validation 400s exactly as they were', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse(
        { gross_amount: ['Too small'], _errors: ['Bad payload'] },
        400,
      ),
    );
    const http = (await apiFetch('/api/x').catch(
      (e: unknown) => e,
    )) as HttpError;
    expect(http.validation).toEqual({
      fields: { gross_amount: ['Too small'] },
      formErrors: ['Bad payload'],
    });
    expect(http.problem).toBeNull();
  });

  it('a non-JSON failure keeps the raw body and no problem', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('Bad gateway', { status: 502 }),
    );
    const http = (await apiFetch('/api/x').catch(
      (e: unknown) => e,
    )) as HttpError;
    expect(http.message).toMatch(/^502 .*: Bad gateway$/);
    expect(http.problem).toBeNull();
  });

  it('old call sites constructing an HttpError still work', () => {
    const plain = new HttpError(409, 'conflict');
    expect(plain.validation).toBeNull();
    expect(plain.problem).toBeNull();
    expect(plain.message).toBe('conflict');
    const withValidation = new HttpError(400, 'bad', {
      fields: { a: ['x'] },
      formErrors: [],
    });
    expect(withValidation.validation?.fields.a).toEqual(['x']);
    expect(withValidation.problem).toBeNull();
  });
});
