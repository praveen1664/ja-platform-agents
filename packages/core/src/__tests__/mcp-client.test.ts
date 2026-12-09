import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { buildMCPTransportConfig } from "../mcp-client.js";

describe("buildMCPTransportConfig", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("builds transport config with default MCP_URL", () => {
    delete process.env.MCP_URL;
    const config = buildMCPTransportConfig({
      serviceApiKey: "test-key",
      onBehalfOf: "user@test.com",
    });

    expect(config).toEqual({
      type: "http",
      url: "http://mcp:8081/mcp",
      headers: {
        Authorization: "Bearer test-key",
        "X-On-Behalf-Of": "user@test.com",
      },
    });
  });

  it("uses MCP_URL from env", () => {
    process.env.MCP_URL = "http://custom-mcp:9090";
    const config = buildMCPTransportConfig({
      serviceApiKey: "key",
      onBehalfOf: "u@t.com",
    });

    expect(config.url).toBe("http://custom-mcp:9090/mcp");
  });

  it("includes correct auth headers", () => {
    const config = buildMCPTransportConfig({
      serviceApiKey: "my-api-key",
      onBehalfOf: "admin@justadvancetechnology.io",
    });

    expect(config.headers).toEqual({
      Authorization: "Bearer my-api-key",
      "X-On-Behalf-Of": "admin@justadvancetechnology.io",
    });
  });
});

describe("buildMCPTransportConfig — admin mode", () => {
  it("includes X-Admin-Mode header when adminMode is true", () => {
    const config = buildMCPTransportConfig({
      serviceApiKey: "k",
      onBehalfOf: "u@t.com",
      adminMode: true,
    });
    expect(config.headers["X-Admin-Mode"]).toBe("true");
  });

  it("omits X-Admin-Mode when adminMode is false or undefined", () => {
    const a = buildMCPTransportConfig({
      serviceApiKey: "k",
      onBehalfOf: "u@t.com",
      adminMode: false,
    });
    const b = buildMCPTransportConfig({
      serviceApiKey: "k",
      onBehalfOf: "u@t.com",
    });
    expect(a.headers["X-Admin-Mode"]).toBeUndefined();
    expect(b.headers["X-Admin-Mode"]).toBeUndefined();
  });
});
