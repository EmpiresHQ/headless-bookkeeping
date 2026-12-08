/**
 * Checks what the REAL Mastra sends to an OpenAI-compatible endpoint for our
 * agents. Jest replaces @mastra/core with a stub, so a Mastra or AI SDK bump
 * can change the request without failing a single unit test. Twice so far:
 *
 *   - Mastra ≥1.8x dropped temperature/topP for models it does not know;
 *   - its OpenAI strict mode removed `pattern` / `minItems` from the schema,
 *     which llama.cpp enforces in its grammar.
 *
 * Run after every bump of @mastra/core, @ai-sdk/* or zod:
 *
 *   npx ts-node --transpile-only scripts/check-mastra-wire.ts
 *
 * Starts a local HTTP server, builds an Agent exactly like MastraService does
 * (resolveAgentModel + AGENT_DEFAULT_OPTIONS), sends one structured-output
 * request and asserts on the request body. Exits non-zero on a mismatch.
 */
import { createServer } from 'node:http';
import { AddressInfo } from 'node:net';
import { Agent } from '@mastra/core/agent';
import {
  AGENT_DEFAULT_OPTIONS,
  AgentConfigService,
} from '../src/ai/agent-config.service';
import { classificationOutputSchema } from '../src/ai/classification-output';

const COMPLETION = {
  id: 'x',
  object: 'chat.completion',
  created: 0,
  model: 'm',
  choices: [
    {
      index: 0,
      finish_reason: 'stop',
      message: { role: 'assistant', content: '{}' },
    },
  ],
  usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
};

async function main(): Promise<void> {
  const bodies: Record<string, unknown>[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')));
    req.on('end', () => {
      bodies.push(JSON.parse(body) as Record<string, unknown>);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(COMPLETION));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;

  const settings: Record<string, string> = {
    ai_base_url: `http://127.0.0.1:${port}/v1`,
    ai_api_key: 'k',
    ai_model: 'openai/qwen-cpu-3.8',
  };
  // The settings table, without a database.
  const config = new AgentConfigService(null as never);
  (config as unknown as { read: (k: string) => Promise<string | null> }).read =
    (key) => Promise.resolve(settings[key] ?? null);

  const agent = new Agent({
    id: 'wire-check',
    name: 'Wire check',
    instructions: 'S',
    model: await config.resolveAgentModel('triage_classification'),
    defaultOptions: AGENT_DEFAULT_OPTIONS,
  });
  await agent
    .generate('D', {
      structuredOutput: { schema: classificationOutputSchema },
      modelSettings: { temperature: 0, topP: 0.9, maxOutputTokens: 64 },
    })
    .catch(() => undefined); // '{}' fails validation; only the request matters
  server.close();

  const body = bodies[0] as {
    model?: string;
    temperature?: number;
    top_p?: number;
    response_format?: {
      type?: string;
      json_schema?: { strict?: boolean; schema?: unknown };
    };
  };
  const schema = JSON.stringify(body?.response_format?.json_schema?.schema);
  const checks: Array<[string, boolean]> = [
    ['request sent', bodies.length === 1],
    ['model is the endpoint name', body?.model === 'qwen-cpu-3.8'],
    ['temperature sent', body?.temperature === 0],
    ['top_p sent', body?.top_p === 0.9],
    [
      'json_schema response format',
      body?.response_format?.type === 'json_schema',
    ],
    [
      'not OpenAI strict mode',
      body?.response_format?.json_schema?.strict !== true,
    ],
    [
      'schema keeps pattern',
      schema?.includes('"pattern":"^[A-Z]{2}$"') ?? false,
    ],
    ['schema keeps minItems', schema?.includes('"minItems":1') ?? false],
  ];
  let failed = 0;
  for (const [name, ok] of checks) {
    process.stdout.write(`${ok ? 'ok  ' : 'FAIL'}  ${name}\n`);
    if (!ok) failed++;
  }
  if (failed > 0) {
    process.stdout.write(
      `\nrequest body: ${JSON.stringify(body).slice(0, 800)}\n`,
    );
    process.exitCode = 1;
  }
}

void main();
