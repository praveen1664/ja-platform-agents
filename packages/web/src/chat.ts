import type { Context } from "hono";
import { createUIMessageStream, createUIMessageStreamResponse } from "ai";
import {
  runAgent,
  collectAgentSteps,
  finalizeAgentText,
  withLogContext,
  type AgentConfig,
  type SkillsCatalog,
} from "@jas/core";
import { extractOnBehalfOf } from "./auth.js";

export async function handleChat(
  c: Context,
  params: {
    serviceApiKey: string;
    apiUrl: string;
    agentConfig: AgentConfig;
    skillsCatalog: SkillsCatalog;
  }
) {
  const userEmail = extractOnBehalfOf(c.req.header("X-On-Behalf-Of"));
  if (!userEmail) {
    return c.json({ error: "Missing X-On-Behalf-Of header" }, 400);
  }

  // Tag every log line produced while handling this request with the
  // requester's email, so concurrent chats don't interleave anonymously.
  return await withLogContext(userEmail, async () => {
    const body = await c.req.json<{
      messages: Array<{ role: string; content: string }>;
    }>();
    if (!body.messages || !Array.isArray(body.messages)) {
      return c.json({ error: "Missing messages array" }, 400);
    }

    const result = await runAgent({
      adapter: "web",
      userEmail,
      messages: body.messages,
      serviceApiKey: params.serviceApiKey,
      apiUrl: params.apiUrl,
      agentConfig: params.agentConfig,
      skills: params.skillsCatalog.list(),
    });

    const stream = createUIMessageStream({
      execute: async ({ writer }) => {
        // The inner stream's own "finish" chunk marks the message complete for
        // chat clients (e.g. useChat) -- if we let it through as-is, any
        // step-limit notice appended below would arrive after the client
        // already considers the turn done. Suppress it and emit our own once
        // everything (including the notice) has been written.
        const withoutFinish = result.toUIMessageStream().pipeThrough(
          new TransformStream({
            transform(chunk, controller) {
              if (chunk.type !== "finish") controller.enqueue(chunk);
            },
          })
        );
        writer.merge(withoutFinish);

        const { steps, finalStep } = await collectAgentSteps(result);
        const { text, truncated } = finalizeAgentText(steps, finalStep);
        if (truncated) {
          const id = "step-limit-notice";
          writer.write({ type: "text-start", id });
          writer.write({ type: "text-delta", id, delta: text });
          writer.write({ type: "text-end", id });
        }
        writer.write({ type: "finish" });
      },
    });

    return createUIMessageStreamResponse({ stream });
  });
}
