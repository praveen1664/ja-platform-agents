import {
  createPlatformClient,
  loadAgentConfig,
  loadAdapterSecrets,
  createSkillsCatalog,
  createUserIdentityCache,
} from "@jas/core";
import { createSlackApp } from "./app.js";

const TRIGGER_EMOJI = "jas";

async function main() {
  console.log("[agents-slack] Starting...");

  const { secretStore, client } = await createPlatformClient({ clientType: "slack" });
  console.log("[agents-slack] Secret store initialized");

  // Load shared agent config (LLM, cached)
  const agentConfig = await loadAgentConfig(client);
  console.log("[agents-slack] Agent config loaded");

  // Load Slack-specific secrets from JAS API (reads from Infisical)
  const slackSecrets = await loadAdapterSecrets({
    apiUrl: client.apiUrl,
    serviceApiKey: client.serviceApiKey,
    adapter: "slack",
  });
  const botToken = slackSecrets.slack_bot_token;
  const appToken = slackSecrets.slack_app_token;
  if (!botToken || !appToken) {
    throw new Error(
      "Slack tokens not found in agent config — check Infisical at /apps/just-advance-hosting-services/slack-bot/"
    );
  }
  console.log("[agents-slack] Slack secrets loaded from API");

  const skillsCatalog = createSkillsCatalog(client);
  await skillsCatalog.start();
  console.log(`[agents-slack] Skills loaded: ${skillsCatalog.list().length}`);

  const userIdentityCache = createUserIdentityCache(client);
  console.log(`[agents-slack] Identity cache ready`);

  const app = createSlackApp({
    botToken,
    appToken,
    triggerEmoji: TRIGGER_EMOJI,
    secretStore,
    apiUrl: client.apiUrl,
    agentConfig,
    skillsCatalog,
    userIdentityCache,
  });

  await app.start();
  console.log(`[agents-slack] Running (trigger: :${TRIGGER_EMOJI}:)`);
}

main().catch((err) => {
  console.error("[agents-slack] Fatal:", err);
  process.exit(1);
});
