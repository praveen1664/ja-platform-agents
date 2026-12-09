import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@jas/core", () => ({
  SecretStore: vi.fn(),
  loadAgentConfig: vi.fn(),
  runAgent: vi.fn().mockResolvedValue({
    toUIMessageStreamResponse: () =>
      new Response("streamed", { headers: { "Content-Type": "text/event-stream" } }),
  }),
}));

import { createServer } from "../server.js";

function mockSecretStore(key: string) {
  return { get: () => key } as any;
}

describe("web server", () => {
  it("GET /health returns 200", async () => {
    const mockSkillsCatalog = { list: () => [] } as any;
    const app = await createServer({
      secretStore: mockSecretStore("test-key"),
      apiUrl: "http://api:8080",
      agentConfig: { llm_base_url: "http://llm", llm_api_key: "k" },
      skillsCatalog: mockSkillsCatalog,
    });

    const res = await app.request("/health");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok");
  });

  it("POST /chat returns 401 without valid key", async () => {
    const mockSkillsCatalog = { list: () => [] } as any;
    const app = await createServer({
      secretStore: mockSecretStore("test-key"),
      apiUrl: "http://api:8080",
      agentConfig: { llm_base_url: "http://llm", llm_api_key: "k" },
      skillsCatalog: mockSkillsCatalog,
    });

    const res = await app.request("/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [] }),
    });
    expect(res.status).toBe(401);
  });

  it("POST /chat returns 400 without X-On-Behalf-Of", async () => {
    const mockSkillsCatalog = { list: () => [] } as any;
    const app = await createServer({
      secretStore: mockSecretStore("test-key"),
      apiUrl: "http://api:8080",
      agentConfig: { llm_base_url: "http://llm", llm_api_key: "k" },
      skillsCatalog: mockSkillsCatalog,
    });

    const res = await app.request("/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer test-key",
      },
      body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
    });
    expect(res.status).toBe(400);
  });

  it("POST /chat returns 400 for whitespace-only X-On-Behalf-Of", async () => {
    const mockSkillsCatalog = { list: () => [] } as any;
    const app = await createServer({
      secretStore: mockSecretStore("test-key"),
      apiUrl: "http://api:8080",
      agentConfig: { llm_base_url: "http://llm", llm_api_key: "k" },
      skillsCatalog: mockSkillsCatalog,
    });

    const res = await app.request("/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer test-key",
        "X-On-Behalf-Of": "   ",
      },
      body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
    });
    expect(res.status).toBe(400);
  });
});
