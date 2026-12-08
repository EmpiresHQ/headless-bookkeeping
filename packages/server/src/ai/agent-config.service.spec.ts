// src/ai/agent-config.service.spec.ts
import { Test, TestingModule } from '@nestjs/testing';
import {
  IncomingMessage,
  Server,
  ServerResponse,
  createServer,
} from 'node:http';
import { AddressInfo } from 'node:net';
import { Kysely, SqliteDialect } from 'kysely';
import { Migrator } from 'kysely/migration';
import SqliteDb from 'better-sqlite3';
import { KYSELY_MODULE_CONNECTION_TOKEN } from 'nestjs-kysely';
import { Database } from '../database/types';
import { migrations } from '../database/migrations';
import { modelSupportsTemperature } from '@mastra/core/llm';
import { AgentConfigService, endpointModelName } from './agent-config.service';
import { AGENT_PROMPTS, DEFAULT_MODEL } from './agent-config';

describe('AgentConfigService (integration)', () => {
  let db: Kysely<Database>;
  let config: AgentConfigService;

  beforeEach(async () => {
    db = new Kysely<Database>({
      dialect: new SqliteDialect({ database: new SqliteDb(':memory:') }),
    });
    const migrator = new Migrator({
      db,
      provider: { getMigrations: () => Promise.resolve(migrations) },
    });
    const { error } = await migrator.migrateToLatest();
    if (error)
      throw error instanceof Error ? error : new Error('migrate failed');
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        { provide: KYSELY_MODULE_CONNECTION_TOKEN(), useValue: db },
        AgentConfigService,
      ],
    }).compile();
    config = module.get(AgentConfigService);
  });

  afterEach(async () => {
    await db.destroy();
  });

  const set = (key: string, value: string) =>
    db.insertInto('setting').values({ key, value, updated_at: 0 }).execute();

  it('falls back to DEFAULT_MODEL when no model setting exists', async () => {
    await expect(config.resolveModel('triage_classification')).resolves.toBe(
      DEFAULT_MODEL,
    );
  });

  it('uses the global ai_model when set', async () => {
    await set('ai_model', 'openai/gpt-4o');
    await expect(config.resolveModel('triage_classification')).resolves.toBe(
      'openai/gpt-4o',
    );
  });

  it('prefers a per-agent override over the global model', async () => {
    await set('ai_model', 'openai/gpt-4o');
    await set('ai_model.intent_classifier', 'anthropic/claude-haiku');
    await expect(config.resolveModel('intent_classifier')).resolves.toBe(
      'anthropic/claude-haiku',
    );
    await expect(config.resolveModel('triage_classification')).resolves.toBe(
      'openai/gpt-4o',
    );
  });

  it('falls back to the code default prompt when no prompt setting exists', async () => {
    await expect(
      config.resolveInstructions('triage_classification'),
    ).resolves.toBe(AGENT_PROMPTS.triage_classification);
  });

  it('prefers a prompt.<key> override over the code default', async () => {
    await set('prompt.intent_classifier', 'CUSTOM PROMPT');
    await expect(config.resolveInstructions('intent_classifier')).resolves.toBe(
      'CUSTOM PROMPT',
    );
  });

  it('resolve() returns both model and instructions', async () => {
    await set('ai_model.triage_classification', 'openai/gpt-4o');
    const resolved = await config.resolve('triage_classification');
    expect(resolved).toEqual({
      model: 'openai/gpt-4o',
      instructions: AGENT_PROMPTS.triage_classification,
    });
  });

  describe('resolveModelConfig', () => {
    it('returns the bare model string when no ai_base_url is set', async () => {
      await expect(
        config.resolveModelConfig('triage_classification'),
      ).resolves.toBe(DEFAULT_MODEL);
    });

    it('returns an OpenAI-compatible config object when ai_base_url + ai_api_key + ai_model are set', async () => {
      await set('ai_base_url', 'https://openrouter.ai/api/v1');
      await set('ai_api_key', 'sk-test');
      await set('ai_model', 'anthropic/claude-3-5');
      await expect(
        config.resolveModelConfig('triage_classification'),
      ).resolves.toEqual({
        id: 'anthropic/claude-3-5',
        url: 'https://openrouter.ai/api/v1',
        apiKey: 'sk-test',
      });
    });

    it('returns a config object without apiKey when only ai_base_url is set', async () => {
      await set('ai_base_url', 'http://localhost:1234/v1');
      await expect(
        config.resolveModelConfig('triage_classification'),
      ).resolves.toEqual({
        id: DEFAULT_MODEL,
        url: 'http://localhost:1234/v1',
      });
    });

    it('passes the model id through verbatim (the operator owns the provider/ prefix)', async () => {
      // No defaulting/guessing: a bare name is forwarded as-is and Mastra will
      // reject it — the Settings UI tells the operator to include the prefix.
      await set('ai_base_url', 'https://llm.example.com/v1');
      await set('ai_api_key', 'sk-test');
      await set('ai_model', 'anthropic/claude-3-5');
      await expect(
        config.resolveModelConfig('triage_classification'),
      ).resolves.toEqual({
        id: 'anthropic/claude-3-5',
        url: 'https://llm.example.com/v1',
        apiKey: 'sk-test',
      });
    });
  });

  describe('resolveAgentModel', () => {
    it('returns the bare string when no ai_base_url is set', async () => {
      await expect(
        config.resolveAgentModel('triage_classification'),
      ).resolves.toBe(DEFAULT_MODEL);
    });

    it('returns a model instance whose modelId drops the provider prefix', async () => {
      await set('ai_base_url', 'http://localhost:1234/v1');
      await set('ai_model', 'openai/qwen-cpu-3.8');
      const result = await config.resolveAgentModel('triage_classification');
      expect(typeof result).not.toBe('string');
      expect((result as { modelId: string }).modelId).toBe('qwen-cpu-3.8');
    });

    it('uses a provider name Mastra does not strip sampling settings for', async () => {
      await set('ai_base_url', 'http://localhost:1234/v1');
      await set('ai_model', 'openai/qwen-cpu-3.8');
      const model = (await config.resolveAgentModel(
        'triage_classification',
      )) as {
        provider: string;
        modelId: string;
      };
      // Mastra routes on `<provider>.<type>` → `<provider>/<modelId>`.
      const route = `${model.provider.split('.')[0]}/${model.modelId}`;
      expect(route).toBe('hbk-endpoint/qwen-cpu-3.8');
      expect(modelSupportsTemperature(route)).not.toBe(false);
    });
  });

  describe('endpointModelName', () => {
    it('strips a single provider prefix', () => {
      expect(endpointModelName('openai/qwen-cpu-3.8')).toBe('qwen-cpu-3.8');
    });

    it('strips only the first provider prefix', () => {
      expect(endpointModelName('openai/openai/qwen-cpu-3.8')).toBe(
        'openai/qwen-cpu-3.8',
      );
    });

    it('passes a bare model name through unchanged', () => {
      expect(endpointModelName('qwen-cpu-3.8')).toBe('qwen-cpu-3.8');
    });
  });

  describe('resolveAgentModel request', () => {
    const COMPLETION = {
      id: 'x',
      object: 'chat.completion',
      created: 0,
      model: 'm',
      choices: [
        {
          index: 0,
          finish_reason: 'stop',
          message: { role: 'assistant', content: '{"kind":"a"}' },
        },
      ],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    };

    let server: Server;
    let baseUrl: string;
    let bodies: string[];

    beforeAll(async () => {
      bodies = [];
      server = createServer(
        (req: IncomingMessage, res: ServerResponse): void => {
          const chunks: Buffer[] = [];
          req.on('data', (chunk: Buffer) => chunks.push(chunk));
          req.on('end', () => {
            bodies.push(Buffer.concat(chunks).toString('utf8'));
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify(COMPLETION));
          });
        },
      );
      await new Promise<void>((resolve) =>
        server.listen(0, '127.0.0.1', resolve),
      );
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    });

    afterAll(async () => {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
    });

    it('sends model, temperature, top_p and max_tokens to the endpoint', async () => {
      await set('ai_base_url', baseUrl);
      await set('ai_api_key', 'k');
      await set('ai_model', 'openai/qwen-cpu-3.8');

      const model = (await config.resolveAgentModel(
        'triage_classification',
      )) as any;
      await model.doGenerate({
        prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
        temperature: 0,
        topP: 0.9,
        maxOutputTokens: 16,
      });

      expect(bodies).toHaveLength(1);
      const body = JSON.parse(bodies[0]);
      expect(body.model).toBe('qwen-cpu-3.8');
      expect(body.temperature).toBe(0);
      expect(body.top_p).toBe(0.9);
      expect(body.max_tokens).toBe(16);
    });
  });
});
