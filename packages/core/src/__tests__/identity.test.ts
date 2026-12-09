import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  UserIdentityCache,
  createUserIdentityCache,
  isAdminEligible,
  resolveAgentIdentity,
  type UserIdentity,
} from "../identity.js";
import { log } from "../logger.js";

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

describe("isAdminEligible", () => {
  it("returns true when groups include role_ja_admin", () => {
    expect(isAdminEligible(["role_ja_admin", "role_x"])).toBe(true);
  });

  it("returns true when groups include role_ja_platform_devops", () => {
    expect(isAdminEligible(["role_ja_platform_devops"])).toBe(true);
  });

  it("returns false when groups have neither", () => {
    expect(isAdminEligible(["role_alpha_lima_devops"])).toBe(false);
  });

  it("returns false for empty list", () => {
    expect(isAdminEligible([])).toBe(false);
  });
});

describe("resolveAgentIdentity", () => {
  let infoSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    infoSpy = vi.spyOn(log, "info").mockImplementation(() => {});
  });

  afterEach(() => {
    infoSpy.mockRestore();
  });

  const cacheReturning = (groups: string[]): UserIdentityCache =>
    ({
      get: vi.fn().mockResolvedValue({ email: "u@x.com", groups }),
    }) as unknown as UserIdentityCache;

  it("returns adminMode=true and logs auto-enable for eligible groups", async () => {
    const cache = cacheReturning(["role_ja_admin"]);

    const { identity, adminMode } = await resolveAgentIdentity(
      cache,
      "u@x.com"
    );

    expect(adminMode).toBe(true);
    expect(identity.groups).toEqual(["role_ja_admin"]);
    expect(cache.get).toHaveBeenCalledWith("u@x.com");
    expect(infoSpy).toHaveBeenCalledWith(
      "[agent] auto-enabling admin mode for eligible user u@x.com"
    );
  });

  it("returns adminMode=false and does not log for non-eligible groups", async () => {
    const cache = cacheReturning(["role_alpha_lima_devops"]);

    const { adminMode } = await resolveAgentIdentity(cache, "u@x.com");

    expect(adminMode).toBe(false);
    expect(infoSpy).not.toHaveBeenCalled();
  });
});

describe("UserIdentityCache", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("fetches identity from /api/v1/me on first lookup", async () => {
    const identity: UserIdentity = {
      email: "advancetechie@justadvancetechnology.io",
      groups: ["role_ja_admin"],
    };
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => identity,
    });

    const cache = new UserIdentityCache({
      apiUrl: "http://api:8080",
      serviceApiKey: "k",
      ttlMs: 60_000,
    });

    const got = await cache.get("advancetechie@justadvancetechnology.io");
    expect(got).toEqual(identity);

    expect(mockFetch).toHaveBeenCalledWith(
      "http://api:8080/api/v1/me",
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: "Bearer k",
          "X-On-Behalf-Of": "advancetechie@justadvancetechnology.io",
        }),
      })
    );
  });

  it("returns cached identity on second lookup within TTL", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ email: "u@x.com", groups: ["role_x"] }),
    });

    const cache = new UserIdentityCache({
      apiUrl: "http://api:8080",
      serviceApiKey: "k",
      ttlMs: 60_000,
    });

    await cache.get("u@x.com");
    await cache.get("u@x.com");

    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("re-fetches after TTL expires", async () => {
    mockFetch
      .mockResolvedValueOnce({ ok: true, json: async () => ({ email: "u@x.com", groups: ["a"] }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ email: "u@x.com", groups: ["b"] }) });

    const cache = new UserIdentityCache({
      apiUrl: "http://api:8080",
      serviceApiKey: "k",
      ttlMs: 1,
    });

    const first = await cache.get("u@x.com");
    expect(first.groups).toEqual(["a"]);

    await new Promise((r) => setTimeout(r, 10));

    const second = await cache.get("u@x.com");
    expect(second.groups).toEqual(["b"]);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it("caches different emails independently", async () => {
    mockFetch
      .mockResolvedValueOnce({ ok: true, json: async () => ({ email: "a@x.com", groups: ["a"] }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ email: "b@x.com", groups: ["b"] }) });

    const cache = new UserIdentityCache({
      apiUrl: "http://api:8080",
      serviceApiKey: "k",
      ttlMs: 60_000,
    });

    const a = await cache.get("a@x.com");
    const b = await cache.get("b@x.com");

    expect(a.groups).toEqual(["a"]);
    expect(b.groups).toEqual(["b"]);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it("throws on HTTP error response", async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 500 });

    const cache = new UserIdentityCache({
      apiUrl: "http://api:8080",
      serviceApiKey: "k",
      ttlMs: 60_000,
    });

    await expect(cache.get("u@x.com")).rejects.toThrow(
      "Failed to fetch user identity: 500"
    );
  });
});

describe("createUserIdentityCache", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("caches within the 5-minute default TTL and re-fetches after it", async () => {
    mockFetch
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ email: "u@x.com", groups: ["a"] }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ email: "u@x.com", groups: ["b"] }),
      });

    const cache = createUserIdentityCache({
      apiUrl: "http://api:8080",
      serviceApiKey: "k",
    });

    const first = await cache.get("u@x.com");
    expect(first.groups).toEqual(["a"]);

    // Still inside the 5-minute window — served from cache.
    await vi.advanceTimersByTimeAsync(4 * 60 * 1000);
    const cached = await cache.get("u@x.com");
    expect(cached.groups).toEqual(["a"]);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    // Past the 5-minute window — re-fetched.
    await vi.advanceTimersByTimeAsync(2 * 60 * 1000);
    const refreshed = await cache.get("u@x.com");
    expect(refreshed.groups).toEqual(["b"]);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it("honors an explicit TTL override", async () => {
    mockFetch
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ email: "u@x.com", groups: ["a"] }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ email: "u@x.com", groups: ["b"] }),
      });

    const cache = createUserIdentityCache({
      apiUrl: "http://api:8080",
      serviceApiKey: "k",
      ttlMs: 1_000,
    });

    await cache.get("u@x.com");
    await vi.advanceTimersByTimeAsync(1_001);
    const refreshed = await cache.get("u@x.com");
    expect(refreshed.groups).toEqual(["b"]);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });
});
