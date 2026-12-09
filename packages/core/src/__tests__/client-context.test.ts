import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  jasApiHeaders,
  createPlatformClient,
  DEFAULT_JAS_API_URL,
} from "../client-context.js";

describe("jasApiHeaders", () => {
  it("builds the standard service-key auth header block", () => {
    expect(jasApiHeaders({ serviceApiKey: "svc-key", clientType: "slack" })).toEqual({
      Authorization: "Bearer svc-key",
      Accept: "application/json",
      "X-Client-Type": "slack",
    });
  });

  it("defaults X-Client-Type to 'agent' when clientType is omitted", () => {
    expect(jasApiHeaders({ serviceApiKey: "svc-key" })).toEqual({
      Authorization: "Bearer svc-key",
      Accept: "application/json",
      "X-Client-Type": "agent",
    });
  });

  it("adds X-On-Behalf-Of when onBehalfOf is provided", () => {
    expect(
      jasApiHeaders(
        { serviceApiKey: "svc-key", clientType: "linear" },
        { onBehalfOf: "advancetechie@justadvancetechnology.io" }
      )
    ).toEqual({
      Authorization: "Bearer svc-key",
      Accept: "application/json",
      "X-Client-Type": "linear",
      "X-On-Behalf-Of": "advancetechie@justadvancetechnology.io",
    });
  });

  it("omits X-On-Behalf-Of for an empty onBehalfOf value", () => {
    const headers = jasApiHeaders(
      { serviceApiKey: "svc-key" },
      { onBehalfOf: "" }
    );
    expect(headers).not.toHaveProperty("X-On-Behalf-Of");
  });
});

describe("createPlatformClient", () => {
  const prevServiceKey = process.env.JAS_SERVICE_API_KEY;
  const prevApiUrl = process.env.JAS_API_URL;

  beforeEach(() => {
    process.env.JAS_SERVICE_API_KEY = "svc-key";
    delete process.env.JAS_API_URL;
  });

  afterEach(() => {
    if (prevServiceKey === undefined) delete process.env.JAS_SERVICE_API_KEY;
    else process.env.JAS_SERVICE_API_KEY = prevServiceKey;
    if (prevApiUrl === undefined) delete process.env.JAS_API_URL;
    else process.env.JAS_API_URL = prevApiUrl;
  });

  it("starts the secret store and assembles the context with the clientType", async () => {
    const { secretStore, client } = await createPlatformClient({ clientType: "slack" });
    try {
      expect(client).toEqual({
        apiUrl: DEFAULT_JAS_API_URL,
        serviceApiKey: "svc-key",
        clientType: "slack",
      });
      // store is started: get() returns the fetched key rather than throwing
      expect(secretStore.get()).toBe("svc-key");
    } finally {
      secretStore.stop();
    }
  });

  it("resolves apiUrl from JAS_API_URL when set", async () => {
    process.env.JAS_API_URL = "http://jas.internal:9000";
    const { secretStore, client } = await createPlatformClient({ clientType: "web" });
    try {
      expect(client.apiUrl).toBe("http://jas.internal:9000");
    } finally {
      secretStore.stop();
    }
  });

  it("prefers an explicit apiUrl override over the env var", async () => {
    process.env.JAS_API_URL = "http://from-env:9000";
    const { secretStore, client } = await createPlatformClient({
      clientType: "linear",
      apiUrl: "http://explicit:1234",
    });
    try {
      expect(client.apiUrl).toBe("http://explicit:1234");
    } finally {
      secretStore.stop();
    }
  });
});
