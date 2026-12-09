import { log } from "@jas/core";

const AGENT_ACTIVITY_MUTATION = `
  mutation AgentActivityCreate($input: AgentActivityCreateInput!) {
    agentActivityCreate(input: $input) {
      success
    }
  }
`;

// Linear's AgentActivityCreateInput schema:
//   { agentSessionId: String!, content: JSONObject! }
// `type` lives inside `content` as the discriminator. Each type has its
// own content shape — body-based for thought/response/error/elicitation,
// and action/parameter/result for the action type.
// Ref: https://linear.app/developers/agent-interaction#activity-content-payload
export class ActivityEmitter {
  private linearClient: any;
  private sessionId: string;

  constructor(linearClient: any, sessionId: string) {
    this.linearClient = linearClient;
    this.sessionId = sessionId;
  }

  async thought(body: string): Promise<void> {
    await this.emitContent({ type: "thought", body });
  }

  async action(toolName: string, result: string): Promise<void> {
    await this.emitContent({
      type: "action",
      action: "Called",
      parameter: toolName,
      result,
    });
  }

  async response(body: string): Promise<void> {
    await this.emitContent({ type: "response", body });
  }

  async error(body: string): Promise<void> {
    await this.emitContent({ type: "error", body });
  }

  async elicitation(body: string): Promise<void> {
    await this.emitContent({ type: "elicitation", body });
  }

  private async emitContent(content: Record<string, unknown>): Promise<void> {
    const type = (content.type as string | undefined) ?? "unknown";
    try {
      // agentActivityCreate isn't exposed as a top-level LinearClient method,
      // so we reach into the underlying GraphQL client when available.
      const client = this.linearClient._client || this.linearClient.client;
      if (client?.rawRequest) {
        await client.rawRequest(AGENT_ACTIVITY_MUTATION, {
          input: {
            agentSessionId: this.sessionId,
            content,
          },
        });
      } else {
        // Fallback: future SDK versions may expose a direct method
        await this.linearClient.agentActivityCreate({
          agentSessionId: this.sessionId,
          content,
        });
      }
    } catch (err: any) {
      log.error(
        `[linear] failed to emit ${type} activity:`,
        err?.message || err
      );
    }
  }
}
