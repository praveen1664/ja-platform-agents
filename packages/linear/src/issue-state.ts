import { log, type StepLike } from "@jas/core";

// Tools whose invocation implies "this agent run opened a PR". Each
// delegates to prutil.Finalize() in the JAS MCP server
// (ja-platform-api/internal/service/prutil). Tool names are used
// verbatim — MCP transport does not prefix them, confirmed by the existing
// onStepFinish loop in handlers.ts which reads step.toolCalls[*].toolName
// and emits them as-is to Linear.
//
// Note: update-k8s-app (PUT /api/v1/k8s/apps) is NOT listed here — the
// /api/v1/k8s prefix is in the MCP's excludePaths (cmd/mcp/main.go), so
// the agent cannot call it. Including it would be dead matching.
export const PR_TOOL_NAMES: ReadonlySet<string> = new Set([
  "create-app",
  "update-app",
  "file-create",
  "file-update",
  "resource-create",
  "resource-update",
  "update-project-config",
]);

export type IssueContext = {
  issueId: string;
  // Linear state type of the ticket at the time of fetch. "completed" and
  // "canceled" are terminal — we never transition out of them.
  currentStateType: string | null;
  // null when the team has cycles disabled or none is currently active.
  activeCycleId: string | null;
  stateIds: {
    // Per-team UUIDs resolved by exact name match. null when the team does
    // not define a state with that canonical name; caller must log+skip.
    inProgress: string | null;
    blocked: string | null;
    review: string | null;
  };
};

export function determineOutcome(steps: StepLike[]): "review" | "blocked" {
  for (const step of steps) {
    for (const tc of step.toolCalls ?? []) {
      if (tc.toolName && PR_TOOL_NAMES.has(tc.toolName)) return "review";
    }
  }
  return "blocked";
}

export function isTerminal(ctx: IssueContext | null): boolean {
  if (!ctx) return false;
  return ctx.currentStateType === "completed" || ctx.currentStateType === "canceled";
}

const ISSUE_CONTEXT_QUERY = `
  query AgentSessionIssueContext($sessionId: String!) {
    agentSession(id: $sessionId) {
      issue {
        id
        state { type }
        team {
          activeCycle { id }
          states { nodes { id name } }
        }
      }
    }
  }
`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function fetchIssueContext(
  linearClient: any,
  sessionId: string
): Promise<IssueContext | null> {
  const client = linearClient?._client || linearClient?.client;
  if (!client?.rawRequest) {
    log.warn("[linear] fetchIssueContext: no rawRequest on LinearClient, skipping");
    return null;
  }
  try {
    const result = await client.rawRequest(ISSUE_CONTEXT_QUERY, { sessionId });
    const issue = result?.data?.agentSession?.issue;
    if (!issue) return null;
    const team = issue.team ?? {};
    const nodes: Array<{ id?: string; name?: string }> =
      team.states?.nodes ?? [];
    const byName = new Map<string, string>();
    for (const n of nodes) {
      if (n.id && n.name) byName.set(n.name, n.id);
    }
    return {
      issueId: issue.id,
      currentStateType: issue.state?.type ?? null,
      activeCycleId: team.activeCycle?.id ?? null,
      stateIds: {
        inProgress: byName.get("In Progress") ?? null,
        blocked: byName.get("Blocked") ?? null,
        review: byName.get("Review") ?? null,
      },
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    log.warn("[linear] fetchIssueContext failed:", msg);
    return null;
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function transitionIssue(
  linearClient: any,
  issueId: string,
  stateId: string,
  cycleId?: string
): Promise<void> {
  const payload: { stateId: string; cycleId?: string } = { stateId };
  if (cycleId) payload.cycleId = cycleId;
  try {
    await linearClient.updateIssue(issueId, payload);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    log.warn(`[linear] transitionIssue(${issueId} -> ${stateId}) failed: ${msg}`);
  }
}

