import { createHmac, timingSafeEqual } from "node:crypto";
import {
  runAgent,
  resolveAgentIdentity,
  log,
  logAgentStep,
  collectAgentSteps,
  finalizeAgentText,
  type ConcurrencyLimiter,
  type AgentConfig,
  type SkillsCatalog,
  type UserIdentityCache,
  type StepLike,
} from "@jas/core";
import { parsePromptContext, type AgentMessage } from "./context.js";
import { ActivityEmitter } from "./activities.js";
import {
  determineOutcome,
  isTerminal,
  type IssueContext,
} from "./issue-state.js";

export function verifyWebhookSignature(
  body: string,
  signature: string,
  secret: string
): boolean {
  try {
    const expected = createHmac("sha256", secret).update(body).digest("hex");
    return timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
  } catch {
    return false;
  }
}

export interface SessionEventDeps {
  resolveEmail: (userId: string) => Promise<string>;
  parseContext: typeof parsePromptContext;
  // Fetches prior activities for an agent session and converts them to
  // conversation messages. Invoked on "prompted" events so the LLM sees
  // the full back-and-forth instead of just the new comment in isolation.
  fetchSessionHistory?: (sessionId: string) => Promise<AgentMessage[]>;
  // Resolves the Linear issue the session is attached to, returning its
  // internal UUID, team, active cycle, and per-team state IDs. Returns
  // null when the query fails or the session has no issue — in which
  // case transitions are silently skipped (no-op).
  fetchIssueContext: (sessionId: string) => Promise<IssueContext | null>;
  // Updates a Linear issue's state (and optionally cycle). Never throws;
  // failures are logged only. Called at lifecycle points to reflect what
  // the agent has done on the Linear board.
  transitionIssue: (
    issueId: string,
    stateId: string,
    cycleId?: string
  ) => Promise<void>;
  runAgent: typeof runAgent;
  emitterFactory: (sessionId: string) => ActivityEmitter;
  // Resolves a user's Okta group memberships. Used to auto-enable admin
  // mode for platform-team members (same policy as Slack).
  userIdentityCache: UserIdentityCache;
  serviceApiKey: string;
  apiUrl: string;
  agentConfig: AgentConfig;
  limiter: ConcurrencyLimiter;
  skillsCatalog: SkillsCatalog;
}

export async function handleSessionEvent(params: {
  action: "created" | "prompted";
  sessionId: string;
  userId: string;
  promptContext: string;
  deps: SessionEventDeps;
}): Promise<void> {
  const { action, sessionId, userId, promptContext, deps } = params;
  const emitter = deps.emitterFactory(sessionId);
  const startedAt = Date.now();

  log.info(
    `[linear] >>> processing ${action} | session=${sessionId} user=${userId}`
  );

  // Declared outside the limiter.run so the catch block can also use it
  // to move the ticket to Blocked if the run throws.
  let issueCtx: IssueContext | null = null;

  try {
    await deps.limiter.run(async () => {
      await emitter.thought("Analyzing the request...");

      // Move the ticket to In Progress and into the team's active cycle
      // as soon as we pick it up. Re-delegation after a Blocked comment
      // lands here too (prompted events) — the ticket flips back to
      // In Progress before the LLM runs again. Skipped when the ticket
      // is already in a terminal state (Done / Canceled) to avoid
      // regressing completed work.
      issueCtx = await deps.fetchIssueContext(sessionId);
      if (
        issueCtx &&
        !isTerminal(issueCtx) &&
        issueCtx.stateIds.inProgress
      ) {
        await deps.transitionIssue(
          issueCtx.issueId,
          issueCtx.stateIds.inProgress,
          issueCtx.activeCycleId ?? undefined
        );
      }

      log.info("[linear] resolving user email + parsing context...");

      // For prompted events, fetch the session's prior activities so the
      // LLM can see the full conversation. For created events (and as a
      // fallback on fetch failure), parse the promptContext XML that Linear
      // bundles with the webhook.
      const buildPromptedMessages = async (): Promise<AgentMessage[]> => {
        if (!deps.fetchSessionHistory) {
          log.warn(
            "[linear] no fetchSessionHistory dep provided; falling back to parseContext"
          );
          return deps.parseContext(promptContext);
        }
        try {
          const history = await deps.fetchSessionHistory(sessionId);
          const newMsg = promptContext.trim();
          const last = history[history.length - 1];
          const alreadyIncluded =
            !!last && last.role === "user" && last.content.trim() === newMsg;
          log.info(
            `[linear] fetched session history: ${history.length} prior message(s), newMessagePresent=${alreadyIncluded}`
          );
          if (!newMsg || alreadyIncluded) return history;
          return [...history, { role: "user", content: promptContext }];
        } catch (err: any) {
          log.warn(
            "[linear] failed to fetch session history, falling back to parseContext:",
            err?.message || err
          );
          return deps.parseContext(promptContext);
        }
      };

      const [userEmail, rawMessages] = await Promise.all([
        deps.resolveEmail(userId),
        action === "prompted"
          ? buildPromptedMessages()
          : Promise.resolve(deps.parseContext(promptContext)),
      ]);
      log.info(
        `[linear] user=${userEmail} messages=${rawMessages.length} context_length=${promptContext.length}`
      );

      // Drop messages with empty/whitespace-only content — Anthropic's
      // messages API rejects empty text content blocks with 400. Most common
      // trigger: a "prompted" event that somehow arrived without an
      // agentActivity body (or before we updated extractPromptContent to
      // read that field). Filtering here gives the rest of the request a
      // chance; if nothing's left we throw and the catch below emits a
      // clear error activity to the user.
      const messages = rawMessages.filter(
        (m) => typeof m.content === "string" && m.content.trim().length > 0
      );
      const dropped = rawMessages.length - messages.length;
      if (dropped > 0) {
        log.warn(
          `[linear] dropped ${dropped} empty-content message(s) before LLM call`
        );
      }
      if (messages.length === 0) {
        throw new Error(
          "No non-empty message content to process. For prompted events, " +
            "check that payload.agentActivity.body is populated."
        );
      }

      // Step logging via onStepFinish (live, same pattern as Slack). The shared
      // logAgentStep emits the canonical `[agent]` lines and returns the parsed
      // tool names we mirror into Linear as agent activities.
      let stepNum = 0;
      const onStepFinish = async (step: StepLike) => {
        const { toolNames } = logAgentStep(step, ++stepNum);
        // Emit tool actions to Linear
        for (const name of toolNames) {
          await emitter.action(name, "Completed");
        }
      };

      // Fetch user identity (Okta groups) for system-prompt context and
      // resolve admin mode via the shared auto-enable policy — same path as
      // Slack: admin-eligible users (role_ja_admin /
      // role_ja_platform_devops) get admin mode automatically;
      // non-eligible users never get admin mode.
      const { identity, adminMode: effectiveAdminMode } =
        await resolveAgentIdentity(deps.userIdentityCache, userEmail);

      log.info("[linear] starting agent run...");
      const result = await deps.runAgent({
        adapter: "linear",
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

      // Drain stream — use last step's text for the response (same as Slack).
      const { steps, finalStep } = await collectAgentSteps(result);
      const { text: finalText, truncated } = finalizeAgentText(steps, finalStep);

      const ms = Date.now() - startedAt;
      log.info(
        `[linear] <<< completed ${action} in ${ms}ms (${steps.length} steps, ${finalText.length} chars, truncated=${truncated})`
      );

      await emitter.response(finalText || "(no response generated)");

      // Final outcome transition: Review if a PR-creating tool ran,
      // otherwise Blocked (the human needs to decide the next step).
      // Skipped for terminal tickets so we never push a Done ticket
      // back into an active state.
      if (issueCtx && !isTerminal(issueCtx)) {
        const outcome = determineOutcome(steps);
        const nextStateId =
          outcome === "review"
            ? issueCtx.stateIds.review
            : issueCtx.stateIds.blocked;
        if (nextStateId) {
          await deps.transitionIssue(issueCtx.issueId, nextStateId);
        }
      }
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const ms = Date.now() - startedAt;
    log.error(`[linear] !!! error in ${action} after ${ms}ms:`, msg);
    if (error instanceof Error && error.stack) {
      log.error(error.stack);
    }
    await emitter.error(msg);

    // Also flip to Blocked when the run threw. The reply has already
    // been posted via emitter.error; the board state should match.
    // The `as` cast defeats TypeScript's control-flow narrowing, which
    // otherwise reduces `issueCtx` to `null` here — TS cannot track
    // mutations made inside async closures.
    const ctx = issueCtx as IssueContext | null;
    if (ctx && !isTerminal(ctx) && ctx.stateIds.blocked) {
      await deps.transitionIssue(ctx.issueId, ctx.stateIds.blocked);
    }
  }
}
