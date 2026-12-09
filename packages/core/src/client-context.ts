import { createServiceKeySecretStore, type SecretStore } from "./secrets.js";

/** Default JAS platform API base URL used when JAS_API_URL is unset. */
export const DEFAULT_JAS_API_URL = "http://api:8080";

/**
 * Connection context for authenticating to the JAS platform API as a service
 * client. Single source of truth for the `apiUrl` / `serviceApiKey` /
 * `clientType` triple that every adapter threads through the config, skills,
 * and identity calls.
 */
export interface PlatformClientContext {
  apiUrl: string;
  serviceApiKey: string;
  /** Sent as the X-Client-Type header; defaults to "agent" when omitted. */
  clientType?: string;
}

/**
 * Bootstraps the platform connection shared by every adapter entrypoint:
 * resolves the API base URL (the `JAS_API_URL` env var falling back to
 * {@link DEFAULT_JAS_API_URL}), creates and starts the service-key
 * {@link SecretStore}, and assembles the {@link PlatformClientContext}. Returns
 * both the started store (for request-time auth/refresh) and the context (for
 * config/skills/identity calls), so the three `index.ts` main()s share one
 * source of truth for the URL default and the create→start→context sequence.
 */
export async function createPlatformClient(opts: {
  clientType: string;
  apiUrl?: string;
}): Promise<{ secretStore: SecretStore; client: PlatformClientContext }> {
  const apiUrl = opts.apiUrl || process.env.JAS_API_URL || DEFAULT_JAS_API_URL;
  const secretStore = createServiceKeySecretStore();
  await secretStore.start();
  const client: PlatformClientContext = {
    apiUrl,
    serviceApiKey: secretStore.get(),
    clientType: opts.clientType,
  };
  return { secretStore, client };
}

/**
 * Builds the standard header block for an authenticated GET against the JAS
 * platform API. Single source of truth for the service-key bearer auth, the
 * JSON `Accept`, and the `X-Client-Type` convention (defaulting to "agent" when
 * the context omits it) — shared by the agent-config, skills, and identity
 * calls so the header shape is spelled once. Pass `onBehalfOf` to add the
 * `X-On-Behalf-Of` header for per-user calls.
 */
export function jasApiHeaders(
  client: Pick<PlatformClientContext, "serviceApiKey" | "clientType">,
  opts?: { onBehalfOf?: string }
): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${client.serviceApiKey}`,
    Accept: "application/json",
    "X-Client-Type": client.clientType || "agent",
  };
  if (opts?.onBehalfOf) {
    headers["X-On-Behalf-Of"] = opts.onBehalfOf;
  }
  return headers;
}
