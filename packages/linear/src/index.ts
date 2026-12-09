import { serve } from "@hono/node-server";
import {
  createPlatformClient,
  loadAgentConfig,
  loadAdapterSecrets,
  createSkillsCatalog,
  createUserIdentityCache,
} from "@jas/core";
import { createLinearApp } from "./app.js";

const PORT = parseInt(process.env.PORT || "8084", 10);

async function main() {
  console.log("[agents-linear] Starting...");

  const { secretStore, client } = await createPlatformClient({ clientType: "linear" });
  console.log("[agents-linear] Secret store initialized");

  const agentConfig = await loadAgentConfig(client);
  console.log("[agents-linear] Agent config loaded");

  // Load Linear secrets at startup (webhook secret is static)
  const linearSecrets = await loadAdapterSecrets({
    apiUrl: client.apiUrl,
    serviceApiKey: client.serviceApiKey,
    adapter: "linear",
  });
  const webhookSecret = linearSecrets.linear_webhook_secret;
  if (!webhookSecret) {
    throw new Error("Linear webhook secret not found in agent config");
  }
  console.log("[agents-linear] Secrets loaded from API");

  const skillsCatalog = createSkillsCatalog(client);
  await skillsCatalog.start();
  console.log(`[agents-linear] Skills loaded: ${skillsCatalog.list().length}`);

  const userIdentityCache = createUserIdentityCache(client);
  console.log(`[agents-linear] Identity cache ready`);

  const app = createLinearApp({
    webhookSecret,
    secretStore,
    apiUrl: client.apiUrl,
    agentConfig,
    skillsCatalog,
    userIdentityCache,
  });

  serve({ fetch: app.fetch, port: PORT }, () => {
    console.log(`[agents-linear] Listening on :${PORT}`);
  });
}

main().catch((err) => {
  console.error("[agents-linear] Fatal:", err);
  process.exit(1);
});
