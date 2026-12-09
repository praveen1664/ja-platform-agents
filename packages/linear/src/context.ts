export interface AgentMessage {
  role: "user" | "assistant";
  content: string;
}

// Picks the right field from a Linear webhook payload based on the action.
// `created` events carry a pre-built XML/plain string in `promptContext`.
// `prompted` events (follow-up comments) carry the user's new message in
// `agentActivity.body` (or `agentActivity.content.body` depending on the
// serializer used by Linear). See
// https://linear.app/developers/agent-interaction
export function extractPromptContent(payload: {
  action?: string;
  promptContext?: string;
  agentActivity?: {
    body?: string;
    content?: { body?: string } | string;
  };
}): string {
  if (payload?.action === "prompted") {
    const activity = payload.agentActivity ?? {};
    const candidates: unknown[] = [
      activity.body,
      typeof activity.content === "object" && activity.content !== null
        ? activity.content.body
        : undefined,
      typeof activity.content === "string" ? activity.content : undefined,
    ];
    for (const c of candidates) {
      if (typeof c === "string" && c.trim().length > 0) return c;
    }
    return "";
  }
  return payload?.promptContext ?? "";
}

// Fetches the full activity history for a Linear agent session and maps
// it to a list of conversation messages. Used for "prompted" events so the
// LLM has context from earlier turns. Only prompt/response/elicitation
// content types are included — thought/action/error activities are internal
// to the agent loop and would only confuse the LLM if replayed.
//
// Query variables: ($sessionId: String!) matches Linear's AgentSession.id shape.
// If Linear's root query rejects this at runtime (e.g., expects ID! or the
// field is named differently), the caller's try/catch will log the error
// and fall back to parseContext.
const SESSION_ACTIVITIES_QUERY = `
  query AgentSessionActivities($sessionId: String!) {
    agentSession(id: $sessionId) {
      issue {
        identifier
        title
        description
      }
      activities(first: 100) {
        nodes {
          id
          createdAt
          content {
            __typename
            ... on AgentActivityPromptContent { body }
            ... on AgentActivityResponseContent { body }
            ... on AgentActivityElicitationContent { body }
          }
        }
      }
    }
  }
`;

type ActivityContent = { __typename?: string; body?: string };
type ActivityNode = { id: string; createdAt: string; content?: ActivityContent };
type IssueNode = {
  identifier?: string;
  title?: string;
  description?: string;
};

// Builds the initial "user" message that frames the conversation for the
// LLM. Without it, a prompted event's fetched activities would start with
// an assistant message (the agent's first response), leaving the LLM with
// no idea what the original ask was.
function buildIssueContextMessage(issue: IssueNode | null | undefined): AgentMessage | null {
  if (!issue) return null;
  const title = issue.title?.trim();
  const description = issue.description?.trim();
  if (!title && !description) return null;
  const parts: string[] = [];
  if (title) parts.push(`Issue: ${title}`);
  if (description) parts.push(description);
  return { role: "user", content: parts.join("\n\n") };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function fetchSessionHistory(
  linearClient: any,
  sessionId: string
): Promise<AgentMessage[]> {
  const client = linearClient?._client || linearClient?.client;
  if (!client?.rawRequest) {
    throw new Error("LinearClient does not expose a rawRequest GraphQL client");
  }

  const result = await client.rawRequest(SESSION_ACTIVITIES_QUERY, {
    sessionId,
  });
  const session = result?.data?.agentSession;
  const nodes: ActivityNode[] = session?.activities?.nodes ?? [];
  const issue: IssueNode | null | undefined = session?.issue;

  // Sort by createdAt ascending — server ordering isn't guaranteed.
  const sorted = [...nodes].sort((a, b) =>
    (a.createdAt ?? "").localeCompare(b.createdAt ?? "")
  );

  const messages: AgentMessage[] = [];

  // Prepend the original issue context so the LLM sees what was being
  // discussed from turn one.
  const issueMessage = buildIssueContextMessage(issue);
  if (issueMessage) messages.push(issueMessage);

  for (const node of sorted) {
    const body = node.content?.body?.trim();
    if (!body) continue;
    const typename = node.content?.__typename;
    if (typename === "AgentActivityPromptContent") {
      messages.push({ role: "user", content: body });
    } else if (
      typename === "AgentActivityResponseContent" ||
      typename === "AgentActivityElicitationContent"
    ) {
      messages.push({ role: "assistant", content: body });
    }
    // thought/action/error are intentionally skipped
  }
  return messages;
}

export function parsePromptContext(promptContext: string): AgentMessage[] {
  // Match opening tags with or without attributes (Linear sends
  // `<issue identifier="...">`, not just `<issue>`). JA-1724.
  if (promptContext.includes("<context") || promptContext.includes("<issue")) {
    return parseXMLContext(promptContext);
  }

  return [{ role: "user", content: promptContext }];
}

function parseXMLContext(xml: string): AgentMessage[] {
  const messages: AgentMessage[] = [];

  const titleMatch = xml.match(/<title>([\s\S]*?)<\/title>/);
  const descMatch = xml.match(/<description>([\s\S]*?)<\/description>/);

  if (titleMatch || descMatch) {
    const parts: string[] = [];
    if (titleMatch) parts.push(`Issue: ${titleMatch[1].trim()}`);
    if (descMatch) parts.push(descMatch[1].trim());
    messages.push({ role: "user", content: parts.join("\n\n") });
  }

  // Linear's actual webhook format wraps comments in <other-thread> and adds
  // attributes beyond `author` (e.g. `created-at`). Match the author
  // attribute regardless of position and allow any other attributes on the
  // <comment> tag. JA-1724.
  const commentRegex = /<comment\b[^>]*\bauthor="([^"]*)"[^>]*>([\s\S]*?)<\/comment>/g;
  let match;
  while ((match = commentRegex.exec(xml)) !== null) {
    const author = match[1];
    const content = match[2].trim();
    const role = author === "agent" ? "assistant" : "user";
    messages.push({
      role,
      content: role === "user" ? `${author}: ${content}` : content,
    });
  }

  if (messages.length === 0) {
    messages.push({ role: "user", content: xml });
  }

  return messages;
}
