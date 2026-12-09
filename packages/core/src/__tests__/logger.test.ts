import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { log, withLogContext, getLogTag } from "../logger.js";

describe("logger", () => {
  let infoSpy: ReturnType<typeof vi.spyOn>;
  let warnSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    infoSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    infoSpy.mockRestore();
    warnSpy.mockRestore();
    errorSpy.mockRestore();
  });

  it("emits no prefix when no context is active", () => {
    log.info("hello");
    expect(infoSpy).toHaveBeenCalledWith("hello");
  });

  it("prefixes with [tag] when inside withLogContext", () => {
    withLogContext("JA-1709", () => {
      log.info("hello");
    });
    expect(infoSpy).toHaveBeenCalledWith("[JA-1709] hello");
  });

  it("restores outer context after inner context exits", () => {
    withLogContext("outer", () => {
      log.info("before-inner");
      withLogContext("inner", () => {
        log.info("during-inner");
      });
      log.info("after-inner");
    });
    expect(infoSpy).toHaveBeenNthCalledWith(1, "[outer] before-inner");
    expect(infoSpy).toHaveBeenNthCalledWith(2, "[inner] during-inner");
    expect(infoSpy).toHaveBeenNthCalledWith(3, "[outer] after-inner");
  });

  it("does not leak between concurrent contexts", async () => {
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

    await Promise.all([
      withLogContext("A", async () => {
        await sleep(10);
        log.info("from-A-after-sleep");
      }),
      withLogContext("B", async () => {
        await sleep(5);
        log.info("from-B-after-sleep");
      }),
    ]);

    const calls = infoSpy.mock.calls.map((c: unknown[]) => c[0] as string);
    expect(calls).toContain("[A] from-A-after-sleep");
    expect(calls).toContain("[B] from-B-after-sleep");
    // Verify no tag leaked into the wrong log line.
    for (const line of calls) {
      if (line.includes("from-A")) expect(line).toMatch(/^\[A\]/);
      if (line.includes("from-B")) expect(line).toMatch(/^\[B\]/);
    }
  });

  it("propagates through awaited Promises", async () => {
    await withLogContext("TAG", async () => {
      await Promise.resolve();
      log.info("after-await");
    });
    expect(infoSpy).toHaveBeenCalledWith("[TAG] after-await");
  });

  it("propagates through setTimeout callbacks", async () => {
    await withLogContext("TIMER", async () => {
      await new Promise<void>((resolve) => {
        setTimeout(() => {
          log.info("inside-timer");
          resolve();
        }, 5);
      });
    });
    expect(infoSpy).toHaveBeenCalledWith("[TIMER] inside-timer");
  });

  it("routes warn to console.warn and error to console.error with prefix", () => {
    withLogContext("TAG", () => {
      log.warn("warn-msg");
      log.error("err-msg");
    });
    expect(warnSpy).toHaveBeenCalledWith("[TAG] warn-msg");
    expect(errorSpy).toHaveBeenCalledWith("[TAG] err-msg");
  });

  it("getLogTag returns active tag or undefined", () => {
    expect(getLogTag()).toBeUndefined();
    withLogContext("JA-1", () => {
      expect(getLogTag()).toBe("JA-1");
    });
    expect(getLogTag()).toBeUndefined();
  });

  it("passes trailing arguments through untouched", () => {
    const payload = { userId: 42 };
    withLogContext("TAG", () => {
      log.info("msg", payload, 123);
    });
    expect(infoSpy).toHaveBeenCalledWith("[TAG] msg", payload, 123);
  });

  it("prepends tag as standalone arg when first arg is not a string", () => {
    const err = new Error("boom");
    withLogContext("TAG", () => {
      log.error(err);
    });
    expect(errorSpy).toHaveBeenCalledWith("[TAG]", err);
  });
});
