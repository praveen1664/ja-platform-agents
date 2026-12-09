import { serve } from "@hono/node-server";
import {
  createPlatformClient,
  loadAgentConfig,
  createSkillsCatalog,
} from "@jas/core";
import { createServer } from "./server.js";

const PORT = parseInt(process.env.PORT || "8082", 10);

async function main() {
  console.log("[agents-web] Starting...");

  const { secretStore, client } = await createPlatformClient({ clientType: "web" });
  console.log("[agents-web] Secret store initialized");

  const agentConfig = await loadAgentConfig(client);
  console.log("[agents-web] Agent config loaded:", agentConfig.llm_base_url);

  const skillsCatalog = createSkillsCatalog(client);
  await skillsCatalog.start();
  console.log(`[agents-web] Skills loaded: ${skillsCatalog.list().length}`);

  const app = await createServer({ secretStore, apiUrl: client.apiUrl, agentConfig, skillsCatalog });

  serve({ fetch: app.fetch, port: PORT }, () => {
    console.log(`[agents-web] Listening on :${PORT}`);
  });
}

main().catch((err) => {
  console.error("[agents-web] Fatal:", err);
  process.exit(1);
});
