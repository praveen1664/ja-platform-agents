import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { SecretStore, createServiceKeySecretStore } from "../secrets.js";

describe("SecretStore", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns initial value from fetchFn", async () => {
    const store = new SecretStore({
      fetchFn: async () => "secret-v1",
      pollIntervalMs: 300_000,
    });
    await store.start();
    expect(store.get()).toBe("secret-v1");
    store.stop();
  });

  it("refreshes value on poll interval", async () => {
    let version = 1;
    const store = new SecretStore({
      fetchFn: async () => `secret-v${version++}`,
      pollIntervalMs: 300_000,
    });
    await store.start();
    expect(store.get()).toBe("secret-v1");

    await vi.advanceTimersByTimeAsync(300_000);
    expect(store.get()).toBe("secret-v2");
    store.stop();
  });

  it("keeps old value if fetch fails", async () => {
    let callCount = 0;
    const store = new SecretStore({
      fetchFn: async () => {
        callCount++;
        if (callCount === 2) throw new Error("network error");
        return `secret-v${callCount}`;
      },
      pollIntervalMs: 300_000,
    });
    await store.start();
    expect(store.get()).toBe("secret-v1");

    await vi.advanceTimersByTimeAsync(300_000);
    expect(store.get()).toBe("secret-v1");
    store.stop();
  });

  it("throws if get() called before start()", () => {
    const store = new SecretStore({
      fetchFn: async () => "secret",
      pollIntervalMs: 300_000,
    });
    expect(() => store.get()).toThrow("SecretStore not started");
  });

  it("stop() clears the timer", async () => {
    const fetchFn = vi.fn().mockResolvedValue("secret");
    const store = new SecretStore({ fetchFn, pollIntervalMs: 300_000 });
    await store.start();
    store.stop();

    await vi.advanceTimersByTimeAsync(600_000);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});

describe("createServiceKeySecretStore", () => {
  const original = process.env.JAS_SERVICE_API_KEY;

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    if (original === undefined) delete process.env.JAS_SERVICE_API_KEY;
    else process.env.JAS_SERVICE_API_KEY = original;
  });

  it("reads the service key from JAS_SERVICE_API_KEY", async () => {
    process.env.JAS_SERVICE_API_KEY = "svc-key-1";
    const store = createServiceKeySecretStore();
    await store.start();
    expect(store.get()).toBe("svc-key-1");
    store.stop();
  });

  it("throws if JAS_SERVICE_API_KEY is not set", async () => {
    delete process.env.JAS_SERVICE_API_KEY;
    const store = createServiceKeySecretStore();
    await expect(store.start()).rejects.toThrow("JAS_SERVICE_API_KEY not set");
  });

  it("re-reads the env var on each poll using the 5-minute default", async () => {
    process.env.JAS_SERVICE_API_KEY = "svc-key-1";
    const store = createServiceKeySecretStore();
    await store.start();
    expect(store.get()).toBe("svc-key-1");

    process.env.JAS_SERVICE_API_KEY = "svc-key-2";
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    expect(store.get()).toBe("svc-key-2");
    store.stop();
  });

  it("honors a custom poll interval", async () => {
    process.env.JAS_SERVICE_API_KEY = "svc-key-1";
    const store = createServiceKeySecretStore({ pollIntervalMs: 1_000 });
    await store.start();

    process.env.JAS_SERVICE_API_KEY = "svc-key-2";
    await vi.advanceTimersByTimeAsync(1_000);
    expect(store.get()).toBe("svc-key-2");
    store.stop();
  });
});
