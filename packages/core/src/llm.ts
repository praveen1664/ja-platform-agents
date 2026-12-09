import { createOpenAI } from "@ai-sdk/openai";
import { jasApiHeaders, type PlatformClientContext } from "./client-context.js";

export const DEFAULT_MODEL = "anthropic/claude-sonnet-5";

export interface AgentConfig {
  llm_base_url: string;
  llm_api_key: string;
}

let cachedConfig: AgentConfig | null = null;

/**
 * Single source of truth for authenticated GETs against the JAS agent-config
 * endpoint. Both the cached LLM config and the per-request adapter secrets are
 * served by `/api/v1/agent/config`; the optional `adapter` query selects the
 * adapter-secret variant. Centralizes the endpoint path and the auth-header
 * shape so neither is re-spelled per caller.
 */
async function fetchAgentConfigEndpoint(opts: {
  apiUrl: string;
  serviceApiKey: string;
  clientType?: string;
  adapter?: "slack" | "linear";
}): Promise<Response> {
  const query = opts.adapter ? `?adapter=${opts.adapter}` : "";
  return fetch(`${opts.apiUrl}/api/v1/agent/config${query}`, {
    headers: jasApiHeaders(opts),
  });
}

export async function loadAgentConfig(
  params: PlatformClientContext
): Promise<AgentConfig> {
  if (cachedConfig) return cachedConfig;

  const res = await fetchAgentConfigEndpoint({
    apiUrl: params.apiUrl,
    serviceApiKey: params.serviceApiKey,
    clientType: params.clientType,
  });

  if (!res.ok) {
    throw new Error(`Failed to load agent config: ${res.status}`);
  }

  cachedConfig = (await res.json()) as AgentConfig;
  return cachedConfig;
}

export function createLLMProvider(config: AgentConfig) {
  return createOpenAI({
    baseURL: config.llm_base_url,
    apiKey: config.llm_api_key,
    // @ts-expect-error -- compatibility mode forces /chat/completions over /responses
    compatibility: "compatible",
  });
}

export function resetConfigCache(): void {
  cachedConfig = null;
}

/**
 * Fetch adapter-specific secrets from the API. NOT cached — called per
 * request to ensure tokens are fresh (the API handles caching + refresh).
 */
export async function loadAdapterSecrets(params: {
  apiUrl: string;
  serviceApiKey: string;
  adapter: "slack" | "linear";
}): Promise<Record<string, string>> {
  const res = await fetchAgentConfigEndpoint({
    apiUrl: params.apiUrl,
    serviceApiKey: params.serviceApiKey,
    clientType: params.adapter,
    adapter: params.adapter,
  });

  if (!res.ok) {
    throw new Error(`Failed to load adapter secrets: ${res.status}`);
  }

  return (await res.json()) as Record<string, string>;
}
