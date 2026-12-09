import { describe, it, expect, vi } from "vitest";

const { mockCollectAgentSteps, mockFinalizeAgentText } = vi.hoisted(() => ({
  mockCollectAgentSteps: vi.fn(),
  mockFinalizeAgentText: vi.fn(),
}));

vi.mock("@jas/core", () => ({
  SecretStore: vi.fn(),
  SkillsCatalog: vi.fn(),
  withLogContext: (_tag: string, fn: () => unknown) => fn(),
  runAgent: vi.fn(),
  collectAgentSteps: mockCollectAgentSteps,
  finalizeAgentText: mockFinalizeAgentText,
}));

import { createServer } from "../server.js";
import { runAgent } from "@jas/core";

function mockSecretStore(key: string) {
  return { get: () => key } as any;
}

function textDeltaStream(text: string) {
  return new ReadableStream({
    start(controller) {
      controller.enqueue({ type: "text-start", id: "1" });
      controller.enqueue({ type: "text-delta", id: "1", delta: text });
      controller.enqueue({ type: "text-end", id: "1" });
      controller.close();
    },
  });
}

async function postChat() {
  const app = await createServer({
    secretStore: mockSecretStore("test-key"),
    apiUrl: "http://api:8080",
    agentConfig: { llm_base_url: "http://llm", llm_api_key: "k" },
    skillsCatalog: { list: () => [] } as any,
  });

  return app.request("/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer test-key",
      "X-On-Behalf-Of": "user@test.com",
    },
    body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
  });
}

describe("POST /chat — step-limit handling", () => {
  it("streams the normal answer through untouched when the run finishes naturally", async () => {
    vi.mocked(runAgent).mockResolvedValue({
      toUIMessageStream: () => textDeltaStream("hello there"),
    } as any);
    mockCollectAgentSteps.mockResolvedValue({
      steps: [{ text: "hello there", finishReason: "stop" }],
      finalStep: { text: "hello there", finishReason: "stop" },
    });
    mockFinalizeAgentText.mockReturnValue({ text: "hello there", truncated: false });

    const res = await postChat();

    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("hello there");
    expect(body).not.toContain("step limit");
  });

  it("appends the honest step-limit notice when the agent exhausts its step budget", async () => {
    const stepLimitMessage =
      "I hit my step limit (20 steps) before finishing this investigation, so I don't have a real answer yet. Tools tried: app-inspect. Try again or ask a narrower question.";

    vi.mocked(runAgent).mockResolvedValue({
      // No final text -- the underlying stream only carries tool-call activity.
      toUIMessageStream: () =>
        new ReadableStream({
          start(controller) {
            controller.close();
          },
        }),
    } as any);
    mockCollectAgentSteps.mockResolvedValue({
      steps: Array.from({ length: 20 }, () => ({
        toolCalls: [{ toolName: "app-inspect" }],
        finishReason: "tool-calls",
      })),
      finalStep: { toolCalls: [{ toolName: "app-inspect" }], finishReason: "tool-calls" },
    });
    mockFinalizeAgentText.mockReturnValue({ text: stepLimitMessage, truncated: true });

    const res = await postChat();

    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("I hit my step limit (20 steps)");
    expect(body).toContain("app-inspect");
  });
});
