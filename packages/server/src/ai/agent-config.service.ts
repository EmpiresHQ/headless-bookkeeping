// src/ai/agent-config.service.ts
import { Inject, Injectable } from '@nestjs/common';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { Kysely } from 'kysely';
import { KYSELY_MODULE_CONNECTION_TOKEN } from 'nestjs-kysely';
import { Database } from '../database/types';
import {
  AgentKey,
  AGENT_PROMPTS,
  DEFAULT_MODEL,
  ModelConfig,
  ResolvedAgentConfig,
} from './agent-config';

/**
 * Provider name for the AI SDK models built in `resolveAgentModel`. It must NOT
 * be a provider in Mastra's registry, or Mastra drops temperature/topP.
 */
export const ENDPOINT_PROVIDER_NAME = 'hbk-endpoint';

@Injectable()
export class AgentConfigService {
  constructor(
    @Inject(KYSELY_MODULE_CONNECTION_TOKEN())
    private readonly db: Kysely<Database>,
  ) {}

  private async read(key: string): Promise<string | null> {
    const row = await this.db
      .selectFrom('setting')
      .select('value')
      .where('key', '=', key)
      .executeTakeFirst();
    return row?.value ?? null;
  }

  /** `ai_model.<key>` → `ai_model` → DEFAULT_MODEL. */
  async resolveModel(key: AgentKey): Promise<string> {
    const perAgent = await this.read(`ai_model.${key}`);
    if (perAgent) return perAgent;
    const global = await this.read('ai_model');
    if (global) return global;
    return DEFAULT_MODEL;
  }

  /**
   * The full model config for an Agent: a bare id string (gateway default) when
   * no `ai_base_url` is set, else an OpenAI-compatible object aiming inference at
   * that base URL with the optional `ai_api_key`.
   */
  async resolveModelConfig(key: AgentKey): Promise<ModelConfig> {
    const id = await this.resolveModel(key);
    const url = await this.read('ai_base_url');
    if (!url) return id;
    const apiKey = await this.read('ai_api_key');
    return {
      // Mastra's model router requires a `provider/model` id even for a custom
      // OpenAI-compatible endpoint (the provider picks the request adapter; the
      // base URL still comes from `url`). The operator must include the prefix
      // (e.g. `openai/qwen3.6-coder-fast`) — see the Settings UI hint. We do NOT
      // default a bare name to `openai/`, which would silently misroute a
      // non-OpenAI model through the OpenAI adapter.
      id: id as `${string}/${string}`,
      url,
      ...(apiKey ? { apiKey } : {}),
    };
  }

  /**
   * What an Agent's `model` is given. With no `ai_base_url` it is the bare
   * `provider/model` id for Mastra's gateway. With one, it is an AI SDK
   * OpenAI-compatible model built here, NOT Mastra's `{ id, url }` config:
   * Mastra's model router checks that id against its provider registry and,
   * for a known provider (`openai/…`) with an unlisted model, silently drops
   * `temperature`/`topP`/`topK` from the request (Mastra ≥1.8x). A model
   * instance bypasses the registry, so the sampling settings we pass reach the
   * endpoint. The model name sent is the id after its provider prefix
   * (`openai/qwen-cpu-3.8` → `qwen-cpu-3.8`), the same name Mastra sent. The
   * provider name must be unknown to Mastra's registry too (see
   * ENDPOINT_PROVIDER_NAME).
   */
  async resolveAgentModel(key: AgentKey): Promise<AgentModel> {
    const config = await this.resolveModelConfig(key);
    if (typeof config === 'string') return config;
    const provider = createOpenAICompatible({
      name: ENDPOINT_PROVIDER_NAME,
      baseURL: config.url,
      ...(config.apiKey ? { apiKey: config.apiKey } : {}),
      supportsStructuredOutputs: true,
    });
    return provider.chatModel(endpointModelName(config.id));
  }

  /** `prompt.<key>` → AGENT_PROMPTS[key]. */
  async resolveInstructions(key: AgentKey): Promise<string> {
    const override = await this.read(`prompt.${key}`);
    return override ?? AGENT_PROMPTS[key];
  }

  async resolve(key: AgentKey): Promise<ResolvedAgentConfig> {
    const [model, instructions] = await Promise.all([
      this.resolveModel(key),
      this.resolveInstructions(key),
    ]);
    return { model, instructions };
  }
}

/**
 * Default options for every Agent built on an AgentModel. Mastra (≥1.8x)
 * otherwise sends an OpenAI-compatible model's structured output in OpenAI
 * strict mode, rewriting the JSON schema for it: `pattern`, `minItems` and
 * `format` are dropped (a pattern becomes a description) and every optional
 * property becomes required. llama.cpp compiles the schema into a grammar and
 * enforces those constraints; without them the model emits `""` country codes
 * and empty arrays that the Zod schema then rejects. Non-strict keeps the
 * schema as Zod wrote it.
 */
export const AGENT_DEFAULT_OPTIONS = {
  providerOptions: { openaiCompatible: { strictJsonSchema: false } },
};

/** An Agent's `model`: a gateway id, or a model aimed at the configured endpoint. */
export type AgentModel =
  | string
  | ReturnType<ReturnType<typeof createOpenAICompatible>['chatModel']>;

/** The name the endpoint knows a model by: the id after its `provider/` prefix. */
export function endpointModelName(id: string): string {
  const slash = id.indexOf('/');
  return slash === -1 ? id : id.slice(slash + 1);
}
