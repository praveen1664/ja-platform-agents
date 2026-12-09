import { describe, it, expect, vi } from "vitest";
import {
  parsePromptContext,
  extractPromptContent,
  fetchSessionHistory,
} from "../context.js";

describe("parsePromptContext", () => {
  it("extracts issue title and description", () => {
    const xml = `<context>
      <issue>
        <title>Deploy lima to prod cluster</title>
        <description>We need to deploy the lima app to apps-prod-1</description>
      </issue>
    </context>`;

    const messages = parsePromptContext(xml);
    expect(messages).toHaveLength(1);
    expect(messages[0].role).toBe("user");
    expect(messages[0].content).toContain("Deploy lima to prod cluster");
    expect(messages[0].content).toContain("deploy the lima app");
  });

  it("includes comments as separate messages", () => {
    const xml = `<context>
      <issue>
        <title>Fix scaling</title>
        <description>App is slow</description>
      </issue>
      <comments>
        <comment author="advancetechie@justadvancetechnology.io">Can you check the replica count?</comment>
        <comment author="agent">Looking into it now</comment>
        <comment author="advancetechie@justadvancetechnology.io">Also check memory limits</comment>
      </comments>
    </context>`;

    const messages = parsePromptContext(xml);
    expect(messages.length).toBeGreaterThanOrEqual(2);
    const text = messages.map((m) => m.content).join("\n");
    expect(text).toContain("replica count");
    expect(text).toContain("memory limits");
  });

  it("handles plain text context gracefully", () => {
    const text = "User wants to deploy lima-app to production";
    const messages = parsePromptContext(text);
    expect(messages).toHaveLength(1);
    expect(messages[0].content).toBe(text);
  });

  // Regression test for JA-1724: Linear's actual webhook payload wraps
  // each comment in <other-thread> and adds a `created-at` attribute to the
  // <comment> tag. The previous regex `<comment\s+author="..."\s*>` did not
  // match when extra attributes were present, so comments were silently
  // dropped from the agent's context.
  it("parses Linear's actual <comment> shape with a created-at attribute", () => {
    const xml = `<issue identifier="JA-1726">
<title>DIAG #2: probe promptContext full shape</title>
<description>Diagnostic. Don't act — just observing.</description>
</issue>

<other-thread comment-id="c1"><comment author="Advancetechie" created-at="2026-04-15T14:08:56.809Z">COMMENT #1: first body</comment></other-thread>

<other-thread comment-id="c2"><comment author="Advancetechie" created-at="2026-04-15T14:08:57.729Z">COMMENT #2: second body</comment></other-thread>`;

    const messages = parsePromptContext(xml);
    expect(messages.length).toBeGreaterThanOrEqual(3);
    const all = messages.map((m) => m.content).join("\n");
    expect(all).toContain("COMMENT #1: first body");
    expect(all).toContain("COMMENT #2: second body");
  });
});

describe("extractPromptContent", () => {
  it("uses promptContext for created events", () => {
    const payload = {
      action: "created",
      promptContext: "<context><issue><title>X</title></issue></context>",
    };
    expect(extractPromptContent(payload)).toBe(
      "<context><issue><title>X</title></issue></context>"
    );
  });

  it("uses agentActivity.body for prompted events", () => {
    const payload = {
      action: "prompted",
      agentActivity: { body: "gotcha, so the project might exist?" },
    };
    expect(extractPromptContent(payload)).toBe(
      "gotcha, so the project might exist?"
    );
  });

  it("falls back to agentActivity.content.body when body isn't at the top level", () => {
    const payload = {
      action: "prompted",
      agentActivity: { content: { body: "another question" } },
    };
    expect(extractPromptContent(payload)).toBe("another question");
  });

  it("returns empty string for prompted with no body anywhere", () => {
    const payload = { action: "prompted", agentActivity: {} };
    expect(extractPromptContent(payload)).toBe("");
  });

  it("returns empty string for created with no promptContext", () => {
    const payload = { action: "created" };
    expect(extractPromptContent(payload)).toBe("");
  });

  it("does not confuse promptContext with prompted events", () => {
    // Even if promptContext is set on a prompted event, we prefer agentActivity
    // (matching Linear's documented shape).
    const payload = {
      action: "prompted",
      promptContext: "should not be used",
      agentActivity: { body: "real message" },
    };
    expect(extractPromptContent(payload)).toBe("real message");
  });
});

describe("fetchSessionHistory", () => {
  function mockClient(nodes: unknown[], issue: unknown = null) {
    const rawRequest = vi.fn().mockResolvedValue({
      data: { agentSession: { issue, activities: { nodes } } },
    });
    return { _client: { rawRequest }, __rawRequest: rawRequest };
  }

  it("maps prompt content to user messages and response content to assistant", async () => {
    const client = mockClient([
      {
        id: "1",
        createdAt: "2026-04-15T07:00:00Z",
        content: { __typename: "AgentActivityPromptContent", body: "hi" },
      },
      {
        id: "2",
        createdAt: "2026-04-15T07:01:00Z",
        content: {
          __typename: "AgentActivityResponseContent",
          body: "hello there",
        },
      },
      {
        id: "3",
        createdAt: "2026-04-15T07:02:00Z",
        content: {
          __typename: "AgentActivityPromptContent",
          body: "follow up?",
        },
      },
    ]);
    const messages = await fetchSessionHistory(client, "sess-1");
    expect(messages).toEqual([
      { role: "user", content: "hi" },
      { role: "assistant", content: "hello there" },
      { role: "user", content: "follow up?" },
    ]);
  });

  it("maps elicitation content to assistant role", async () => {
    const client = mockClient([
      {
        id: "1",
        createdAt: "2026-04-15T07:00:00Z",
        content: {
          __typename: "AgentActivityElicitationContent",
          body: "Which environment?",
        },
      },
    ]);
    const messages = await fetchSessionHistory(client, "sess-1");
    expect(messages).toEqual([
      { role: "assistant", content: "Which environment?" },
    ]);
  });

  it("skips thought/action/error content types", async () => {
    const client = mockClient([
      {
        id: "1",
        createdAt: "2026-04-15T07:00:00Z",
        content: {
          __typename: "AgentActivityPromptContent",
          body: "keep me",
        },
      },
      {
        id: "2",
        createdAt: "2026-04-15T07:00:01Z",
        content: { __typename: "AgentActivityThoughtContent" },
      },
      {
        id: "3",
        createdAt: "2026-04-15T07:00:02Z",
        content: { __typename: "AgentActivityActionContent" },
      },
      {
        id: "4",
        createdAt: "2026-04-15T07:00:03Z",
        content: { __typename: "AgentActivityErrorContent" },
      },
    ]);
    const messages = await fetchSessionHistory(client, "sess-1");
    expect(messages).toEqual([{ role: "user", content: "keep me" }]);
  });

  it("drops messages with empty/whitespace-only body", async () => {
    const client = mockClient([
      {
        id: "1",
        createdAt: "2026-04-15T07:00:00Z",
        content: { __typename: "AgentActivityPromptContent", body: "   " },
      },
      {
        id: "2",
        createdAt: "2026-04-15T07:00:01Z",
        content: { __typename: "AgentActivityPromptContent", body: "hi" },
      },
    ]);
    const messages = await fetchSessionHistory(client, "sess-1");
    expect(messages).toEqual([{ role: "user", content: "hi" }]);
  });

  it("sorts by createdAt ascending even if server returns out of order", async () => {
    const client = mockClient([
      {
        id: "b",
        createdAt: "2026-04-15T07:01:00Z",
        content: {
          __typename: "AgentActivityResponseContent",
          body: "second",
        },
      },
      {
        id: "a",
        createdAt: "2026-04-15T07:00:00Z",
        content: { __typename: "AgentActivityPromptContent", body: "first" },
      },
    ]);
    const messages = await fetchSessionHistory(client, "sess-1");
    expect(messages).toEqual([
      { role: "user", content: "first" },
      { role: "assistant", content: "second" },
    ]);
  });

  it("passes sessionId as query variable", async () => {
    const client = mockClient([]);
    await fetchSessionHistory(client, "my-session-id");
    expect(client.__rawRequest).toHaveBeenCalledWith(
      expect.stringContaining("agentSession"),
      { sessionId: "my-session-id" }
    );
  });

  it("returns empty array when session has no activities", async () => {
    const client = mockClient([]);
    const messages = await fetchSessionHistory(client, "sess-1");
    expect(messages).toEqual([]);
  });

  it("prepends issue title+description as initial user message", async () => {
    const client = mockClient(
      [
        {
          id: "1",
          createdAt: "2026-04-15T07:00:00Z",
          content: {
            __typename: "AgentActivityResponseContent",
            body: "no Bravo project visible",
          },
        },
        {
          id: "2",
          createdAt: "2026-04-15T07:01:00Z",
          content: {
            __typename: "AgentActivityPromptContent",
            body: "so does it exist?",
          },
        },
      ],
      {
        identifier: "JA-1708",
        title: "Add agent-registry to Bravo group",
        description: "Please grant access to the repo.",
      }
    );
    const messages = await fetchSessionHistory(client, "sess-1");
    expect(messages).toEqual([
      {
        role: "user",
        content:
          "Issue: Add agent-registry to Bravo group\n\nPlease grant access to the repo.",
      },
      { role: "assistant", content: "no Bravo project visible" },
      { role: "user", content: "so does it exist?" },
    ]);
  });

  it("handles issue with only a title (no description)", async () => {
    const client = mockClient([], { title: "Just a title" });
    const messages = await fetchSessionHistory(client, "sess-1");
    expect(messages).toEqual([{ role: "user", content: "Issue: Just a title" }]);
  });

  it("skips issue prepend when issue is null or has no title/description", async () => {
    const client = mockClient(
      [
        {
          id: "1",
          createdAt: "2026-04-15T07:00:00Z",
          content: { __typename: "AgentActivityPromptContent", body: "hi" },
        },
      ],
      null
    );
    const messages = await fetchSessionHistory(client, "sess-1");
    expect(messages).toEqual([{ role: "user", content: "hi" }]);

    // Empty title + description case
    const client2 = mockClient(
      [
        {
          id: "1",
          createdAt: "2026-04-15T07:00:00Z",
          content: { __typename: "AgentActivityPromptContent", body: "hi" },
        },
      ],
      { title: "   ", description: "" }
    );
    const messages2 = await fetchSessionHistory(client2, "sess-1");
    expect(messages2).toEqual([{ role: "user", content: "hi" }]);
  });
});
