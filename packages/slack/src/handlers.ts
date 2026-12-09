import type {
  ConcurrencyLimiter,
  AgentConfig,
  SkillsCatalog,
  UserIdentityCache,
  StepLike,
} from "@jas/core";
import {
  runAgent,
  resolveAgentIdentity,
  log,
  logAgentStep,
  collectAgentSteps,
  finalizeAgentText,
} from "@jas/core";

export function shouldHandleReaction(
  emoji: string,
  triggerEmoji: string
): boolean {
  return emoji === triggerEmoji;
}

/**
 * Turns the tools an agent step invoked into a human-readable status line for
 * Slack's assistant pane (e.g. `list-projects` -> "is using list projects...").
 * No tools means the model is reasoning, so we fall back to "is thinking...".
 */
export function toolStatusLabel(toolNames: string[]): string {
  if (toolNames.length === 0) return "is thinking...";
  const friendly = toolNames[0].replace(/[-_]/g, " ").trim();
  const extra = toolNames.length > 1 ? ` (+${toolNames.length - 1} more)` : "";
  return `is using ${friendly}${extra}...`;
}

/**
 * Decides whether a `message.im` event is a plain DM the bot should answer.
 *
 * Mirrors Bolt's own `isAssistantMessage` ownership rule: a DM that carries a
 * `thread_ts` belongs to the assistant pane (handled by `app.assistant`), so we
 * skip it here to avoid double-handling. A top-level DM (no `thread_ts`) is ours.
 */
export function shouldHandleDM(
  event: any,
  botUserId: string | undefined
): boolean {
  if (event.subtype) return false; // edits, joins, bot_message, etc.
  if (event.bot_id) return false; // another app
  if (botUserId && event.user === botUserId) return false; // our own message
  if (event.thread_ts) return false; // assistant pane owns threaded IM messages
  return true;
}

export interface HandlerDeps {
  readThread: (
    channel: string,
    threadTs: string
  ) => Promise<Array<{ role: string; content: string }>>;
  resolveUser: (userId: string) => Promise<string>;
  runAgent: typeof runAgent;
  serviceApiKey: string;
  apiUrl: string;
  agentConfig: AgentConfig;
  limiter: ConcurrencyLimiter;
  skillsCatalog: SkillsCatalog;
  userIdentityCache: UserIdentityCache;
}

export async function handleAgentRequest(params: {
  channel: string;
  threadTs: string;
  userId: string;
  deps: HandlerDeps;
  onChunk: (text: string) => void;
  // Awaited by handleAgentRequest so the presenter's final post/reaction work
  // completes before the run is considered done (and is observable in tests).
  onComplete: () => void | Promise<void>;
  onError: (error: Error) => void | Promise<void>;
  // Optional live-progress hook. Driven per agent step — used by the assistant
  // pane to update its native status line ("is using ...", "is thinking...").
  // Surfaces without a status affordance (emoji/placeholder) simply omit it.
  onStatus?: (status: string) => void;
  // Human-readable description of what triggered this run (e.g. "reacted :robot_face:").
  // Used when the thread ends with an assistant message, to ensure Anthropic
  // requirement that conversation ends with a user message.
  triggerDescription?: string;
}): Promise<void> {
  const {
    channel,
    threadTs,
    userId,
    deps,
    onChunk,
    onComplete,
    onError,
    onStatus,
    triggerDescription,
  } = params;

  try {
    await deps.limiter.run(async () => {
      // Step logging via onStepFinish (live). The shared logAgentStep emits the
      // canonical `[agent]` lines and hands back the parsed fields we use to
      // drive Slack's native status line.
      let stepNum = 0;
      const onStepFinish = (step: StepLike) => {
        const { toolNames, text, isFinal } = logAgentStep(step, ++stepNum);

        // Drive the live status line. Skip the final step — the presenter
        // clears the status when it posts the answer.
        if (onStatus && !isFinal) {
          if (toolNames.length > 0) onStatus(toolStatusLabel(toolNames));
          else if (text) onStatus("is thinking...");
        }
      };

      // Resolve user email + thread context
      const [m, e] = await Promise.all([
        deps.readThread(channel, threadTs),
        deps.resolveUser(userId),
      ]);
      let messages = m;
      const userEmail = e;

      if (messages.length === 0) {
        await onError(
          new Error(
            "No user messages in this thread to act on. Did you react on the bot's own message by mistake? Try reacting on the user's message at the top of the thread instead."
          )
        );
        return;
      }

      // Anthropic requires the conversation to end with a user message.
      // If the thread ends with the bot's prior response (common when the
      // user reacts after the bot has already replied), append a synthetic
      // user message describing the trigger so the LLM has intent context.
      const last = messages[messages.length - 1];
      if (last.role === "assistant") {
        const trigger =
          triggerDescription || "triggered the bot on the message above";
        messages = [
          ...messages,
          {
            role: "user",
            content: `<@${userId}> ${trigger}. Continue from the thread context above.`,
          },
        ];
      }

      // Fetch user identity (Okta groups) and resolve admin mode via the
      // shared auto-enable policy: admin-eligible users (role_ja_admin /
      // role_ja_platform_devops) run with admin mode automatically;
      // non-eligible users never do.
      const { identity, adminMode: effectiveAdminMode } =
        await resolveAgentIdentity(deps.userIdentityCache, userEmail);

      const result = await deps.runAgent({
        adapter: "slack",
        userEmail,
        messages,
        serviceApiKey: deps.serviceApiKey,
        apiUrl: deps.apiUrl,
        agentConfig: deps.agentConfig,
        skills: deps.skillsCatalog.list(),
        userGroups: identity.groups,
        adminMode: effectiveAdminMode,
        onStepFinish,
      });

      // Drain stream silently — final text comes from steps.
      const { steps, finalStep } = await collectAgentSteps(result);
      const { text: finalText, truncated } = finalizeAgentText(steps, finalStep);

      if (truncated) {
        log.warn(
          `[slack] agent run ended without a final answer after ${steps.length} steps (${finalStep?.finishReason ?? "unknown"})`
        );
      }

      if (finalText.length > 0) {
        onChunk(finalText);
      }
      await onComplete();
    });
  } catch (error) {
    await onError(error instanceof Error ? error : new Error(String(error)));
  }
}

/**
 * Slack-call surface for the channel/mention/DM presenter. Lets
 * {@link presentRequest} drive the response lifecycle without touching the Bolt
 * client directly, so the orchestration can be unit-tested with plain spies.
 *
 * Every method is best-effort: a failed reaction or status update must never
 * abort the run, because the user still needs the final answer.
 */
export interface SlackSurface {
  /** Signal work started — the 👀 reaction on the trigger message. */
  start: () => Promise<void>;
  /** Signal success — swap 👀 → ✅. */
  succeed: () => Promise<void>;
  /** Signal failure — swap 👀 → ❌. */
  fail: () => Promise<void>;
  /**
   * Set the native "<App> <status>" loading line on the thread. Posting a
   * message to the thread (see {@link post}) auto-clears it.
   */
  setStatus: (status: string) => Promise<void>;
  /** Post the final reply (or error) into the thread. Clears the status. */
  post: (text: string) => Promise<void>;
}

/**
 * Presenter for the non-assistant-pane surfaces (app_mention, reaction_added,
 * top-level message_im). Mirrors the assistant pane (`processAssistantMessage`)
 * but on the raw Web API surface: a native "is thinking..." loading status that
 * updates per tool, instead of a posted-then-edited "Looking into it..."
 * placeholder. The answer is posted only once ready, which clears the status.
 * Reactions track the lifecycle on the trigger message.
 */
export async function presentRequest(params: {
  surface: SlackSurface;
  request: {
    channel: string;
    threadTs: string;
    userId: string;
    deps: HandlerDeps;
    triggerDescription?: string;
  };
}): Promise<void> {
  const { surface, request } = params;

  await surface.start();
  // Best-effort, like the per-step refresh below: a failed status update must
  // never abort the run before the agent gets a chance to answer.
  await surface.setStatus("is thinking...").catch(() => {});

  let finalText = "";
  await handleAgentRequest({
    ...request,
    onChunk: (text) => {
      finalText = text;
    },
    onStatus: (status) => {
      // Fire-and-forget: a status refresh must neither block nor abort the run.
      surface.setStatus(status).catch(() => {});
    },
    onComplete: async () => {
      await surface.post(finalText || "(agent finished with no reply)");
      await surface.succeed();
    },
    onError: async (error) => {
      log.error(`[slack] agent request failed:`, error.message);
      await surface.post(`:x: Sorry, I encountered an error: ${error.message}`);
      await surface.fail();
    },
  });
}
