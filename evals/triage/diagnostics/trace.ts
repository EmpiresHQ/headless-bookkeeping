/** Opt-in diagnostics for synthetic live evals. Never records request headers,
 * model configuration or full Error objects (which may contain credentials).
 */
import { appendFileSync } from 'node:fs';
import type { MastraService } from '../../../packages/server/src/ai/mastra.service';

type Agent = Awaited<ReturnType<MastraService['buildTriageEnrichmentAgent']>>;
function message(value: unknown): string | undefined {
  const text =
    value instanceof Error
      ? `${value.name}: ${value.message}`
      : typeof value === 'string'
        ? value
        : undefined;
  const key = process.env.OPENAI_API_KEY;
  return text && key ? text.replaceAll(key, '<REDACTED>') : text;
}
export function traceAgent(
  agent: Agent,
  stage: string,
  caseId: () => string,
): Agent {
  if (!process.env.EVAL_TRACE) return agent;
  let attempt = 0;
  return new Proxy(agent, {
    get(target, property, receiver) {
      if (property !== 'generate')
        return Reflect.get(target, property, receiver);
      return async (...args: unknown[]) => {
        const started = Date.now();
        const currentAttempt = ++attempt;
        const options = args[1];
        const signal =
          options &&
          typeof options === 'object' &&
          'abortSignal' in options &&
          options.abortSignal instanceof AbortSignal
            ? options.abortSignal
            : undefined;
        const base = {
          caseId: caseId(),
          stage,
          attempt: currentAttempt,
          startedAt: new Date(started).toISOString(),
        };
        const emit = (event: Record<string, unknown>) =>
          appendFileSync(
            process.env.EVAL_TRACE!,
            JSON.stringify({ ...base, ...event }) + '\n',
          );
        emit({ event: 'started' });
        try {
          const result = await Reflect.apply(target.generate, target, args);
          // Explicit projection: no request/response headers or SDK internals.
          emit({
            event: 'completed',
            elapsedMs: Date.now() - started,
            aborted: signal?.aborted ?? false,
            abortReason: message(signal?.reason),
            finishReason: result.finishReason,
            error: message(result.error),
            tripwireReason: result.tripwire?.reason,
            tripwireProcessor: result.tripwire?.processorId,
            object: result.object,
            text:
              typeof result.text === 'string'
                ? result.text.slice(0, 4000)
                : undefined,
            usage: result.usage,
          });
          return result;
        } catch (error) {
          emit({
            event: 'threw',
            elapsedMs: Date.now() - started,
            aborted: signal?.aborted ?? false,
            abortReason: message(signal?.reason),
            error: message(error),
          });
          throw error;
        }
      };
    },
  });
}

/** Change only LiteLLM's per-request cache policy; prompts/model stay intact. */
export function installTransportDiagnostics(caseId: () => string): void {
  if (!process.env.EVAL_TRACE && process.env.EVAL_BYPASS_CACHE !== '1') return;
  const origin = new URL(process.env.EVAL_BASE_URL!).origin;
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
    );
    if (url.origin !== origin) return original(input, init);
    const bypass = process.env.EVAL_BYPASS_CACHE === '1';
    let outgoing = init;
    if (bypass) {
      if (typeof init?.body !== 'string')
        throw new Error(
          'Eval cannot apply cache bypass to a non-JSON-string request',
        );
      const body = JSON.parse(init.body);
      outgoing = {
        ...init,
        body: JSON.stringify({
          ...body,
          cache: { ...body.cache, 'no-cache': true, 'no-store': true },
        }),
      };
    }
    const started = Date.now();
    const emit = (event: Record<string, unknown>) => {
      if (process.env.EVAL_TRACE)
        appendFileSync(
          process.env.EVAL_TRACE,
          JSON.stringify({
            caseId: caseId(),
            stage: 'transport',
            cacheBypassRequested: bypass,
            ...event,
          }) + '\n',
        );
    };
    emit({ event: 'request', startedAt: new Date(started).toISOString() });
    try {
      const response = await original(input, outgoing);
      emit({
        event: 'response',
        elapsedMs: Date.now() - started,
        status: response.status,
        cacheHit: response.headers.get('x-litellm-cache-hit'),
        gatewayDurationMs: response.headers.get(
          'x-litellm-response-duration-ms',
        ),
      });
      return response;
    } catch (error) {
      emit({
        event: 'transport-error',
        elapsedMs: Date.now() - started,
        error: message(error),
      });
      throw error;
    }
  };
}
