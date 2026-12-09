import { Hono } from "hono";
import { SecretStore, SkillsCatalog, type AgentConfig } from "@jas/core";
import { validateServiceKey } from "./auth.js";
import { handleChat } from "./chat.js";

export async function createServer(params: {
  secretStore: SecretStore;
  apiUrl: string;
  agentConfig: AgentConfig;
  skillsCatalog: SkillsCatalog;
}) {
  const app = new Hono();

  app.get("/health", (c) => c.text("ok"));

  app.post("/chat", async (c) => {
    const authHeader = c.req.header("Authorization");
    if (!validateServiceKey(authHeader, params.secretStore.get())) {
      return c.json({ error: "Unauthorized" }, 401);
    }

    return handleChat(c, {
      serviceApiKey: params.secretStore.get(),
      apiUrl: params.apiUrl,
      agentConfig: params.agentConfig,
      skillsCatalog: params.skillsCatalog,
    });
  });

  return app;
}
