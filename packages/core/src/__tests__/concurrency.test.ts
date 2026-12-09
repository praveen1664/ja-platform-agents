import { describe, it, expect, vi } from "vitest";
import { ConcurrencyLimiter } from "../concurrency.js";

describe("ConcurrencyLimiter", () => {
  it("allows up to maxConcurrent runs", async () => {
    const limiter = new ConcurrencyLimiter(2);
    const results: number[] = [];

    const task = async (id: number) => {
      results.push(id);
      await new Promise((r) => setTimeout(r, 50));
      return id;
    };

    const p1 = limiter.run(() => task(1));
    const p2 = limiter.run(() => task(2));

    await new Promise((r) => setTimeout(r, 10));
    expect(results).toEqual([1, 2]);

    await Promise.all([p1, p2]);
  });

  it("queues tasks beyond maxConcurrent", async () => {
    const limiter = new ConcurrencyLimiter(1);
    const order: string[] = [];

    const task = async (id: string, ms: number) => {
      order.push(`start-${id}`);
      await new Promise((r) => setTimeout(r, ms));
      order.push(`end-${id}`);
    };

    const p1 = limiter.run(() => task("a", 50));
    const p2 = limiter.run(() => task("b", 10));

    await Promise.all([p1, p2]);
    expect(order).toEqual(["start-a", "end-a", "start-b", "end-b"]);
  });
});
