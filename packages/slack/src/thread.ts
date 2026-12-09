export interface AgentMessage {
  role: "user" | "assistant";
  content: string;
}

interface SlackAttachment {
  title?: string;
  text?: string;
  fallback?: string;
}

// Some apps (e.g. Grafana) post alerts with an empty top-level `text` and the
// real content inside attachments. Prefer title/text; fall back to `fallback`.
function attachmentText(attachments: SlackAttachment[] | undefined): string {
  if (!attachments) return "";
  const parts: string[] = [];
  for (const a of attachments) {
    const lines = [a.title, a.text].filter(Boolean) as string[];
    if (lines.length === 0 && a.fallback) lines.push(a.fallback);
    parts.push(...lines);
  }
  return parts.join("\n").trim();
}

/**
 * Read a Slack thread and convert it into a sequence of agent messages.
 *
 * - Messages from `ourBotUserId` (when provided) become `assistant` messages
 *   so the LLM sees its own prior responses in the thread context.
 * - Messages from other users become `user` messages prefixed with the
 *   user mention (e.g. `<@U12345>: hello`).
 * - Messages from OTHER bots/apps become `user` messages attributed by app
 *   name (e.g. `[Grafana]: ...`) — alert threads start with a bot message
 *   and that content is exactly what the user wants acted on.
 * - Messages with neither `user` nor `bot_id` (e.g. system events) are
 *   skipped.
 */
export async function readThread(
  client: any,
  channel: string,
  threadTs: string,
  ourBotUserId?: string
): Promise<AgentMessage[]> {
  const result = await client.conversations.replies({
    channel,
    ts: threadTs,
  });

  if (!result.ok || !result.messages) {
    return [];
  }

  const out: AgentMessage[] = [];
  for (const msg of result.messages as any[]) {
    const isOurBot = ourBotUserId && msg.user === ourBotUserId;
    const text =
      (msg.text || "").trim() ||
      (!isOurBot && msg.bot_id ? attachmentText(msg.attachments) : "");
    if (!text) continue;

    if (isOurBot) {
      out.push({ role: "assistant", content: text });
      continue;
    }

    if (msg.bot_id) {
      const name = msg.username || msg.bot_profile?.name || "bot";
      out.push({ role: "user", content: `[${name}]: ${text}` });
      continue;
    }

    if (!msg.user) continue;

    out.push({
      role: "user",
      content: `<@${msg.user}>: ${text}`,
    });
  }

  return out;
}
