import { describe, it, expect, vi } from "vitest";
import {
  determineOutcome,
  fetchIssueContext,
  isTerminal,
  transitionIssue,
  type IssueContext,
} from "../issue-state.js";

function ctx(overrides: Partial<IssueContext> = {}): IssueContext {
  return {
    issueId: "issue-1",
    currentStateType: "started",
    activeCycleId: "cycle-1",
    stateIds: {
      inProgress: "state-in-progress",
      blocked: "state-blocked",
      review: "state-review",
    },
    ...overrides,
  };
}

describe("determineOutcome", () => {
  it("returns 'blocked' when steps is empty", () => {
    expect(determineOutcome([])).toBe("blocked");
  });

  it("returns 'review' when any step called a PR-creating tool", () => {
    const steps = [
      { toolCalls: [{ toolName: "list-apps" }] },
      { toolCalls: [{ toolName: "create-app" }] },
    ];
    expect(determineOutcome(steps)).toBe("review");
  });
});

describe("isTerminal", () => {
  it("returns false when ctx is null", () => {
    expect(isTerminal(null)).toBe(false);
  });

  it("returns true when currentStateType is 'completed'", () => {
    expect(isTerminal(ctx({ currentStateType: "completed" }))).toBe(true);
  });

  it("returns true when currentStateType is 'canceled'", () => {
    expect(isTerminal(ctx({ currentStateType: "canceled" }))).toBe(true);
  });

  it("returns false for non-terminal started-type states", () => {
    expect(isTerminal(ctx({ currentStateType: "started" }))).toBe(false);
  });

  it("returns false when currentStateType is null", () => {
    expect(isTerminal(ctx({ currentStateType: null }))).toBe(false);
  });
});

function mockClientFor(
  response: unknown
): { _client: { rawRequest: ReturnType<typeof vi.fn> } } {
  return { _client: { rawRequest: vi.fn().mockResolvedValue({ data: response }) } };
}

const fullIssueResponse = {
  agentSession: {
    issue: {
      id: "issue-uuid-1",
      state: { type: "started" },
      team: {
        id: "team-uuid-1",
        activeCycle: { id: "cycle-uuid-1" },
        states: {
          nodes: [
            { id: "state-backlog", name: "Backlog" },
            { id: "state-in-progress", name: "In Progress" },
            { id: "state-blocked", name: "Blocked" },
            { id: "state-review", name: "Review" },
            { id: "state-done", name: "Done" },
          ],
        },
      },
    },
  },
};

describe("fetchIssueContext", () => {
  it("returns a populated IssueContext for a fully-configured team", async () => {
    const client = mockClientFor(fullIssueResponse);
    const result = await fetchIssueContext(client, "sess-1");
    expect(result).toEqual({
      issueId: "issue-uuid-1",
      currentStateType: "started",
      activeCycleId: "cycle-uuid-1",
      stateIds: {
        inProgress: "state-in-progress",
        blocked: "state-blocked",
        review: "state-review",
      },
    });
  });

  it("returns null when the query rejects (network / schema error)", async () => {
    const client = {
      _client: {
        rawRequest: vi.fn().mockRejectedValue(new Error("network boom")),
      },
    };
    const result = await fetchIssueContext(client, "sess-1");
    expect(result).toBeNull();
  });

  it("sets missing state slots to null when the team lacks a canonical state", async () => {
    const partial = {
      agentSession: {
        issue: {
          id: "issue-uuid-2",
          state: { type: "started" },
          team: {
            id: "team-uuid-2",
            activeCycle: { id: "cycle-uuid-2" },
            states: {
              nodes: [
                { id: "state-in-progress", name: "In Progress" },
                // no "Blocked", no "Review"
              ],
            },
          },
        },
      },
    };
    const client = mockClientFor(partial);
    const result = await fetchIssueContext(client, "sess-1");
    expect(result?.stateIds).toEqual({
      inProgress: "state-in-progress",
      blocked: null,
      review: null,
    });
  });

  it("sets activeCycleId to null when the team has no active cycle", async () => {
    const noCycle = {
      agentSession: {
        issue: {
          id: "issue-uuid-3",
          state: { type: "started" },
          team: {
            id: "team-uuid-3",
            activeCycle: null,
            states: { nodes: [] },
          },
        },
      },
    };
    const client = mockClientFor(noCycle);
    const result = await fetchIssueContext(client, "sess-1");
    expect(result?.activeCycleId).toBeNull();
  });

  it("returns null when the session has no issue (detached agent session)", async () => {
    const client = mockClientFor({ agentSession: { issue: null } });
    const result = await fetchIssueContext(client, "sess-1");
    expect(result).toBeNull();
  });

  it("passes sessionId as a GraphQL variable", async () => {
    const client = mockClientFor(fullIssueResponse);
    await fetchIssueContext(client, "sess-xyz");
    expect(client._client.rawRequest).toHaveBeenCalledWith(
      expect.stringContaining("agentSession"),
      { sessionId: "sess-xyz" }
    );
  });
});

describe("transitionIssue", () => {
  it("calls updateIssue with only stateId when cycleId is not provided", async () => {
    const updateIssue = vi.fn().mockResolvedValue({ success: true });
    const client = { updateIssue };
    await transitionIssue(client, "issue-1", "state-in-progress");
    expect(updateIssue).toHaveBeenCalledWith("issue-1", {
      stateId: "state-in-progress",
    });
  });

  it("calls updateIssue with stateId AND cycleId when cycleId is provided", async () => {
    const updateIssue = vi.fn().mockResolvedValue({ success: true });
    const client = { updateIssue };
    await transitionIssue(client, "issue-1", "state-in-progress", "cycle-xyz");
    expect(updateIssue).toHaveBeenCalledWith("issue-1", {
      stateId: "state-in-progress",
      cycleId: "cycle-xyz",
    });
  });

  it("omits cycleId from the payload when undefined (does not send null)", async () => {
    const updateIssue = vi.fn().mockResolvedValue({ success: true });
    const client = { updateIssue };
    await transitionIssue(client, "issue-1", "state-blocked", undefined);
    const [, payload] = updateIssue.mock.calls[0];
    expect(payload).toEqual({ stateId: "state-blocked" });
    expect("cycleId" in payload).toBe(false);
  });

  it("never throws even when updateIssue rejects — logs and swallows", async () => {
    const updateIssue = vi.fn().mockRejectedValue(new Error("conflict"));
    const client = { updateIssue };
    await expect(
      transitionIssue(client, "issue-1", "state-review")
    ).resolves.toBeUndefined();
  });
});
