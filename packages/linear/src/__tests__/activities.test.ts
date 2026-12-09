import { describe, it, expect, vi, beforeEach } from "vitest";
import { ActivityEmitter } from "../activities.js";

// Linear's AgentActivityCreateInput requires:
//   { agentSessionId: String!, content: JSONObject! }
// The `type` lives INSIDE content as a discriminator. The content shape
// differs per type:
//   thought/response/error/elicitation → { type, body }
//   action                              → { type: "action", action, parameter, result? }
// See https://linear.app/developers/agent-interaction#activity-content-payload

describe("ActivityEmitter", () => {
  const mockLinearClient = {
    agentActivityCreate: vi.fn().mockResolvedValue({ success: true }),
  } as any;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("emits thought activity with {type, body} content", async () => {
    const emitter = new ActivityEmitter(mockLinearClient, "session-123");
    await emitter.thought("Analyzing the request...");

    expect(mockLinearClient.agentActivityCreate).toHaveBeenCalledWith({
      agentSessionId: "session-123",
      content: { type: "thought", body: "Analyzing the request..." },
    });
  });

  it("emits action activity with {type, action, parameter, result} content", async () => {
    const emitter = new ActivityEmitter(mockLinearClient, "session-123");
    await emitter.action("list-apps", "Found 3 apps in alpha-lima");

    expect(mockLinearClient.agentActivityCreate).toHaveBeenCalledWith({
      agentSessionId: "session-123",
      content: {
        type: "action",
        action: "Called",
        parameter: "list-apps",
        result: "Found 3 apps in alpha-lima",
      },
    });
  });

  it("emits response activity with {type, body} content", async () => {
    const emitter = new ActivityEmitter(mockLinearClient, "session-123");
    await emitter.response("PR created: https://github.com/...");

    expect(mockLinearClient.agentActivityCreate).toHaveBeenCalledWith({
      agentSessionId: "session-123",
      content: {
        type: "response",
        body: "PR created: https://github.com/...",
      },
    });
  });

  it("emits error activity with {type, body} content", async () => {
    const emitter = new ActivityEmitter(mockLinearClient, "session-123");
    await emitter.error("Failed to connect to MCP server");

    expect(mockLinearClient.agentActivityCreate).toHaveBeenCalledWith({
      agentSessionId: "session-123",
      content: {
        type: "error",
        body: "Failed to connect to MCP server",
      },
    });
  });

  it("emits elicitation activity with {type, body} content", async () => {
    const emitter = new ActivityEmitter(mockLinearClient, "session-123");
    await emitter.elicitation("Which environment should I deploy to?");

    expect(mockLinearClient.agentActivityCreate).toHaveBeenCalledWith({
      agentSessionId: "session-123",
      content: {
        type: "elicitation",
        body: "Which environment should I deploy to?",
      },
    });
  });

  it("prefers rawRequest on the underlying GraphQL client when available", async () => {
    const rawRequest = vi.fn().mockResolvedValue({ success: true });
    const clientWithRaw = {
      _client: { rawRequest },
      agentActivityCreate: vi.fn(),
    } as any;
    const emitter = new ActivityEmitter(clientWithRaw, "session-123");

    await emitter.thought("Hello");

    expect(rawRequest).toHaveBeenCalledWith(
      expect.stringContaining("agentActivityCreate"),
      {
        input: {
          agentSessionId: "session-123",
          content: { type: "thought", body: "Hello" },
        },
      }
    );
    expect(clientWithRaw.agentActivityCreate).not.toHaveBeenCalled();
  });

  it("swallows errors so failed emissions don't crash the agent", async () => {
    const failingClient = {
      agentActivityCreate: vi.fn().mockRejectedValue(new Error("boom")),
    } as any;
    const emitter = new ActivityEmitter(failingClient, "session-123");
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(emitter.thought("Hi")).resolves.toBeUndefined();
    expect(errSpy).toHaveBeenCalledWith(
      expect.stringContaining("failed to emit thought activity"),
      expect.anything()
    );

    errSpy.mockRestore();
  });
});
