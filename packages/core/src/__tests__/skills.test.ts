import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  SkillsCatalog,
  createSkillsCatalog,
  type SkillIndexEntry,
} from "../skills.js";

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

describe("SkillsCatalog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("fetches and stores the skills index", async () => {
    const entries: SkillIndexEntry[] = [
      { name: "test-skill", description: "test", triggers: ["t"] },
    ];
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ skills: entries }),
    });

    const cat = new SkillsCatalog({
      apiUrl: "http://api:8080",
      serviceApiKey: "k",
      refreshIntervalMs: 60_000,
    });
    await cat.start();

    expect(cat.list()).toEqual(entries);
    cat.stop();
  });

  it("starts with empty index on initial load failure (non-fatal)", async () => {
    mockFetch.mockRejectedValueOnce(new Error("network down"));

    const cat = new SkillsCatalog({
      apiUrl: "http://api:8080",
      serviceApiKey: "k",
      refreshIntervalMs: 60_000,
    });
    await cat.start();

    expect(cat.list()).toEqual([]);
    cat.stop();
  });

  it("keeps old values on refresh failure", async () => {
    const entries: SkillIndexEntry[] = [
      { name: "a", description: "a", triggers: ["a"] },
    ];
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ skills: entries }),
    });

    const cat = new SkillsCatalog({
      apiUrl: "http://api:8080",
      serviceApiKey: "k",
      refreshIntervalMs: 1,
    });
    await cat.start();

    // Simulate failed refresh
    mockFetch.mockRejectedValueOnce(new Error("fail"));
    await new Promise((r) => setTimeout(r, 10));

    expect(cat.list()).toEqual(entries);
    cat.stop();
  });
});

describe("createSkillsCatalog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("refreshes on the 5-minute default cadence", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ skills: [] }),
    });

    const cat = createSkillsCatalog({
      apiUrl: "http://api:8080",
      serviceApiKey: "k",
    });
    await cat.start();
    expect(mockFetch).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    cat.stop();
  });

  it("honors an explicit refresh interval override", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ skills: [] }),
    });

    const cat = createSkillsCatalog({
      apiUrl: "http://api:8080",
      serviceApiKey: "k",
      refreshIntervalMs: 1_000,
    });
    await cat.start();

    await vi.advanceTimersByTimeAsync(1_000);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    cat.stop();
  });
});
