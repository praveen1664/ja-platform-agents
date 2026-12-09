import { describe, it, expect, vi, beforeEach } from "vitest";
import { UserResolver } from "../identity.js";

describe("UserResolver", () => {
  const mockClient = {
    users: {
      info: vi.fn(),
    },
  } as any;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("resolves Slack user ID to email", async () => {
    mockClient.users.info.mockResolvedValueOnce({
      ok: true,
      user: { profile: { email: "advancetechie@justadvancetechnology.io" } },
    });

    const resolver = new UserResolver(mockClient);
    const email = await resolver.resolve("U12345");
    expect(email).toBe("advancetechie@justadvancetechnology.io");
  });

  it("caches resolved email", async () => {
    mockClient.users.info.mockResolvedValueOnce({
      ok: true,
      user: { profile: { email: "advancetechie@justadvancetechnology.io" } },
    });

    const resolver = new UserResolver(mockClient);
    await resolver.resolve("U12345");
    await resolver.resolve("U12345");

    expect(mockClient.users.info).toHaveBeenCalledTimes(1);
  });

  it("throws if user has no email", async () => {
    mockClient.users.info.mockResolvedValueOnce({
      ok: true,
      user: { profile: {} },
    });

    const resolver = new UserResolver(mockClient);
    await expect(resolver.resolve("U99999")).rejects.toThrow(
      "No email found for Slack user U99999"
    );
  });

  it("throws if API call fails", async () => {
    mockClient.users.info.mockResolvedValueOnce({
      ok: false,
      error: "user_not_found",
    });

    const resolver = new UserResolver(mockClient);
    await expect(resolver.resolve("UBAD")).rejects.toThrow("user_not_found");
  });
});
