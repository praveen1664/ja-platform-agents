import { describe, it, expect, vi, beforeEach } from "vitest";
import { verifyWebhookSignature, handleSessionEvent } from "../handlers.js";
import { createHmac } from "node:crypto";

describe("verifyWebhookSignature", () => {
  const secret = "whsec_test123";

  it("returns true for valid signature", () => {
    const body = '{"action":"created"}';
    const signature = createHmac("sha256", secret)
      .update(body)
      .digest("hex");

    expect(verifyWebhookSignature(body, signature, secret)).toBe(true);
  });

  it("returns false for invalid signature", () => {
    expect(verifyWebhookSignature("body", "bad-sig", secret)).toBe(false);
  });
});

describe("handleSessionEvent", () => {
  const mockDeps: any = {
    resolveEmail: vi.fn(),
    parseContext: vi.fn(),
    fetchSessionHistory: vi.fn(),
    fetchIssueContext: vi.fn(),
    transitionIssue: vi.fn(),
    runAgent: vi.fn(),
    emitterFactory: vi.fn(),
    userIdentityCache: { get: vi.fn() },
    serviceApiKey: "test-key",
    apiUrl: "http://api:8080",
    agentConfig: { llm_base_url: "http://llm", llm_api_key: "k" },
    limiter: { active: 0, run: vi.fn() },
    skillsCatalog: { list: () => [] } as any,
  };

  // Default issue context shape used by transition tests below. Existing
  // tests keep the default (null) from fetchIssueContext so no transitions
  // are attempted — preserves existing test semantics.
  const defaultIssueCtx = {
    issueId: "issue-1",
    currentStateType: "started",
    activeCycleId: "cycle-1",
    stateIds: {
      inProgress: "state-in-progress",
      blocked: "state-blocked",
      review: "state-review",
    },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockDeps.limiter.run = vi.fn().mockImplementation((fn: any) => fn());
    // Default to a non-eligible user. Individual tests can override.
    mockDeps.userIdentityCache.get = vi
      .fn()
      .mockResolvedValue({ email: "user@test.com", groups: [] });
    // Default to no-op transitions (fetchIssueContext returns null) so
    // existing tests remain unaffected. Tests that exercise transition
    // behavior override fetchIssueContext to return defaultIssueCtx.
    mockDeps.fetchIssueContext = vi.fn().mockResolvedValue(null);
    mockDeps.transitionIssue = vi.fn().mockResolvedValue(undefined);
  });

  it("processes created event end-to-end", async () => {
    const mockEmitter = {
      thought: vi.fn(),
      action: vi.fn(),
      response: vi.fn(),
      error: vi.fn(),
    };
    mockDeps.emitterFactory.mockReturnValue(mockEmitter);
    mockDeps.resolveEmail.mockResolvedValue("user@test.com");
    mockDeps.parseContext.mockReturnValue([
      { role: "user", content: "Deploy lima" },
    ]);
    mockDeps.runAgent.mockResolvedValue({
      textStream: (async function* () {
        yield "Done. PR: https://github.com/...";
      })(),
      steps: Promise.resolve([]),
    });

    await handleSessionEvent({
      action: "created",
      sessionId: "sess-1",
      userId: "user-1",
      promptContext: "<context><issue><title>Deploy lima</title></issue></context>",
      deps: mockDeps as any,
    });

    expect(mockEmitter.thought).toHaveBeenCalledWith("Analyzing the request...");
    expect(mockDeps.runAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        adapter: "linear",
        userEmail: "user@test.com",
      })
    );
  });

  it("does not call runAgent with empty-content messages; emits a clear error", async () => {
    // Reproduces the production bug: prompted event with empty promptContext
    // produces [{role:"user", content:""}] from parseContext, which would send
    // an empty text content block to Anthropic and crash the request.
    const mockEmitter = {
      thought: vi.fn(),
      action: vi.fn(),
      response: vi.fn(),
      error: vi.fn(),
    };
    mockDeps.emitterFactory.mockReturnValue(mockEmitter);
    mockDeps.resolveEmail.mockResolvedValue("user@test.com");
    mockDeps.parseContext.mockReturnValue([{ role: "user", content: "" }]);

    await handleSessionEvent({
      action: "prompted",
      sessionId: "sess-2",
      userId: "user-1",
      promptContext: "",
      deps: mockDeps as any,
    });

    expect(mockDeps.runAgent).not.toHaveBeenCalled();
    expect(mockEmitter.error).toHaveBeenCalled();
    const errArg = mockEmitter.error.mock.calls[0][0];
    expect(errArg).toMatch(/empty|no.*content/i);
  });

  it("uses fetched session history for prompted events and appends new user message", async () => {
    const mockEmitter = {
      thought: vi.fn(),
      action: vi.fn(),
      response: vi.fn(),
      error: vi.fn(),
    };
    mockDeps.emitterFactory.mockReturnValue(mockEmitter);
    mockDeps.resolveEmail.mockResolvedValue("user@test.com");
    // parseContext should NOT be called for prompted when fetchSessionHistory succeeds
    mockDeps.fetchSessionHistory.mockResolvedValue([
      { role: "user", content: "initial ask about Bravo" },
      { role: "assistant", content: "no Bravo project visible" },
    ]);
    mockDeps.runAgent.mockResolvedValue({
      textStream: (async function* () {
        yield "follow-up answer";
      })(),
      steps: Promise.resolve([]),
    });

    await handleSessionEvent({
      action: "prompted",
      sessionId: "sess-9",
      userId: "user-1",
      promptContext: "gotcha, so the project might exist?",
      deps: mockDeps as any,
    });

    expect(mockDeps.fetchSessionHistory).toHaveBeenCalledWith("sess-9");
    expect(mockDeps.parseContext).not.toHaveBeenCalled();
    const runCall = mockDeps.runAgent.mock.calls[0][0];
    expect(runCall.messages).toEqual([
      { role: "user", content: "initial ask about Bravo" },
      { role: "assistant", content: "no Bravo project visible" },
      { role: "user", content: "gotcha, so the project might exist?" },
    ]);
  });

  it("does not duplicate the new message if history already includes it", async () => {
    const mockEmitter = {
      thought: vi.fn(),
      action: vi.fn(),
      response: vi.fn(),
      error: vi.fn(),
    };
    mockDeps.emitterFactory.mockReturnValue(mockEmitter);
    mockDeps.resolveEmail.mockResolvedValue("user@test.com");
    mockDeps.fetchSessionHistory.mockResolvedValue([
      { role: "user", content: "question" },
      { role: "assistant", content: "answer" },
      { role: "user", content: "gotcha" }, // already present
    ]);
    mockDeps.runAgent.mockResolvedValue({
      textStream: (async function* () {
        yield "";
      })(),
      steps: Promise.resolve([]),
    });

    await handleSessionEvent({
      action: "prompted",
      sessionId: "sess-10",
      userId: "user-1",
      promptContext: "gotcha",
      deps: mockDeps as any,
    });

    const runCall = mockDeps.runAgent.mock.calls[0][0];
    expect(runCall.messages).toHaveLength(3);
    expect(runCall.messages[2]).toEqual({ role: "user", content: "gotcha" });
  });

  it("falls back to parseContext on prompted when fetchSessionHistory throws", async () => {
    const mockEmitter = {
      thought: vi.fn(),
      action: vi.fn(),
      response: vi.fn(),
      error: vi.fn(),
    };
    mockDeps.emitterFactory.mockReturnValue(mockEmitter);
    mockDeps.resolveEmail.mockResolvedValue("user@test.com");
    mockDeps.fetchSessionHistory.mockRejectedValue(new Error("network boom"));
    mockDeps.parseContext.mockReturnValue([
      { role: "user", content: "fallback prompt" },
    ]);
    mockDeps.runAgent.mockResolvedValue({
      textStream: (async function* () {
        yield "";
      })(),
      steps: Promise.resolve([]),
    });

    await handleSessionEvent({
      action: "prompted",
      sessionId: "sess-11",
      userId: "user-1",
      promptContext: "fallback prompt",
      deps: mockDeps as any,
    });

    expect(mockDeps.parseContext).toHaveBeenCalledWith("fallback prompt");
    expect(mockDeps.runAgent).toHaveBeenCalled();
  });

  it("auto-enables admin mode for users in role_ja_admin", async () => {
    const mockEmitter = {
      thought: vi.fn(),
      action: vi.fn(),
      response: vi.fn(),
      error: vi.fn(),
    };
    mockDeps.emitterFactory.mockReturnValue(mockEmitter);
    mockDeps.resolveEmail.mockResolvedValue("admin@test.com");
    mockDeps.userIdentityCache.get = vi.fn().mockResolvedValue({
      email: "admin@test.com",
      groups: ["role_ja_admin", "role_other"],
    });
    mockDeps.parseContext.mockReturnValue([
      { role: "user", content: "please deploy" },
    ]);
    mockDeps.runAgent.mockResolvedValue({
      textStream: (async function* () {
        yield "";
      })(),
      steps: Promise.resolve([]),
    });

    await handleSessionEvent({
      action: "created",
      sessionId: "sess-admin",
      userId: "user-1",
      promptContext: "please deploy",
      deps: mockDeps as any,
    });

    const call = mockDeps.runAgent.mock.calls[0][0];
    expect(call.adminMode).toBe(true);
    expect(call.userGroups).toEqual(["role_ja_admin", "role_other"]);
  });

  it("auto-enables admin mode for platform devops team members", async () => {
    const mockEmitter = {
      thought: vi.fn(),
      action: vi.fn(),
      response: vi.fn(),
      error: vi.fn(),
    };
    mockDeps.emitterFactory.mockReturnValue(mockEmitter);
    mockDeps.resolveEmail.mockResolvedValue("platform@test.com");
    mockDeps.userIdentityCache.get = vi.fn().mockResolvedValue({
      email: "platform@test.com",
      groups: ["role_ja_platform_devops"],
    });
    mockDeps.parseContext.mockReturnValue([
      { role: "user", content: "check deployment" },
    ]);
    mockDeps.runAgent.mockResolvedValue({
      textStream: (async function* () {
        yield "";
      })(),
      steps: Promise.resolve([]),
    });

    await handleSessionEvent({
      action: "created",
      sessionId: "sess-platform",
      userId: "user-2",
      promptContext: "check deployment",
      deps: mockDeps as any,
    });

    const call = mockDeps.runAgent.mock.calls[0][0];
    expect(call.adminMode).toBe(true);
  });

  it("does not enable admin mode for users without eligible groups", async () => {
    const mockEmitter = {
      thought: vi.fn(),
      action: vi.fn(),
      response: vi.fn(),
      error: vi.fn(),
    };
    mockDeps.emitterFactory.mockReturnValue(mockEmitter);
    mockDeps.resolveEmail.mockResolvedValue("dev@test.com");
    mockDeps.userIdentityCache.get = vi.fn().mockResolvedValue({
      email: "dev@test.com",
      groups: ["role_bravo_developer", "role_some_other"],
    });
    mockDeps.parseContext.mockReturnValue([
      { role: "user", content: "hello" },
    ]);
    mockDeps.runAgent.mockResolvedValue({
      textStream: (async function* () {
        yield "";
      })(),
      steps: Promise.resolve([]),
    });

    await handleSessionEvent({
      action: "created",
      sessionId: "sess-dev",
      userId: "user-3",
      promptContext: "hello",
      deps: mockDeps as any,
    });

    const call = mockDeps.runAgent.mock.calls[0][0];
    expect(call.adminMode).toBe(false);
    expect(call.userGroups).toEqual([
      "role_bravo_developer",
      "role_some_other",
    ]);
  });

  it("uses parseContext for created events (no history fetch)", async () => {
    const mockEmitter = {
      thought: vi.fn(),
      action: vi.fn(),
      response: vi.fn(),
      error: vi.fn(),
    };
    mockDeps.emitterFactory.mockReturnValue(mockEmitter);
    mockDeps.resolveEmail.mockResolvedValue("user@test.com");
    mockDeps.parseContext.mockReturnValue([
      { role: "user", content: "initial request" },
    ]);
    mockDeps.runAgent.mockResolvedValue({
      textStream: (async function* () {
        yield "";
      })(),
      steps: Promise.resolve([]),
    });

    await handleSessionEvent({
      action: "created",
      sessionId: "sess-12",
      userId: "user-1",
      promptContext: "initial request",
      deps: mockDeps as any,
    });

    expect(mockDeps.fetchSessionHistory).not.toHaveBeenCalled();
    expect(mockDeps.parseContext).toHaveBeenCalledWith("initial request");
  });

  it("transitions the ticket to Review when the agent called a PR-creating tool", async () => {
    const mockEmitter = {
      thought: vi.fn(),
      action: vi.fn(),
      response: vi.fn(),
      error: vi.fn(),
    };
    mockDeps.emitterFactory.mockReturnValue(mockEmitter);
    mockDeps.resolveEmail.mockResolvedValue("user@test.com");
    mockDeps.parseContext.mockReturnValue([
      { role: "user", content: "deploy echo" },
    ]);
    mockDeps.fetchIssueContext.mockResolvedValue(defaultIssueCtx);
    mockDeps.runAgent.mockResolvedValue({
      textStream: (async function* () {
        yield "PR opened";
      })(),
      steps: Promise.resolve([
        { toolCalls: [{ toolName: "list-apps" }] },
        { toolCalls: [{ toolName: "file-update" }] },
      ]),
    });

    await handleSessionEvent({
      action: "created",
      sessionId: "sess-review",
      userId: "user-1",
      promptContext: "deploy echo",
      deps: mockDeps as any,
    });

    // First transition: In Progress. Second: Review.
    expect(mockDeps.transitionIssue).toHaveBeenCalledTimes(2);
    expect(mockDeps.transitionIssue).toHaveBeenNthCalledWith(
      2,
      "issue-1",
      "state-review"
    );
  });

  it("transitions the ticket to Blocked when the run finished without a PR-creating tool", async () => {
    const mockEmitter = {
      thought: vi.fn(),
      action: vi.fn(),
      response: vi.fn(),
      error: vi.fn(),
    };
    mockDeps.emitterFactory.mockReturnValue(mockEmitter);
    mockDeps.resolveEmail.mockResolvedValue("user@test.com");
    mockDeps.parseContext.mockReturnValue([
      { role: "user", content: "make platform faster" },
    ]);
    mockDeps.fetchIssueContext.mockResolvedValue(defaultIssueCtx);
    mockDeps.runAgent.mockResolvedValue({
      textStream: (async function* () {
        yield "I need more info";
      })(),
      steps: Promise.resolve([{ text: "I need more info" }]),
    });

    await handleSessionEvent({
      action: "created",
      sessionId: "sess-blocked",
      userId: "user-1",
      promptContext: "make platform faster",
      deps: mockDeps as any,
    });

    expect(mockDeps.transitionIssue).toHaveBeenCalledTimes(2);
    expect(mockDeps.transitionIssue).toHaveBeenNthCalledWith(
      2,
      "issue-1",
      "state-blocked"
    );
  });

  it("transitions the ticket to Blocked when the agent run throws", async () => {
    const mockEmitter = {
      thought: vi.fn(),
      action: vi.fn(),
      response: vi.fn(),
      error: vi.fn(),
    };
    mockDeps.emitterFactory.mockReturnValue(mockEmitter);
    mockDeps.resolveEmail.mockResolvedValue("user@test.com");
    mockDeps.parseContext.mockReturnValue([
      { role: "user", content: "x" },
    ]);
    mockDeps.fetchIssueContext.mockResolvedValue(defaultIssueCtx);
    mockDeps.runAgent.mockRejectedValue(new Error("LLM exploded"));

    await handleSessionEvent({
      action: "created",
      sessionId: "sess-error",
      userId: "user-1",
      promptContext: "x",
      deps: mockDeps as any,
    });

    // In Progress first, then Blocked via the catch block.
    expect(mockDeps.transitionIssue).toHaveBeenCalledTimes(2);
    expect(mockDeps.transitionIssue).toHaveBeenNthCalledWith(
      2,
      "issue-1",
      "state-blocked"
    );
    expect(mockEmitter.error).toHaveBeenCalled();
  });

  it("does not transition a ticket that is already in a terminal state (Done / Canceled)", async () => {
    const mockEmitter = {
      thought: vi.fn(),
      action: vi.fn(),
      response: vi.fn(),
      error: vi.fn(),
    };
    mockDeps.emitterFactory.mockReturnValue(mockEmitter);
    mockDeps.resolveEmail.mockResolvedValue("user@test.com");
    mockDeps.parseContext.mockReturnValue([
      { role: "user", content: "anything" },
    ]);
    mockDeps.fetchIssueContext.mockResolvedValue({
      ...defaultIssueCtx,
      currentStateType: "completed",
    });
    mockDeps.runAgent.mockResolvedValue({
      textStream: (async function* () {
        yield "";
      })(),
      steps: Promise.resolve([]),
    });

    await handleSessionEvent({
      action: "created",
      sessionId: "sess-done",
      userId: "user-1",
      promptContext: "anything",
      deps: mockDeps as any,
    });

    expect(mockDeps.transitionIssue).not.toHaveBeenCalled();
  });

  it("transitions from Blocked back to In Progress on a prompted re-engagement", async () => {
    // Covers the user-answers-then-bot-resumes flow: a ticket parked in
    // Blocked has type='started' (not terminal), so a prompted webhook
    // must flip it back to In Progress before the LLM runs again.
    const mockEmitter = {
      thought: vi.fn(),
      action: vi.fn(),
      response: vi.fn(),
      error: vi.fn(),
    };
    mockDeps.emitterFactory.mockReturnValue(mockEmitter);
    mockDeps.resolveEmail.mockResolvedValue("user@test.com");
    mockDeps.fetchSessionHistory.mockResolvedValue([
      { role: "user", content: "prev" },
    ]);
    mockDeps.fetchIssueContext.mockResolvedValue({
      ...defaultIssueCtx,
      currentStateType: "started", // Blocked is also type:"started"
    });
    mockDeps.runAgent.mockResolvedValue({
      textStream: (async function* () {
        yield "follow-up";
      })(),
      steps: Promise.resolve([]),
    });

    await handleSessionEvent({
      action: "prompted",
      sessionId: "sess-reengage",
      userId: "user-1",
      promptContext: "here's the info you asked for",
      deps: mockDeps as any,
    });

    // First transition on re-engagement MUST be In Progress.
    expect(mockDeps.transitionIssue).toHaveBeenNthCalledWith(
      1,
      "issue-1",
      "state-in-progress",
      "cycle-1"
    );
  });

  it("skips transitions when fetchIssueContext returns null", async () => {
    const mockEmitter = {
      thought: vi.fn(),
      action: vi.fn(),
      response: vi.fn(),
      error: vi.fn(),
    };
    mockDeps.emitterFactory.mockReturnValue(mockEmitter);
    mockDeps.resolveEmail.mockResolvedValue("user@test.com");
    mockDeps.parseContext.mockReturnValue([
      { role: "user", content: "hi" },
    ]);
    mockDeps.fetchIssueContext.mockResolvedValue(null);
    mockDeps.runAgent.mockResolvedValue({
      textStream: (async function* () {
        yield "";
      })(),
      steps: Promise.resolve([]),
    });

    await handleSessionEvent({
      action: "created",
      sessionId: "sess-no-ctx",
      userId: "user-1",
      promptContext: "hi",
      deps: mockDeps as any,
    });

    expect(mockDeps.transitionIssue).not.toHaveBeenCalled();
  });

  it("transitions the ticket to In Progress (with active cycle) on delegation", async () => {
    const mockEmitter = {
      thought: vi.fn(),
      action: vi.fn(),
      response: vi.fn(),
      error: vi.fn(),
    };
    mockDeps.emitterFactory.mockReturnValue(mockEmitter);
    mockDeps.resolveEmail.mockResolvedValue("user@test.com");
    mockDeps.parseContext.mockReturnValue([
      { role: "user", content: "anything" },
    ]);
    mockDeps.fetchIssueContext.mockResolvedValue(defaultIssueCtx);
    mockDeps.runAgent.mockResolvedValue({
      textStream: (async function* () {
        yield "";
      })(),
      steps: Promise.resolve([]),
    });

    await handleSessionEvent({
      action: "created",
      sessionId: "sess-transition-1",
      userId: "user-1",
      promptContext: "anything",
      deps: mockDeps as any,
    });

    expect(mockDeps.transitionIssue).toHaveBeenCalledWith(
      "issue-1",
      "state-in-progress",
      "cycle-1"
    );
  });

  it("posts the honest step-limit message (never a silent '(no response generated)') when the agent runs out of steps mid tool-calls", async () => {
    const mockEmitter = {
      thought: vi.fn(),
      action: vi.fn(),
      response: vi.fn(),
      error: vi.fn(),
    };
    mockDeps.emitterFactory.mockReturnValue(mockEmitter);
    mockDeps.resolveEmail.mockResolvedValue("user@test.com");
    mockDeps.parseContext.mockReturnValue([
      { role: "user", content: "investigate the AWS prod ImagePullBackOff" },
    ]);
    mockDeps.fetchIssueContext.mockResolvedValue(defaultIssueCtx);
    mockDeps.runAgent.mockResolvedValue({
      textStream: (async function* () {})(),
      steps: Promise.resolve(
        Array.from({ length: 20 }, () => ({
          toolCalls: [{ toolName: "app-inspect" }],
          finishReason: "tool-calls",
        }))
      ),
    });

    await handleSessionEvent({
      action: "created",
      sessionId: "sess-step-limit",
      userId: "user-1",
      promptContext: "investigate the AWS prod ImagePullBackOff",
      deps: mockDeps as any,
    });

    expect(mockEmitter.response).toHaveBeenCalledTimes(1);
    const posted = mockEmitter.response.mock.calls[0][0] as string;
    expect(posted).not.toBe("(no response generated)");
    expect(posted).toContain("I hit my step limit (20 steps)");
    // No PR-creating tool ran -> still Blocked, driven by the real steps array.
    expect(mockDeps.transitionIssue).toHaveBeenNthCalledWith(
      2,
      "issue-1",
      "state-blocked"
    );
  });

  it("filters empty-content messages but still runs if any have content", async () => {
    const mockEmitter = {
      thought: vi.fn(),
      action: vi.fn(),
      response: vi.fn(),
      error: vi.fn(),
    };
    mockDeps.emitterFactory.mockReturnValue(mockEmitter);
    mockDeps.resolveEmail.mockResolvedValue("user@test.com");
    mockDeps.parseContext.mockReturnValue([
      { role: "user", content: "first" },
      { role: "assistant", content: "   " }, // whitespace-only, should be dropped
      { role: "user", content: "second" },
    ]);
    mockDeps.runAgent.mockResolvedValue({
      textStream: (async function* () {
        yield "";
      })(),
      steps: Promise.resolve([]),
    });

    await handleSessionEvent({
      action: "created",
      sessionId: "sess-3",
      userId: "user-1",
      promptContext: "anything",
      deps: mockDeps as any,
    });

    expect(mockDeps.runAgent).toHaveBeenCalledTimes(1);
    const call = mockDeps.runAgent.mock.calls[0][0];
    expect(call.messages).toHaveLength(2);
    expect(call.messages.map((m: any) => m.content)).toEqual(["first", "second"]);
  });
});
