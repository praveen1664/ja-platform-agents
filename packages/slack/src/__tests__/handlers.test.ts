import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  shouldHandleReaction,
  shouldHandleDM,
  toolStatusLabel,
  handleAgentRequest,
  presentRequest,
} from "../handlers.js";

describe("shouldHandleReaction", () => {
  it("returns true for matching emoji", () => {
    expect(shouldHandleReaction("robot_face", "robot_face")).toBe(true);
  });

  it("returns false for non-matching emoji", () => {
    expect(shouldHandleReaction("thumbsup", "robot_face")).toBe(false);
  });
});

describe("shouldHandleDM", () => {
  const BOT = "UBOT";

  it("returns true for a plain top-level DM from a human", () => {
    const event = { channel_type: "im", user: "U1", text: "hi", ts: "1.0" };
    expect(shouldHandleDM(event, BOT)).toBe(true);
  });

  it("returns false when the message has a subtype (edit/join/etc.)", () => {
    const event = { channel_type: "im", subtype: "message_changed", user: "U1", ts: "1.0" };
    expect(shouldHandleDM(event, BOT)).toBe(false);
  });

  it("returns false for messages from another bot/app", () => {
    const event = { channel_type: "im", bot_id: "B9", ts: "1.0" };
    expect(shouldHandleDM(event, BOT)).toBe(false);
  });

  it("returns false for the bot's own message (loop guard)", () => {
    const event = { channel_type: "im", user: BOT, ts: "1.0" };
    expect(shouldHandleDM(event, BOT)).toBe(false);
  });

  it("returns false for a threaded DM (assistant pane owns it)", () => {
    const event = { channel_type: "im", user: "U1", ts: "2.0", thread_ts: "1.0" };
    expect(shouldHandleDM(event, BOT)).toBe(false);
  });
});

describe("toolStatusLabel", () => {
  it("returns the thinking status when there are no tools", () => {
    expect(toolStatusLabel([])).toBe("is thinking...");
  });

  it("describes a single tool in friendly form", () => {
    expect(toolStatusLabel(["list-projects"])).toBe("is using list projects...");
  });

  it("notes how many more tools when several run in one step", () => {
    const label = toolStatusLabel(["app-status", "app-logs"]);
    expect(label).toContain("app status");
    expect(label).toContain("+1 more");
  });
});

describe("handleAgentRequest", () => {
  const mockDeps = {
    readThread: vi.fn(),
    resolveUser: vi.fn(),
    runAgent: vi.fn(),
    serviceApiKey: "test-key",
    apiUrl: "http://api:8080",
    agentConfig: { llm_base_url: "http://llm", llm_api_key: "k" },
    limiter: { active: 0, run: vi.fn() },
    skillsCatalog: { list: () => [] } as any,
    userIdentityCache: {
      get: vi.fn().mockResolvedValue({
        email: "user@test.com",
        groups: ["role_alpha_lima_devops"],
      }),
    } as any,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockDeps.limiter.run = vi.fn().mockImplementation((fn: any) => fn());
  });

  it("reads thread, resolves user, and runs agent", async () => {
    mockDeps.readThread.mockResolvedValue([
      { role: "user", content: "<@U1>: help me" },
    ]);
    mockDeps.resolveUser.mockResolvedValue("user@test.com");

    const mockStream = {
      textStream: (async function* () {
        yield "Intermediate narration";
      })(),
      text: Promise.resolve("Response text"),
      steps: Promise.resolve([
        { text: "Intermediate narration", finishReason: "tool-calls" },
        { text: "Response text", finishReason: "stop" },
      ]),
    };
    mockDeps.runAgent.mockResolvedValue(mockStream);

    const chunks: string[] = [];
    await handleAgentRequest({
      channel: "C123",
      threadTs: "1000.0",
      userId: "U1",
      deps: mockDeps as any,
      onChunk: (text) => chunks.push(text),
      onComplete: vi.fn(),
      onError: vi.fn(),
    });

    expect(mockDeps.readThread).toHaveBeenCalledWith("C123", "1000.0");
    expect(mockDeps.resolveUser).toHaveBeenCalledWith("U1");
    expect(mockDeps.runAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        adapter: "slack",
        userEmail: "user@test.com",
      })
    );
    expect(chunks).toContain("Response text");
  });

  it("calls onError when user resolution fails", async () => {
    mockDeps.resolveUser.mockRejectedValue(new Error("no email"));
    const onError = vi.fn();

    await handleAgentRequest({
      channel: "C123",
      threadTs: "1000.0",
      userId: "U1",
      deps: mockDeps as any,
      onChunk: vi.fn(),
      onComplete: vi.fn(),
      onError,
    });

    expect(onError).toHaveBeenCalledWith(expect.any(Error));
  });

  it("calls onError with helpful message when thread has no user messages", async () => {
    // readThread returns empty array — e.g. user reacted on bot's own message
    mockDeps.readThread.mockResolvedValue([]);
    mockDeps.resolveUser.mockResolvedValue("advancetechie@justadvancetechnology.io");

    const onError = vi.fn();

    await handleAgentRequest({
      channel: "C123",
      threadTs: "1000.0",
      userId: "U1",
      deps: mockDeps as any,
      onChunk: vi.fn(),
      onComplete: vi.fn(),
      onError,
    });

    expect(onError).toHaveBeenCalledTimes(1);
    const err = onError.mock.calls[0][0];
    expect(err.message).toContain("No user messages");
    // runAgent should NOT have been called
    expect(mockDeps.runAgent).not.toHaveBeenCalled();
  });

  it("fetches user identity and passes userGroups to runAgent", async () => {
    mockDeps.readThread.mockResolvedValue([
      { role: "user", content: "<@U1>: hello" },
    ]);
    mockDeps.resolveUser.mockResolvedValue("advancetechie@justadvancetechnology.io");
    (mockDeps.userIdentityCache.get as any).mockResolvedValue({
      email: "advancetechie@justadvancetechnology.io",
      groups: ["role_ja_admin", "role_x"],
    });
    mockDeps.runAgent.mockResolvedValue({
      textStream: (async function* () { yield "ok"; })(),
      text: Promise.resolve("ok"),
      steps: Promise.resolve([{ text: "ok", finishReason: "stop" }]),
    });

    await handleAgentRequest({
      channel: "C123",
      threadTs: "1000.0",
      userId: "U1",
      deps: mockDeps as any,
      onChunk: vi.fn(),
      onComplete: vi.fn(),
      onError: vi.fn(),
    });

    expect(mockDeps.userIdentityCache.get).toHaveBeenCalledWith(
      "advancetechie@justadvancetechnology.io"
    );
    expect(mockDeps.runAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        userGroups: ["role_ja_admin", "role_x"],
      })
    );
  });

  it("auto-enables admin mode for eligible users (role_ja_admin)", async () => {
    mockDeps.readThread.mockResolvedValue([
      { role: "user", content: "<@U1>: do X" },
    ]);
    mockDeps.resolveUser.mockResolvedValue("admin@test.com");
    (mockDeps.userIdentityCache.get as any).mockResolvedValue({
      email: "admin@test.com",
      groups: ["role_ja_admin", "role_other"],
    });
    mockDeps.runAgent.mockResolvedValue({
      textStream: (async function* () { yield ""; })(),
      text: Promise.resolve("done"),
      steps: Promise.resolve([{ text: "done", finishReason: "stop" }]),
    });

    await handleAgentRequest({
      channel: "C123",
      threadTs: "1000.0",
      userId: "U1",
      deps: mockDeps as any,
      onChunk: vi.fn(),
      onComplete: vi.fn(),
      onError: vi.fn(),
    });

    expect(mockDeps.runAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        adminMode: true, // auto-enabled
      })
    );
  });

  it("auto-enables admin mode for role_ja_platform_devops", async () => {
    mockDeps.readThread.mockResolvedValue([
      { role: "user", content: "<@U1>: do X" },
    ]);
    mockDeps.resolveUser.mockResolvedValue("platform@test.com");
    (mockDeps.userIdentityCache.get as any).mockResolvedValue({
      email: "platform@test.com",
      groups: ["role_ja_platform_devops"],
    });
    mockDeps.runAgent.mockResolvedValue({
      textStream: (async function* () { yield ""; })(),
      text: Promise.resolve("done"),
      steps: Promise.resolve([{ text: "done", finishReason: "stop" }]),
    });

    await handleAgentRequest({
      channel: "C123",
      threadTs: "1000.0",
      userId: "U1",
      deps: mockDeps as any,
      onChunk: vi.fn(),
      onComplete: vi.fn(),
      onError: vi.fn(),
    });

    expect(mockDeps.runAgent).toHaveBeenCalledWith(
      expect.objectContaining({ adminMode: true })
    );
  });

  it("does NOT auto-enable admin mode for non-eligible users", async () => {
    mockDeps.readThread.mockResolvedValue([
      { role: "user", content: "<@U1>: do X" },
    ]);
    mockDeps.resolveUser.mockResolvedValue("dev@test.com");
    (mockDeps.userIdentityCache.get as any).mockResolvedValue({
      email: "dev@test.com",
      groups: ["role_alpha_lima_devops", "role_other_devops"],
    });
    mockDeps.runAgent.mockResolvedValue({
      textStream: (async function* () { yield ""; })(),
      text: Promise.resolve("done"),
      steps: Promise.resolve([{ text: "done", finishReason: "stop" }]),
    });

    await handleAgentRequest({
      channel: "C123",
      threadTs: "1000.0",
      userId: "U1",
      deps: mockDeps as any,
      onChunk: vi.fn(),
      onComplete: vi.fn(),
      onError: vi.fn(),
    });

    expect(mockDeps.runAgent).toHaveBeenCalledWith(
      expect.objectContaining({ adminMode: false })
    );
  });

  it("appends synthetic user message when thread ends with assistant", async () => {
    // Scenario: user reacts on a bot message; thread ends with assistant.
    // Anthropic requires the conversation to end with a user message.
    mockDeps.readThread.mockResolvedValue([
      { role: "user", content: "<@U1>: original request" },
      { role: "assistant", content: "Done! PR #1" },
    ]);
    mockDeps.resolveUser.mockResolvedValue("user@test.com");
    (mockDeps.userIdentityCache.get as any).mockResolvedValue({
      email: "user@test.com",
      groups: ["role_other"],
    });
    mockDeps.runAgent.mockResolvedValue({
      textStream: (async function* () { yield ""; })(),
      text: Promise.resolve("ok"),
      steps: Promise.resolve([{ text: "ok", finishReason: "stop" }]),
    });

    await handleAgentRequest({
      channel: "C123",
      threadTs: "1000.0",
      userId: "U1",
      deps: mockDeps as any,
      onChunk: vi.fn(),
      onComplete: vi.fn(),
      onError: vi.fn(),
      triggerDescription: "reacted with :robot_face: on the message above",
    });

    const messagesPassed = (mockDeps.runAgent as any).mock.calls[0][0].messages;
    // Original 2 messages + 1 synthetic user message at the end
    expect(messagesPassed).toHaveLength(3);
    expect(messagesPassed[2].role).toBe("user");
    expect(messagesPassed[2].content).toContain("<@U1>");
    expect(messagesPassed[2].content).toContain("reacted with :robot_face:");
  });

  it("does NOT append synthetic user message when thread ends with user", async () => {
    mockDeps.readThread.mockResolvedValue([
      { role: "user", content: "<@U1>: request" },
    ]);
    mockDeps.resolveUser.mockResolvedValue("user@test.com");
    (mockDeps.userIdentityCache.get as any).mockResolvedValue({
      email: "user@test.com",
      groups: ["role_other"],
    });
    mockDeps.runAgent.mockResolvedValue({
      textStream: (async function* () { yield ""; })(),
      text: Promise.resolve("ok"),
      steps: Promise.resolve([{ text: "ok", finishReason: "stop" }]),
    });

    await handleAgentRequest({
      channel: "C123",
      threadTs: "1000.0",
      userId: "U1",
      deps: mockDeps as any,
      onChunk: vi.fn(),
      onComplete: vi.fn(),
      onError: vi.fn(),
    });

    const messagesPassed = (mockDeps.runAgent as any).mock.calls[0][0].messages;
    expect(messagesPassed).toHaveLength(1); // No synthetic message appended
  });

  it("forwards step activity to onStatus (for the assistant pane)", async () => {
    mockDeps.readThread.mockResolvedValue([
      { role: "user", content: "<@U1>: hi" },
    ]);
    mockDeps.resolveUser.mockResolvedValue("user@test.com");
    (mockDeps.userIdentityCache.get as any).mockResolvedValue({
      email: "user@test.com",
      groups: [],
    });
    // Mock runAgent so it actually invokes the onStepFinish it is handed,
    // simulating the agent calling a tool then reasoning.
    mockDeps.runAgent.mockImplementation(async (args: any) => {
      args.onStepFinish({
        toolCalls: [{ toolName: "list-projects" }],
        finishReason: "tool-calls",
      });
      args.onStepFinish({ text: "let me think", finishReason: "tool-calls" });
      return {
        textStream: (async function* () { yield ""; })(),
        text: Promise.resolve("done"),
        steps: Promise.resolve([{ text: "done", finishReason: "stop" }]),
      };
    });

    const statuses: string[] = [];
    await handleAgentRequest({
      channel: "C1",
      threadTs: "1.0",
      userId: "U1",
      deps: mockDeps as any,
      onChunk: vi.fn(),
      onComplete: vi.fn(),
      onError: vi.fn(),
      onStatus: (s) => statuses.push(s),
    });

    expect(statuses.some((s) => s.includes("list projects"))).toBe(true);
    expect(statuses).toContain("is thinking...");
  });
});

describe("presentRequest", () => {
  const mockDeps = {
    readThread: vi.fn(),
    resolveUser: vi.fn(),
    runAgent: vi.fn(),
    serviceApiKey: "test-key",
    apiUrl: "http://api:8080",
    agentConfig: { llm_base_url: "http://llm", llm_api_key: "k" },
    limiter: { active: 0, run: vi.fn() },
    skillsCatalog: { list: () => [] } as any,
    userIdentityCache: {
      get: vi.fn().mockResolvedValue({ email: "user@test.com", groups: [] }),
    } as any,
  };

  const makeSurface = () => ({
    start: vi.fn().mockResolvedValue(undefined),
    succeed: vi.fn().mockResolvedValue(undefined),
    fail: vi.fn().mockResolvedValue(undefined),
    setStatus: vi.fn().mockResolvedValue(undefined),
    post: vi.fn().mockResolvedValue(undefined),
  });

  const request = {
    channel: "C1",
    threadTs: "1.0",
    userId: "U1",
    deps: mockDeps as any,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockDeps.limiter.run = vi.fn().mockImplementation((fn: any) => fn());
    (mockDeps.userIdentityCache.get as any).mockResolvedValue({
      email: "user@test.com",
      groups: [],
    });
  });

  it("shows the native thinking status (never a placeholder) then posts the answer", async () => {
    mockDeps.readThread.mockResolvedValue([
      { role: "user", content: "<@U1>: hi" },
    ]);
    mockDeps.resolveUser.mockResolvedValue("user@test.com");
    // Drive a tool step so the per-tool status path is exercised too.
    mockDeps.runAgent.mockImplementation(async (args: any) => {
      args.onStepFinish({
        toolCalls: [{ toolName: "list-projects" }],
        finishReason: "tool-calls",
      });
      return {
        textStream: (async function* () { yield ""; })(),
        text: Promise.resolve("All good."),
        steps: Promise.resolve([{ text: "All good.", finishReason: "stop" }]),
      };
    });

    const surface = makeSurface();
    await presentRequest({ surface, request });

    expect(surface.start).toHaveBeenCalledTimes(1);
    // Initial "is thinking..." plus the per-tool refresh — and crucially, no
    // placeholder message: post is called exactly once, with the answer.
    expect(surface.setStatus).toHaveBeenCalledWith("is thinking...");
    expect(
      surface.setStatus.mock.calls.some((c: any[]) =>
        String(c[0]).includes("list projects")
      )
    ).toBe(true);
    expect(surface.post).toHaveBeenCalledTimes(1);
    expect(surface.post).toHaveBeenCalledWith("All good.");
    expect(surface.succeed).toHaveBeenCalledTimes(1);
    expect(surface.fail).not.toHaveBeenCalled();
  });

  it("never posts a placeholder before the agent runs", async () => {
    mockDeps.readThread.mockResolvedValue([
      { role: "user", content: "<@U1>: hi" },
    ]);
    mockDeps.resolveUser.mockResolvedValue("user@test.com");

    const surface = makeSurface();
    // At the moment the agent starts, the reaction + thinking status must be in
    // place but nothing posted yet (the old code posted "Looking into it..."
    // up front — this guards against regressing to that).
    mockDeps.runAgent.mockImplementation(async () => {
      expect(surface.start).toHaveBeenCalledTimes(1);
      expect(surface.setStatus).toHaveBeenCalledWith("is thinking...");
      expect(surface.post).not.toHaveBeenCalled();
      return {
        textStream: (async function* () { yield ""; })(),
        text: Promise.resolve("done"),
        steps: Promise.resolve([{ text: "done", finishReason: "stop" }]),
      };
    });

    await presentRequest({ surface, request });

    // Exactly one post, and it's the answer — never a placeholder.
    expect(surface.post).toHaveBeenCalledTimes(1);
    expect(surface.post).toHaveBeenCalledWith("done");
  });

  it("posts an honest fallback (never 'Done.') when the agent stops naturally with no text", async () => {
    mockDeps.readThread.mockResolvedValue([
      { role: "user", content: "<@U1>: hi" },
    ]);
    mockDeps.resolveUser.mockResolvedValue("user@test.com");
    mockDeps.runAgent.mockResolvedValue({
      textStream: (async function* () {})(),
      text: Promise.resolve(""),
      steps: Promise.resolve([{ text: "", finishReason: "stop" }]),
    });

    const surface = makeSurface();
    await presentRequest({ surface, request });

    expect(surface.post).toHaveBeenCalledWith("(agent finished with no reply)");
    expect(surface.post).not.toHaveBeenCalledWith("Done.");
    expect(surface.succeed).toHaveBeenCalledTimes(1);
  });

  it("posts the honest step-limit message (never 'Done.') when the agent runs out of steps mid tool-calls", async () => {
    mockDeps.readThread.mockResolvedValue([
      { role: "user", content: "<@U1>: investigate the AWS prod ImagePullBackOff" },
    ]);
    mockDeps.resolveUser.mockResolvedValue("user@test.com");
    mockDeps.runAgent.mockResolvedValue({
      textStream: (async function* () {})(),
      text: Promise.resolve(""),
      steps: Promise.resolve(
        Array.from({ length: 10 }, () => ({
          toolCalls: [{ toolName: "app-inspect" }],
          finishReason: "tool-calls",
        }))
      ),
    });

    const surface = makeSurface();
    await presentRequest({ surface, request });

    expect(surface.post).toHaveBeenCalledTimes(1);
    const posted = surface.post.mock.calls[0][0] as string;
    expect(posted).not.toBe("Done.");
    expect(posted).toContain("I hit my step limit (10 steps)");
    expect(posted).toContain("Tools tried: app-inspect");
    expect(surface.succeed).toHaveBeenCalledTimes(1);
  });

  it("still delivers the answer when status updates fail", async () => {
    mockDeps.readThread.mockResolvedValue([
      { role: "user", content: "<@U1>: hi" },
    ]);
    mockDeps.resolveUser.mockResolvedValue("user@test.com");
    mockDeps.runAgent.mockResolvedValue({
      textStream: (async function* () { yield ""; })(),
      text: Promise.resolve("answer"),
      steps: Promise.resolve([{ text: "answer", finishReason: "stop" }]),
    });

    const surface = makeSurface();
    // setStatus is best-effort: a rejection must not abort the run or flip it
    // to the failure path.
    surface.setStatus.mockRejectedValue(new Error("setStatus boom"));

    await expect(presentRequest({ surface, request })).resolves.toBeUndefined();
    expect(surface.post).toHaveBeenCalledWith("answer");
    expect(surface.succeed).toHaveBeenCalledTimes(1);
    expect(surface.fail).not.toHaveBeenCalled();
  });

  it("posts an error and marks failure when the run throws", async () => {
    mockDeps.readThread.mockResolvedValue([
      { role: "user", content: "<@U1>: hi" },
    ]);
    mockDeps.resolveUser.mockRejectedValue(new Error("no email"));

    const surface = makeSurface();
    await presentRequest({ surface, request });

    expect(surface.fail).toHaveBeenCalledTimes(1);
    expect(surface.succeed).not.toHaveBeenCalled();
    expect(surface.post).toHaveBeenCalledWith(
      expect.stringContaining("no email")
    );
  });
});
