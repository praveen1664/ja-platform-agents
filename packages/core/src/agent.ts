import { streamText, stepCountIs, type ModelMessage } from "ai";
import { createJASMCPClient } from "./mcp-client.js";
import { getSystemPrompt, type Adapter } from "./prompts.js";
import type { SkillIndexEntry } from "./skills.js";
import { DEFAULT_MODEL, createLLMProvider, type AgentConfig } from "./llm.js";
import { log } from "./logger.js";

// Minimal structural view of a Vercel AI SDK step, narrowed to the fields the
// adapters actually inspect (text for the reply, toolCalls for outcome/status
// detection, finishReason to spot the final step). The real StepResult carries
// far more; declaring only what we read keeps the shape adapter-agnostic and
// gives every consumer one source of truth instead of re-declaring it inline.
export type StepLike = {
  text?: string;
  toolCalls?: Array<{ toolName?: string }>;
  finishReason?: string;
};

// Adapter-agnostic view of one agent step after it has been logged. Adapters
// layer their own per-step side effects on top of these parsed fields (Slack's
// native status line, Linear's activity emission) without re-parsing the step.
export interface ParsedAgentStep {
  /** Tool names invoked this step, with falsy/absent names filtered out. */
  toolNames: string[];
  /** Trimmed assistant text produced this step ("" when none). */
  text: string;
  /** Raw finishReason ("" when absent). */
  finishReason: string;
  /** True on the terminating step (finishReason === "stop"). */
  isFinal: boolean;
  /** Log label: "FINAL" on the last step, otherwise "step-N". */
  label: string;
}

/**
 * Canonical per-step logging shared by every adapter's onStepFinish. Emits the
 * standard `[agent]` tool-calls / text / finish_reason lines (text truncated to
 * a 500-char preview) and returns the parsed fields so the caller can drive its
 * own surface (status updates, activity events) without re-deriving them. This
 * is the single source of truth for the step log format and the preview cap.
 */
export function logAgentStep(step: StepLike, stepNum: number): ParsedAgentStep {
  const toolNames = (step.toolCalls || [])
    .map((t) => t.toolName)
    .filter((n): n is string => Boolean(n));
  const text = (step.text || "").trim();
  const finishReason = step.finishReason || "";
  const isFinal = finishReason === "stop";
  const label = isFinal ? "FINAL" : `step-${stepNum}`;

  if (toolNames.length > 0) {
    log.info(`[agent] ${label} tool-calls: ${toolNames.join(", ")}`);
  }
  if (text) {
    const preview = text.length > 500 ? text.slice(0, 500) + "..." : text;
    log.info(`[agent] ${label} text: ${preview}`);
  }
  if (finishReason) log.info(`[agent] ${label} finish_reason: ${finishReason}`);

  return { toolNames, text, finishReason, isFinal, label };
}

/**
 * Drains a {@link runAgent} stream to completion and returns the resolved steps
 * plus the final step. The Vercel AI SDK only resolves `steps`/`text` once the
 * `textStream` has been fully consumed, so every adapter must drain it before
 * reading the result — this centralizes that easy-to-miss requirement and the
 * last-step extraction. Callers still compute their own final text (and its
 * fallback) on top of `finalStep`, since that differs per adapter.
 */
export async function collectAgentSteps(result: {
  textStream: AsyncIterable<unknown>;
  steps: PromiseLike<StepLike[]>;
}): Promise<{ steps: StepLike[]; finalStep: StepLike | undefined }> {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  for await (const _ of result.textStream) {
    // drain — the SDK only resolves steps/text after the stream is consumed
  }
  const steps = await result.steps;
  return { steps, finalStep: steps[steps.length - 1] };
}

/**
 * Turns the drained steps into the text an adapter should show the user.
 * `finalStep.text` is empty exactly when the model never got a turn to write
 * an answer -- most commonly `stopWhen` (stepCountIs) cutting the loop off
 * while it was still mid tool-calls (finishReason `"tool-calls"`), but a
 * step can also end for other reasons (`"length"`, `"content-filter"`,
 * `"error"`, ...). Adapters used to paper over all of this with a fallback
 * string ("Done.", "(no response generated)") that claims success; this
 * reports the failure honestly instead, without mislabeling a different
 * failure as a step-limit issue.
 */
export function finalizeAgentText(
  steps: StepLike[],
  finalStep: StepLike | undefined
): { text: string; truncated: boolean } {
  const text = (finalStep?.text ?? "").trim();
  if (text.length > 0) {
    return { text, truncated: finalStep?.finishReason !== "stop" };
  }

  // Empty text with a natural "stop" (or no steps at all) isn't a failure --
  // the model just had nothing to say.
  if (steps.length === 0 || finalStep?.finishReason === "stop") {
    return { text: "", truncated: false };
  }

  // "tool-calls" on the final step specifically means stopWhen (stepCountIs)
  // cut the loop off while the model still wanted to keep investigating --
  // a genuine step-limit case. Any other reason (length, content-filter,
  // error, other/unknown) is a different failure and shouldn't be mislabeled
  // as one.
  if (finalStep?.finishReason === "tool-calls") {
    const toolNames = [
      ...new Set(
        steps.flatMap((s) =>
          (s.toolCalls ?? []).map((t) => t.toolName).filter((n): n is string => Boolean(n))
        )
      ),
    ];
    const toolsUsed = toolNames.length > 0 ? ` Tools tried: ${toolNames.join(", ")}.` : "";
    return {
      text: `I hit my step limit (${steps.length} steps) before finishing this investigation, so I don't have a real answer yet.${toolsUsed} Try again or ask a narrower question.`,
      truncated: true,
    };
  }

  return {
    text: `I wasn't able to finish this request (reason: ${finalStep?.finishReason ?? "unknown"}). Try again or ask a narrower question.`,
    truncated: true,
  };
}

export interface RunAgentParams {
  adapter: Adapter;
  userEmail: string;
  messages: Array<{ role: string; content: string }>;
  serviceApiKey: string;
  apiUrl: string;
  agentConfig: AgentConfig;
  model?: string;
  onStepFinish?: (step: StepLike) => void | Promise<void>;
  skills?: SkillIndexEntry[];
  adminMode?: boolean;     // NEW
  userGroups?: string[];   // NEW — passed to system prompt
}

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
export async function runAgent(params: RunAgentParams): Promise<ReturnType<typeof streamText>> {
  const mcpClient = await createJASMCPClient({
    serviceApiKey: params.serviceApiKey,
    onBehalfOf: params.userEmail,
    adminMode: params.adminMode,
  });

  const tools = await mcpClient.tools();

  const llm = createLLMProvider(params.agentConfig);

  // The MCP transport must stay open for the whole stream (tools are invoked
  // mid-run), so the client can't be closed before streamText resolves.
  // Instead close it exactly once when the run reaches any terminal state.
  // Without this, each request leaks an open MCP HTTP connection for the
  // lifetime of the long-running adapter process.
  let mcpClosed = false;
  const closeMCP = async (): Promise<void> => {
    if (mcpClosed) return;
    mcpClosed = true;
    try {
      await mcpClient.close();
    } catch (err) {
      log.warn("[agent] failed to close MCP client:", err);
    }
  };

  const result = streamText({
    model: llm.chat(params.model || DEFAULT_MODEL),
    system: getSystemPrompt(params.adapter, params.skills, {
      userEmail: params.userEmail,
      userGroups: params.userGroups,
      adminMode: params.adminMode,
    }),
    messages: params.messages as ModelMessage[],
    tools: tools as Parameters<typeof streamText>[0]["tools"],
    stopWhen: stepCountIs(20),
    onStepFinish: params.onStepFinish,
    onFinish: closeMCP,
    onError: closeMCP,
    onAbort: closeMCP,
  });

  return result;
}
