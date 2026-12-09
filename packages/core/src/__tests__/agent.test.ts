import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@ai-sdk/mcp", () => ({
  createMCPClient: vi.fn().mockResolvedValue({
    tools: vi.fn().mockResolvedValue({ tool1: {} }),
    close: vi.fn(),
  }),
}));

vi.mock("ai", () => ({
  streamText: vi.fn().mockReturnValue({
    textStream: (async function* () {
      yield "Hello ";
      yield "world";
    })(),
    fullStream: (async function* () {
      yield { type: "text-delta", textDelta: "Hello " };
      yield { type: "text-delta", textDelta: "world" };
    })(),
    text: Promise.resolve("Hello world"),
    steps: Promise.resolve([]),
  }),
  stepCountIs: vi.fn().mockReturnValue(() => false),
}));

import { runAgent, logAgentStep, collectAgentSteps, finalizeAgentText } from "../agent.js";
import { streamText, stepCountIs } from "ai";

describe("runAgent", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("calls streamText with correct system prompt for adapter", async () => {
    const result = await runAgent({
      adapter: "slack",
      userEmail: "user@test.com",
      messages: [{ role: "user", content: "list my apps" }],
      serviceApiKey: "test-key",
      apiUrl: "http://api:8080",
      agentConfig: {
        llm_base_url: "https://llm.example.com/v1",
        llm_api_key: "llm-key",
      },
    });

    expect(streamText).toHaveBeenCalledTimes(1);
    const callArgs = vi.mocked(streamText).mock.calls[0][0];
    expect(callArgs.system).toContain("Slack mrkdwn");
    expect(result).toBeDefined();
  });

  it("gives the model a 20-step budget before stopWhen cuts it off", async () => {
    await runAgent({
      adapter: "slack",
      userEmail: "user@test.com",
      messages: [{ role: "user", content: "list my apps" }],
      serviceApiKey: "test-key",
      apiUrl: "http://api:8080",
      agentConfig: {
        llm_base_url: "https://llm.example.com/v1",
        llm_api_key: "llm-key",
      },
    });

    expect(stepCountIs).toHaveBeenCalledWith(20);
  });

  it("calls streamText with correct system prompt for web adapter", async () => {
    await runAgent({
      adapter: "web",
      userEmail: "user@test.com",
      messages: [{ role: "user", content: "hello" }],
      serviceApiKey: "test-key",
      apiUrl: "http://api:8080",
      agentConfig: {
        llm_base_url: "https://llm.example.com/v1",
        llm_api_key: "llm-key",
      },
    });

    const callArgs = vi.mocked(streamText).mock.calls[0][0];
    expect(callArgs.system).toContain("markdown formatting");
  });

  it("calls streamText with correct system prompt for linear adapter", async () => {
    await runAgent({
      adapter: "linear",
      userEmail: "user@test.com",
      messages: [{ role: "user", content: "hello" }],
      serviceApiKey: "test-key",
      apiUrl: "http://api:8080",
      agentConfig: {
        llm_base_url: "https://llm.example.com/v1",
        llm_api_key: "llm-key",
      },
    });

    const callArgs = vi.mocked(streamText).mock.calls[0][0];
    expect(callArgs.system).toContain("Linear agent activities");
  });
});

describe("runAgent — admin mode", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("passes adminMode flag to createJASMCPClient", async () => {
    const { createMCPClient } = await import("@ai-sdk/mcp");

    await runAgent({
      adapter: "slack",
      userEmail: "u@t.com",
      messages: [{ role: "user", content: "hi" }],
      serviceApiKey: "k",
      apiUrl: "http://api:8080",
      agentConfig: { llm_base_url: "http://llm", llm_api_key: "kk" },
      adminMode: true,
    });

    // Check that the MCP transport was configured with X-Admin-Mode header
    expect(createMCPClient).toHaveBeenCalledWith(
      expect.objectContaining({
        transport: expect.objectContaining({
          headers: expect.objectContaining({
            "X-Admin-Mode": "true",
          }),
        }),
      })
    );
  });

  it("does not set X-Admin-Mode by default", async () => {
    const { createMCPClient } = await import("@ai-sdk/mcp");

    vi.mocked(createMCPClient).mockClear();

    await runAgent({
      adapter: "slack",
      userEmail: "u@t.com",
      messages: [{ role: "user", content: "hi" }],
      serviceApiKey: "k",
      apiUrl: "http://api:8080",
      agentConfig: { llm_base_url: "http://llm", llm_api_key: "kk" },
    });

    const lastCall = vi.mocked(createMCPClient).mock.calls.at(-1);
    const headers = (lastCall?.[0]?.transport as any)?.headers ?? {};
    expect(headers["X-Admin-Mode"]).toBeUndefined();
  });
});

describe("runAgent — MCP client lifecycle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const baseParams = {
    adapter: "slack" as const,
    userEmail: "u@t.com",
    messages: [{ role: "user", content: "hi" }],
    serviceApiKey: "k",
    apiUrl: "http://api:8080",
    agentConfig: { llm_base_url: "http://llm", llm_api_key: "kk" },
  };

  it("keeps the MCP client open until a terminal callback fires, then closes it once", async () => {
    const { createMCPClient } = await import("@ai-sdk/mcp");

    await runAgent(baseParams);

    const callArgs = vi.mocked(streamText).mock.calls[0][0];
    expect(callArgs.onFinish).toBeTypeOf("function");
    expect(callArgs.onError).toBeTypeOf("function");
    expect(callArgs.onAbort).toBeTypeOf("function");

    // The client must stay open right after runAgent returns — the stream
    // (and its tool calls) hasn't been consumed yet.
    const mcpClient: any = await vi.mocked(createMCPClient).mock.results[0]
      .value;
    expect(mcpClient.close).not.toHaveBeenCalled();

    // The SDK signals completion -> the client is closed.
    await (callArgs.onFinish as any)({});
    expect(mcpClient.close).toHaveBeenCalledTimes(1);

    // Terminal callbacks are idempotent — a later error/abort never double-closes.
    await (callArgs.onError as any)({ error: new Error("x") });
    await (callArgs.onAbort as any)({});
    expect(mcpClient.close).toHaveBeenCalledTimes(1);
  });

  it("closes the MCP client when the run errors before finishing", async () => {
    const { createMCPClient } = await import("@ai-sdk/mcp");

    await runAgent(baseParams);

    const callArgs = vi.mocked(streamText).mock.calls[0][0];
    const mcpClient: any = await vi.mocked(createMCPClient).mock.results[0]
      .value;

    await (callArgs.onError as any)({ error: new Error("boom") });
    expect(mcpClient.close).toHaveBeenCalledTimes(1);
  });
});

describe("logAgentStep", () => {
  let logSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    logSpy.mockRestore();
  });

  it("parses tools/text/reason, filters falsy tool names, labels a non-final step", () => {
    const parsed = logAgentStep(
      {
        toolCalls: [
          { toolName: "list-apps" },
          { toolName: undefined },
          { toolName: "get-app" },
        ],
        text: "  hello  ",
        finishReason: "tool-calls",
      },
      1
    );

    expect(parsed).toEqual({
      toolNames: ["list-apps", "get-app"],
      text: "hello",
      finishReason: "tool-calls",
      isFinal: false,
      label: "step-1",
    });
    expect(logSpy).toHaveBeenCalledWith(
      "[agent] step-1 tool-calls: list-apps, get-app"
    );
    expect(logSpy).toHaveBeenCalledWith("[agent] step-1 text: hello");
    expect(logSpy).toHaveBeenCalledWith(
      "[agent] step-1 finish_reason: tool-calls"
    );
  });

  it("marks the stop step FINAL and truncates long text to a 500-char preview", () => {
    const long = "x".repeat(600);

    const parsed = logAgentStep({ text: long, finishReason: "stop" }, 3);

    expect(parsed.isFinal).toBe(true);
    expect(parsed.label).toBe("FINAL");
    expect(parsed.toolNames).toEqual([]);
    expect(logSpy).toHaveBeenCalledWith(
      `[agent] FINAL text: ${"x".repeat(500)}...`
    );
    // No tool-calls line when there are no tools.
    expect(logSpy).not.toHaveBeenCalledWith(
      expect.stringContaining("tool-calls")
    );
  });

  it("omits the text and finish_reason lines when those fields are absent", () => {
    const parsed = logAgentStep({ toolCalls: [{ toolName: "x" }] }, 2);

    expect(parsed.text).toBe("");
    expect(parsed.finishReason).toBe("");
    expect(parsed.isFinal).toBe(false);
    expect(parsed.label).toBe("step-2");
    expect(logSpy).toHaveBeenCalledWith("[agent] step-2 tool-calls: x");
    expect(logSpy).not.toHaveBeenCalledWith(expect.stringContaining("text:"));
    expect(logSpy).not.toHaveBeenCalledWith(
      expect.stringContaining("finish_reason:")
    );
  });
});

describe("collectAgentSteps", () => {
  it("drains the textStream before resolving, then returns steps + last step", async () => {
    const drained: string[] = [];
    const steps = [
      { text: "thinking", finishReason: "tool-calls" },
      { text: "final answer", finishReason: "stop" },
    ];

    const result = {
      textStream: (async function* () {
        yield "thinking";
        drained.push("a");
        yield "final answer";
        drained.push("b");
      })(),
      steps: Promise.resolve(steps),
    };

    const out = await collectAgentSteps(result);

    // Stream fully consumed (both yields produced their side effects).
    expect(drained).toEqual(["a", "b"]);
    expect(out.steps).toBe(steps);
    expect(out.finalStep).toEqual({ text: "final answer", finishReason: "stop" });
  });

  it("returns finalStep undefined when there are no steps", async () => {
    const result = {
      textStream: (async function* () {})(),
      steps: Promise.resolve([]),
    };

    const out = await collectAgentSteps(result);

    expect(out.steps).toEqual([]);
    expect(out.finalStep).toBeUndefined();
  });
});

describe("finalizeAgentText", () => {
  it("passes through a normal final answer untouched", () => {
    const steps = [
      { text: "thinking", finishReason: "tool-calls" },
      { text: "final answer", finishReason: "stop" },
    ];

    const out = finalizeAgentText(steps, steps[1]);

    expect(out).toEqual({ text: "final answer", truncated: false });
  });

  it("flags non-empty text on a non-stop step as truncated but still uses it", () => {
    const steps = [{ text: "partial thought", finishReason: "tool-calls" }];

    const out = finalizeAgentText(steps, steps[0]);

    expect(out).toEqual({ text: "partial thought", truncated: true });
  });

  it("reports the step limit honestly, with deduped tool names, when the final step has no text", () => {
    const steps = [
      { toolCalls: [{ toolName: "app-find" }], finishReason: "tool-calls" },
      { toolCalls: [{ toolName: "app-inspect" }, { toolName: "app-find" }], finishReason: "tool-calls" },
    ];

    const out = finalizeAgentText(steps, steps[steps.length - 1]);

    expect(out.truncated).toBe(true);
    expect(out.text).toBe(
      "I hit my step limit (2 steps) before finishing this investigation, so I don't have a real answer yet. Tools tried: app-find, app-inspect. Try again or ask a narrower question."
    );
  });

  it("does not mislabel a non-tool-calls stop reason as a step-limit issue", () => {
    const steps = [{ text: "", finishReason: "length" }];

    const out = finalizeAgentText(steps, steps[0]);

    expect(out.truncated).toBe(true);
    expect(out.text).toBe(
      "I wasn't able to finish this request (reason: length). Try again or ask a narrower question."
    );
    expect(out.text).not.toContain("step limit");
  });

  it("is not a step-limit case when there are no steps at all", () => {
    const out = finalizeAgentText([], undefined);

    expect(out).toEqual({ text: "", truncated: false });
  });

  it("is not a step-limit case when the final step stopped naturally with no text", () => {
    const steps = [{ text: "", finishReason: "stop" }];

    const out = finalizeAgentText(steps, steps[0]);

    expect(out).toEqual({ text: "", truncated: false });
  });
});
