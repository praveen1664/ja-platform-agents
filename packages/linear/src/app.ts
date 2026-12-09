import { Hono } from "hono";
import {
  SecretStore,
  ConcurrencyLimiter,
  runAgent,
  SkillsCatalog,
  UserIdentityCache,
  loadAdapterSecrets,
  log,
  withLogContext,
  type AgentConfig,
} from "@jas/core";
import { LinearClient } from "@linear/sdk";
import { verifyWebhookSignature, handleSessionEvent } from "./handlers.js";
import {
  parsePromptContext,
  extractPromptContent,
  fetchSessionHistory,
} from "./context.js";
import { ActivityEmitter } from "./activities.js";
import { resolveLinearUserEmail } from "./identity.js";
import { fetchIssueContext, transitionIssue } from "./issue-state.js";

export interface LinearAppConfig {
  webhookSecret: string;
  secretStore: SecretStore;
  apiUrl: string;
  agentConfig: AgentConfig;
  maxConcurrent?: number;
  skillsCatalog: SkillsCatalog;
  userIdentityCache: UserIdentityCache;
}

// Extracts a per-request log tag from the webhook payload. Prefers the
// human-readable ticket id (e.g. JA-1709) parsed from agentSession.url;
// falls back to a short session-id slice, or "linear:unknown" for event
// types that don't carry a session (payload malformed, non-session events).
function extractLogTag(payload: any): string {
  const url: string | undefined = payload?.agentSession?.url;
  const ticketMatch = url?.match(/issue\/([A-Z]+-\d+)/);
  if (ticketMatch) return ticketMatch[1];
  const sessionId: string | undefined = payload?.agentSession?.id;
  if (sessionId) return `linear:${sessionId.slice(0, 8)}`;
  return "linear:unknown";
}

export function createLinearApp(config: LinearAppConfig) {
  const app = new Hono();
  const limiter = new ConcurrencyLimiter(config.maxConcurrent || 5);

  app.get("/health", (c) => c.text("ok"));

  app.post("/webhook/linear", async (c) => {
    const rawBody = await c.req.text();
    const signature = c.req.header("linear-signature") || "";

    if (!verifyWebhookSignature(rawBody, signature, config.webhookSecret)) {
      console.warn("[linear] webhook rejected: invalid signature");
      return c.json({ error: "Invalid signature" }, 401);
    }

    const payload = JSON.parse(rawBody);
    const logTag = extractLogTag(payload);

    return await withLogContext(logTag, async () => {
      log.info(
        `[linear] webhook received: type=${payload.type} action=${payload.action || "n/a"}`
      );

      if (payload.type !== "AgentSessionEvent") {
        log.info(`[linear] ignoring non-agent event: ${payload.type}`);
        return c.json({ ok: true });
      }

      // Log the full payload structure for debugging
      log.info(`[linear] payload keys: ${Object.keys(payload).join(", ")}`);
      log.info(`[linear] payload: ${JSON.stringify(payload).slice(0, 1000)}`);

      const action = payload.action;
      if (action !== "created" && action !== "prompted") {
        log.info(`[linear] ignoring action: ${action}`);
        return c.json({ ok: true });
      }

      // Linear webhook: session info at payload.agentSession, context at top level.
      // The user-facing prompt text lives in different fields depending on action
      // (promptContext for created, agentActivity.body for prompted) — extractPromptContent
      // picks the right one.
      const session = payload.agentSession || {};
      const sessionId = session.id || "unknown";
      const userId = session.creatorId || "unknown";
      const promptContext = extractPromptContent(payload);

      log.info(
        `[linear] event=${action} session=${sessionId} user=${userId} context_length=${promptContext.length}`
      );

      // Fetch fresh Linear access token from JAS API (API manages refresh)
      let linearAccessToken: string;
      try {
        const secrets = await loadAdapterSecrets({
          apiUrl: config.apiUrl,
          serviceApiKey: config.secretStore.get(),
          adapter: "linear",
        });
        linearAccessToken = secrets.linear_access_token;
        log.info("[linear] access token fetched from API");
      } catch (err) {
        log.error("[linear] Failed to fetch access token:", err);
        return c.json({ error: "Token fetch failed" }, 500);
      }

      const linearClient = new LinearClient({ accessToken: linearAccessToken });

      const deps = {
        resolveEmail: (userId: string) =>
          resolveLinearUserEmail(linearClient, userId),
        parseContext: parsePromptContext,
        fetchSessionHistory: (sessionId: string) =>
          fetchSessionHistory(linearClient, sessionId),
        fetchIssueContext: (sessionId: string) =>
          fetchIssueContext(linearClient, sessionId),
        transitionIssue: (
          issueId: string,
          stateId: string,
          cycleId?: string
        ) => transitionIssue(linearClient, issueId, stateId, cycleId),
        runAgent,
        emitterFactory: (sessionId: string) =>
          new ActivityEmitter(linearClient, sessionId),
        userIdentityCache: config.userIdentityCache,
        serviceApiKey: config.secretStore.get(),
        apiUrl: config.apiUrl,
        agentConfig: config.agentConfig,
        limiter,
        skillsCatalog: config.skillsCatalog,
      };

      // Fire and forget — don't block the webhook response. withLogContext
      // is already active here, so the returned Promise's continuation
      // (including .catch) runs inside this request's ALS context.
      handleSessionEvent({
        action,
        sessionId,
        userId,
        promptContext,
        deps,
      }).catch((err) => {
        log.error("[linear] Unhandled error in session event:", err);
      });

      return c.json({ ok: true });
    });
  });

  return app;
}
