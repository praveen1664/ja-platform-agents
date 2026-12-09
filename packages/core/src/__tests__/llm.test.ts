import { describe, it, expect, vi, beforeEach } from "vitest";
import { createOpenAI } from "@ai-sdk/openai";
import {
  loadAgentConfig,
  loadAdapterSecrets,
  resetConfigCache,
  createLLMProvider,
} from "../llm.js";

vi.mock("@ai-sdk/openai", () => ({
  createOpenAI: vi.fn(() => ({ chat: vi.fn() })),
}));

// Mock fetch globally
const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

describe("loadAgentConfig", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetConfigCache();
  });

  it("fetches config from JAS API", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        llm_base_url: "https://llm-proxy.example.com/v1",
        llm_api_key: "sk-test-key",
      }),
    });

    const config = await loadAgentConfig({
      apiUrl: "http://api:8080",
      serviceApiKey: "svc-key",
    });

    expect(config).toEqual({
      llm_base_url: "https://llm-proxy.example.com/v1",
      llm_api_key: "sk-test-key",
    });

    expect(mockFetch).toHaveBeenCalledWith(
      "http://api:8080/api/v1/agent/config",
      {
        headers: {
          Authorization: "Bearer svc-key",
          Accept: "application/json",
          "X-Client-Type": "agent",
        },
      }
    );
  });

  it("throws on non-OK response", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 403,
    });

    await expect(
      loadAgentConfig({ apiUrl: "http://api:8080", serviceApiKey: "bad-key" })
    ).rejects.toThrow("Failed to load agent config: 403");
  });

  it("caches config after first load", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        llm_base_url: "https://llm.example.com/v1",
        llm_api_key: "sk-key",
      }),
    });

    await loadAgentConfig({ apiUrl: "http://api:8080", serviceApiKey: "key" });
    await loadAgentConfig({ apiUrl: "http://api:8080", serviceApiKey: "key" });

    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});

describe("createLLMProvider", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("builds an OpenAI-compatible provider from the agent config", () => {
    createLLMProvider({
      llm_base_url: "https://llm-proxy.example.com/v1",
      llm_api_key: "sk-provider-key",
    });

    expect(createOpenAI).toHaveBeenCalledWith(
      expect.objectContaining({
        baseURL: "https://llm-proxy.example.com/v1",
        apiKey: "sk-provider-key",
        compatibility: "compatible",
      })
    );
  });
});

describe("loadAdapterSecrets", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("fetches slack secrets from API with adapter query param", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        slack_bot_token: "xoxb-test",
        slack_app_token: "xapp-test",
      }),
    });

    const secrets = await loadAdapterSecrets({
      apiUrl: "http://api:8080",
      serviceApiKey: "svc-key",
      adapter: "slack",
    });

    expect(secrets).toEqual({
      slack_bot_token: "xoxb-test",
      slack_app_token: "xapp-test",
    });

    expect(mockFetch).toHaveBeenCalledWith(
      "http://api:8080/api/v1/agent/config?adapter=slack",
      {
        headers: {
          Authorization: "Bearer svc-key",
          Accept: "application/json",
          "X-Client-Type": "slack",
        },
      }
    );
  });

  it("fetches linear secrets from API with adapter query param", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        linear_access_token: "lin-tok",
        linear_webhook_secret: "whsec-test",
      }),
    });

    const secrets = await loadAdapterSecrets({
      apiUrl: "http://api:8080",
      serviceApiKey: "svc-key",
      adapter: "linear",
    });

    expect(secrets).toEqual({
      linear_access_token: "lin-tok",
      linear_webhook_secret: "whsec-test",
    });

    expect(mockFetch).toHaveBeenCalledWith(
      "http://api:8080/api/v1/agent/config?adapter=linear",
      expect.any(Object)
    );
  });

  it("throws on non-OK response", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 500,
    });

    await expect(
      loadAdapterSecrets({
        apiUrl: "http://api:8080",
        serviceApiKey: "svc-key",
        adapter: "slack",
      })
    ).rejects.toThrow("Failed to load adapter secrets: 500");
  });

  it("is NOT cached — each call hits the API", async () => {
    mockFetch
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ slack_bot_token: "tok-1" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ slack_bot_token: "tok-2" }),
      });

    const first = await loadAdapterSecrets({
      apiUrl: "http://api:8080",
      serviceApiKey: "key",
      adapter: "slack",
    });
    const second = await loadAdapterSecrets({
      apiUrl: "http://api:8080",
      serviceApiKey: "key",
      adapter: "slack",
    });

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(first.slack_bot_token).toBe("tok-1");
    expect(second.slack_bot_token).toBe("tok-2");
  });
});
