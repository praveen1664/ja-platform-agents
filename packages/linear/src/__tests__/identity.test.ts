import { describe, it, expect, vi, beforeEach } from "vitest";
import { resolveLinearUserEmail } from "../identity.js";

describe("resolveLinearUserEmail", () => {
  const mockClient = {
    user: vi.fn(),
  } as any;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("resolves Linear user ID to email", async () => {
    mockClient.user.mockResolvedValueOnce({
      email: "advancetechie@justadvancetechnology.io",
    });

    const email = await resolveLinearUserEmail(mockClient, "user-uuid-123");
    expect(email).toBe("advancetechie@justadvancetechnology.io");
    expect(mockClient.user).toHaveBeenCalledWith("user-uuid-123");
  });

  it("throws if user has no email", async () => {
    mockClient.user.mockResolvedValueOnce({ email: null });

    await expect(
      resolveLinearUserEmail(mockClient, "user-no-email")
    ).rejects.toThrow("No email found for Linear user user-no-email");
  });
});
