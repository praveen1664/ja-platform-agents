import { App, Assistant } from "@slack/bolt";
import {
  SecretStore,
  ConcurrencyLimiter,
  runAgent,
  log,
  withLogContext,
  type AgentConfig,
  SkillsCatalog,
  UserIdentityCache,
} from "@jas/core";
import { UserResolver } from "./identity.js";
import { readThread } from "./thread.js";
import {
  shouldHandleReaction,
  shouldHandleDM,
  presentRequest,
} from "./handlers.js";

const WORKING_EMOJI = "eyes";
const SUCCESS_EMOJI = "white_check_mark";
const ERROR_EMOJI = "x";

export interface SlackAppConfig {
  botToken: string;
  appToken: string;
  triggerEmoji: string;
  secretStore: SecretStore;
  apiUrl: string;
  agentConfig: AgentConfig;
  maxConcurrent?: number;
  skillsCatalog: SkillsCatalog;
  userIdentityCache: UserIdentityCache;
}

export function createSlackApp(config: SlackAppConfig): App {
  const app = new App({
    token: config.botToken,
    appToken: config.appToken,
    socketMode: true,
  });

  const userResolver = new UserResolver(app.client);
  const limiter = new ConcurrencyLimiter(config.maxConcurrent || 5);

  // Lazily fetch and cache the bot's own user ID. Used by readThread to
  // label the bot's own prior messages as `assistant` (preserving multi-turn
  // context across threads).
  let botUserIdPromise: Promise<string | undefined> | undefined;
  const getBotUserId = (): Promise<string | undefined> => {
    if (!botUserIdPromise) {
      botUserIdPromise = (async () => {
        try {
          const auth = await app.client.auth.test();
          const id = (auth as any).user_id as string | undefined;
          console.log(`[slack] bot user id: ${id}`);
          return id;
        } catch (err: any) {
          console.warn("[slack] auth.test failed:", err?.data?.error || err);
          return undefined;
        }
      })();
    }
    return botUserIdPromise;
  };

  const deps = {
    readThread: async (channel: string, threadTs: string) => {
      const botUserId = await getBotUserId();
      return readThread(app.client, channel, threadTs, botUserId);
    },
    resolveUser: (userId: string) => userResolver.resolve(userId),
    runAgent,
    serviceApiKey: config.secretStore.get(),
    apiUrl: config.apiUrl,
    agentConfig: config.agentConfig,
    limiter,
    skillsCatalog: config.skillsCatalog,
    userIdentityCache: config.userIdentityCache,
  };

  // Helper: react to a message (best-effort, log on failure). These helpers
  // are always called from within an event handler's withLogContext scope,
  // so log.* picks up the current thread tag automatically.
  const react = async (
    client: any,
    channel: string,
    timestamp: string,
    name: string
  ) => {
    try {
      await client.reactions.add({ channel, timestamp, name });
      log.info(`[slack] reacted :${name}: on ${channel}/${timestamp}`);
    } catch (err: any) {
      // already_reacted is fine, anything else log
      if (err?.data?.error !== "already_reacted") {
        log.warn(
          `[slack] failed to add :${name}: reaction:`,
          err?.data?.error || err?.message
        );
      }
    }
  };

  const unreact = async (
    client: any,
    channel: string,
    timestamp: string,
    name: string
  ) => {
    try {
      await client.reactions.remove({ channel, timestamp, name });
      log.info(`[slack] removed :${name}: on ${channel}/${timestamp}`);
    } catch (err: any) {
      if (err?.data?.error !== "no_reaction") {
        log.warn(
          `[slack] failed to remove :${name}: reaction:`,
          err?.data?.error || err?.message
        );
      }
    }
  };

  // Process an agent request on the non-assistant-pane surfaces (reactions,
  // mentions, top-level DMs). The user sees only the 👀 reaction plus Slack's
  // native "<App> is thinking..." status (which updates per tool); the answer
  // is posted once ready, which clears the status. No placeholder message.
  //
  // Always invoked from within a withLogContext established by the event
  // handler, so all log.* calls are tagged with the thread id.
  const processRequest = async (params: {
    source: "reaction_added" | "app_mention" | "message_im";
    channel: string;
    threadTs: string;
    triggerTs: string;
    userId: string;
    client: any;
    triggerDescription?: string;
  }) => {
    const {
      source,
      channel,
      threadTs,
      triggerTs,
      userId,
      client,
      triggerDescription,
    } = params;
    const startedAt = Date.now();

    log.info(
      `[slack] >>> processing ${source} | channel=${channel} thread=${threadTs} user=${userId}`
    );

    deps.serviceApiKey = config.secretStore.get();

    // Adapt the Bolt Web API client to the surface-agnostic presenter. The
    // native status line is best-effort: as of 2026-03-05 setStatus accepts the
    // chat:write scope the bot already holds, but a failure here must never
    // block the answer.
    await presentRequest({
      surface: {
        start: () => react(client, channel, triggerTs, WORKING_EMOJI),
        succeed: async () => {
          const ms = Date.now() - startedAt;
          log.info(`[slack] <<< completed ${source} in ${ms}ms`);
          await unreact(client, channel, triggerTs, WORKING_EMOJI);
          await react(client, channel, triggerTs, SUCCESS_EMOJI);
        },
        fail: async () => {
          const ms = Date.now() - startedAt;
          log.error(`[slack] !!! error in ${source} after ${ms}ms`);
          await unreact(client, channel, triggerTs, WORKING_EMOJI);
          await react(client, channel, triggerTs, ERROR_EMOJI);
        },
        setStatus: async (status: string) => {
          try {
            await client.assistant.threads.setStatus({
              channel_id: channel,
              thread_ts: threadTs,
              status,
            });
          } catch (err: any) {
            log.warn(
              `[slack] failed to set thinking status:`,
              err?.data?.error || err?.message
            );
          }
        },
        post: async (text: string) => {
          await client.chat.postMessage({ channel, thread_ts: threadTs, text });
        },
      },
      request: { channel, threadTs, userId, deps, triggerDescription },
    });
  };

  // Presenter for the assistant pane (DMs / Agents & AI). Shares the exact
  // lifecycle of the channel/mention path via presentRequest; the only
  // difference is the surface: there are no emoji reactions here (the native
  // status line and `say` carry the feedback), and setStatus/say come from the
  // assistant middleware context rather than the raw Web API client.
  const processAssistantMessage = async (params: {
    channel: string;
    threadTs: string;
    userId: string;
    setStatus: (status: string) => Promise<void>;
    say: (text: string) => Promise<void>;
  }) => {
    const { channel, threadTs, userId, setStatus, say } = params;
    const startedAt = Date.now();

    log.info(
      `[slack] >>> processing assistant_message | channel=${channel} thread=${threadTs} user=${userId}`
    );

    deps.serviceApiKey = config.secretStore.get();

    await presentRequest({
      surface: {
        start: async () => {},
        succeed: async () => {
          log.info(
            `[slack] <<< completed assistant_message in ${Date.now() - startedAt}ms`
          );
        },
        fail: async () => {
          log.error(
            `[slack] !!! error in assistant_message after ${Date.now() - startedAt}ms`
          );
        },
        setStatus: (status: string) => setStatus(status),
        post: (text: string) => say(text),
      },
      request: { channel, threadTs, userId, deps },
    });
  };

  // Computes the best-guess thread tag synchronously from an incoming event
  // so we can start tagging logs before any async work happens. Falls back to
  // "slack:unknown" if no useful identifier is present on the event.
  const reactionTag = (event: any): string => {
    if (event?.item?.type === "message" && event?.item?.ts) {
      return event.item.ts as string;
    }
    return "slack:unknown";
  };
  const mentionTag = (event: any): string => {
    return (event?.thread_ts || event?.ts || "slack:unknown") as string;
  };

  app.event("reaction_added", async ({ event, client }: any) => {
    await withLogContext(reactionTag(event), async () => {
      log.info(
        `[slack] event=reaction_added user=${event.user} reaction=${event.reaction} ` +
          `item=${JSON.stringify(event.item)}`
      );

      if (!shouldHandleReaction(event.reaction, config.triggerEmoji)) {
        log.info(
          `[slack] ignoring reaction :${event.reaction}: (trigger is :${config.triggerEmoji}:)`
        );
        return;
      }

      const channel =
        event.item.type === "message" ? event.item.channel : null;
      const triggerTs =
        event.item.type === "message" ? event.item.ts : null;
      if (!channel || !triggerTs) {
        log.info(`[slack] reaction not on a message, skipping`);
        return;
      }

      // Resolve the thread parent. The reacted-to message could be a REPLY
      // inside an existing thread — in which case we need the thread's root
      // ts to read the full conversation. Thread replies don't appear in
      // conversations.history (which only returns channel-level messages),
      // so we use conversations.getPermalink: the returned URL includes
      // ?thread_ts=<parent_ts> query param for replies.
      let threadTs = triggerTs;
      try {
        const permalinkResult = await client.chat.getPermalink({
          channel,
          message_ts: triggerTs,
        });
        const permalink = (permalinkResult as any).permalink as string | undefined;
        if (permalink) {
          const match = /[?&]thread_ts=([0-9.]+)/.exec(permalink);
          if (match && match[1] && match[1] !== triggerTs) {
            log.info(
              `[slack] reacted message is a thread reply; using thread_ts=${match[1]}`
            );
            threadTs = match[1];
          }
        }
      } catch (err: any) {
        log.warn(
          `[slack] failed to resolve thread parent via permalink:`,
          err?.data?.error || err?.message
        );
        // Fall through with threadTs = triggerTs as best-effort
      }

      await processRequest({
        source: "reaction_added",
        channel,
        threadTs,
        triggerTs,
        triggerDescription: `reacted with :${event.reaction}: on the message above`,
        userId: event.user,
        client,
      });
    });
  });

  app.event("app_mention", async ({ event, client }: any) => {
    await withLogContext(mentionTag(event), async () => {
      log.info(
        `[slack] event=app_mention user=${event.user} channel=${event.channel} ` +
          `ts=${event.ts} thread_ts=${event.thread_ts || "<none>"} ` +
          `text=${JSON.stringify(event.text)}`
      );

      const channel = event.channel;
      const threadTs = event.thread_ts || event.ts;

      await processRequest({
        source: "app_mention",
        channel,
        threadTs,
        triggerTs: event.ts,
        userId: event.user,
        client,
      });
    });
  });

  // Surface 1: plain DMs. `app.message` fires for every message event; we
  // filter to direct messages here. Threaded IM messages are owned by the
  // assistant pane (see shouldHandleDM), so they are skipped.
  app.message(async ({ message, client }: any) => {
    const event = message;
    if (event.channel_type !== "im") return;

    await withLogContext(
      (event.thread_ts || event.ts || "slack:unknown") as string,
      async () => {
        log.info(
          `[slack] event=message.im user=${event.user} channel=${event.channel} ` +
            `ts=${event.ts} subtype=${event.subtype || "<none>"}`
        );

        const botUserId = await getBotUserId();
        if (!shouldHandleDM(event, botUserId)) {
          log.info(`[slack] ignoring im message (guard failed)`);
          return;
        }

        await processRequest({
          source: "message_im",
          channel: event.channel,
          threadTs: event.thread_ts || event.ts,
          triggerTs: event.ts,
          userId: event.user,
          client,
        });
      }
    );
  });

  // Surface 2: Slack's native assistant pane (Agents & AI). Inert until an app
  // admin enables Agents & AI Apps and grants assistant:write.
  const assistant = new Assistant({
    threadStarted: async ({ say, setSuggestedPrompts }: any) => {
      await say("Hi! Ask me about your JAS projects, apps, deployments, or access.");
      await setSuggestedPrompts({
        title: "Try one of these:",
        prompts: [
          { title: "List my projects", message: "List my projects" },
          { title: "App status", message: "What's the status of <app>?" },
          { title: "Grant repo access", message: "Grant <team> access to <repo>" },
        ],
      });
    },
    threadContextChanged: async () => {
      // no-op for v1
    },
    userMessage: async ({ message, setStatus, say }: any) => {
      await processAssistantMessage({
        channel: message.channel,
        threadTs: message.thread_ts || message.ts,
        userId: message.user,
        setStatus: (status: string) => setStatus(status),
        say: (text: string) => say(text),
      });
    },
  });
  app.assistant(assistant);

  // Catch-all for visibility into other events the bot receives. Intentionally
  // untagged — these are one-line informational events with no request context.
  app.event(/.*/ as any, async ({ event }: any) => {
    if (
      event.type !== "reaction_added" &&
      event.type !== "app_mention" &&
      event.type !== "message"
    ) {
      console.log(`[slack] event=${event.type} (unhandled)`);
    }
  });

  return app;
}
