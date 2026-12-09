import { describe, it, expect, vi, beforeEach } from "vitest";
import { readThread } from "../thread.js";

describe("readThread", () => {
  const mockClient = {
    conversations: {
      replies: vi.fn(),
    },
  } as any;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("converts thread messages to agent messages", async () => {
    mockClient.conversations.replies.mockResolvedValueOnce({
      ok: true,
      messages: [
        { user: "U111", text: "Deploy lima to prod", ts: "1000.0" },
        { user: "U222", text: "What cluster?", ts: "1001.0" },
        { user: "U111", text: "apps-prod-1", ts: "1002.0" },
      ],
    });

    const messages = await readThread(mockClient, "C123", "1000.0");
    expect(messages).toEqual([
      { role: "user", content: "<@U111>: Deploy lima to prod" },
      { role: "user", content: "<@U222>: What cluster?" },
      { role: "user", content: "<@U111>: apps-prod-1" },
    ]);
  });

  it("uses thread_ts for root message without a thread", async () => {
    mockClient.conversations.replies.mockResolvedValueOnce({
      ok: true,
      messages: [
        { user: "U111", text: "Help me", ts: "5000.0" },
      ],
    });

    const messages = await readThread(mockClient, "C123", "5000.0");
    expect(messages).toHaveLength(1);

    expect(mockClient.conversations.replies).toHaveBeenCalledWith({
      channel: "C123",
      ts: "5000.0",
    });
  });

  it("includes messages from other bots as attributed user messages", async () => {
    mockClient.conversations.replies.mockResolvedValueOnce({
      ok: true,
      messages: [
        { user: "U111", text: "Help", ts: "1000.0" },
        {
          bot_id: "B999",
          user: "UBOT_OTHER",
          username: "Grafana",
          text: "[WARNING] EthBalance alert firing",
          ts: "1001.0",
        },
        { user: "U111", text: "More help", ts: "1002.0" },
      ],
    });

    const messages = await readThread(mockClient, "C123", "1000.0", "UBOT_OURS");
    expect(messages).toEqual([
      { role: "user", content: "<@U111>: Help" },
      { role: "user", content: "[Grafana]: [WARNING] EthBalance alert firing" },
      { role: "user", content: "<@U111>: More help" },
    ]);
  });

  it("uses bot_profile name, then 'bot' as fallback attribution", async () => {
    mockClient.conversations.replies.mockResolvedValueOnce({
      ok: true,
      messages: [
        {
          bot_id: "B999",
          bot_profile: { name: "Grafana Cloud" },
          text: "alert one",
          ts: "1000.0",
        },
        { bot_id: "B998", text: "alert two", ts: "1001.0" },
      ],
    });

    const messages = await readThread(mockClient, "C123", "1000.0", "UBOT_OURS");
    expect(messages).toEqual([
      { role: "user", content: "[Grafana Cloud]: alert one" },
      { role: "user", content: "[bot]: alert two" },
    ]);
  });

  it("falls back to attachment text for bot messages with empty text", async () => {
    mockClient.conversations.replies.mockResolvedValueOnce({
      ok: true,
      messages: [
        {
          bot_id: "B999",
          username: "Grafana",
          text: "",
          ts: "1000.0",
          attachments: [
            { title: "IndiaPublisherEthBalanceMainnet", text: "Status: firing" },
            { fallback: "Severity: warning" },
          ],
        },
      ],
    });

    const messages = await readThread(mockClient, "C123", "1000.0", "UBOT_OURS");
    expect(messages).toEqual([
      {
        role: "user",
        content:
          "[Grafana]: IndiaPublisherEthBalanceMainnet\nStatus: firing\nSeverity: warning",
      },
    ]);
  });

  it("includes our bot's own messages as 'assistant'", async () => {
    mockClient.conversations.replies.mockResolvedValueOnce({
      ok: true,
      messages: [
        { user: "U111", text: "Deploy lima", ts: "1000.0" },
        { user: "UBOT_OURS", bot_id: "B1", text: "Done! PR #123", ts: "1001.0" },
        { user: "U111", text: "Also bump memory", ts: "1002.0" },
      ],
    });

    const messages = await readThread(mockClient, "C123", "1000.0", "UBOT_OURS");
    expect(messages).toEqual([
      { role: "user", content: "<@U111>: Deploy lima" },
      { role: "assistant", content: "Done! PR #123" },
      { role: "user", content: "<@U111>: Also bump memory" },
    ]);
  });

  it("skips messages with no text", async () => {
    mockClient.conversations.replies.mockResolvedValueOnce({
      ok: true,
      messages: [
        { user: "U111", text: "hi", ts: "1000.0" },
        { user: "U111", text: "", ts: "1001.0" },
        { user: "U111", text: "there", ts: "1002.0" },
      ],
    });

    const messages = await readThread(mockClient, "C123", "1000.0");
    expect(messages).toHaveLength(2);
  });
});
