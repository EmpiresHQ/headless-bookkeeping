/** Isolated real-Mastra diagnostic: a local OpenAI-compatible source either
 * answers or stalls. No production endpoint, credential or bookkeeping writes.
 * Run: npx ts-node --transpile-only --project packages/server/tsconfig.json
 *      evals/triage/diagnostics/abort-repro.ts
 */
import { createServer } from 'node:http';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { Agent } from '@mastra/core/agent';
import { triageEvidenceSchema } from '../../../packages/server/src/ai/triage-context';

async function main() {
  let stall = false;
  let requests = 0;
  const evidence = {
    kind: 'new_expense',
    category: 'meals',
    evidence: {
      name: 'Synthetic Cafe',
      country: 'DK',
      registrationKey: null,
      goodsVsServices: 'services',
    },
  };
  const server = createServer(async (req, res) => {
    requests++;
    let body = '';
    for await (const chunk of req) body += chunk;
    if (stall) return;
    const input = JSON.parse(body);
    const common = { id: 'synthetic-only', model: 'fixture', created: 1 };
    if (input.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(
        `data: ${JSON.stringify({ ...common, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', content: JSON.stringify(evidence) }, finish_reason: null }] })}\n\n`,
      );
      res.write(
        `data: ${JSON.stringify({ ...common, object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`,
      );
      res.end('data: [DONE]\n\n');
    } else {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          ...common,
          object: 'chat.completion',
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: JSON.stringify(evidence) },
              finish_reason: 'stop',
            },
          ],
        }),
      );
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  const agent = new Agent({
    id: 'fx403-abort-repro',
    name: 'FX403 abort diagnostic',
    instructions: 'Extract the receipt facts.',
    model: {
      id: 'openai/fixture',
      url: `http://127.0.0.1:${address.port}/v1`,
      apiKey: 'synthetic-not-a-secret',
    },
  });
  try {
    const good = await agent.generate('Synthetic cafe receipt', {
      structuredOutput: { schema: triageEvidenceSchema },
      abortSignal: AbortSignal.timeout(5000),
    });
    assert(
      triageEvidenceSchema.safeParse(good.object).success,
      'Fast valid response must pass',
    );
    stall = true;
    const requestsBefore = requests;
    const signal = AbortSignal.timeout(1000);
    const started = Date.now();
    const result = await agent.generate('Same synthetic cafe receipt', {
      structuredOutput: { schema: triageEvidenceSchema },
      abortSignal: signal,
    });
    const observed = {
      elapsedMs: Date.now() - started,
      requestReachedSource: requests > requestsBefore,
      aborted: signal.aborted,
      abortReason: signal.reason?.name,
      finishReason: result.finishReason,
      tripwire: result.tripwire,
      objectPresent: result.object !== undefined,
      errorPresent: result.error !== undefined,
      schemaValid: triageEvidenceSchema.safeParse(result.object).success,
    };
    console.log(JSON.stringify(observed, null, 2));
    assert(observed.requestReachedSource);
    assert(observed.aborted);
    assert.equal(observed.finishReason, 'tripwire');
    assert.equal(observed.objectPresent, false);
    assert.equal(observed.schemaValid, false);
    console.log(
      'REPRODUCED: a plain timeout becomes tripwire + missing structured object.',
    );
  } finally {
    server.closeAllConnections();
    server.close();
  }
}
void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
