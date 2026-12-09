import { createMCPClient } from "@ai-sdk/mcp";

export interface MCPTransportConfig {
  type: "http";
  url: string;
  headers: Record<string, string>;
}

export function buildMCPTransportConfig(params: {
  serviceApiKey: string;
  onBehalfOf: string;
  adminMode?: boolean;
}): MCPTransportConfig {
  const mcpUrl = process.env.MCP_URL || "http://mcp:8081";
  const headers: Record<string, string> = {
    Authorization: `Bearer ${params.serviceApiKey}`,
    "X-On-Behalf-Of": params.onBehalfOf,
  };
  if (params.adminMode) {
    headers["X-Admin-Mode"] = "true";
  }
  return {
    type: "http",
    url: `${mcpUrl}/mcp`,
    headers,
  };
}

export function createJASMCPClient(params: {
  serviceApiKey: string;
  onBehalfOf: string;
  adminMode?: boolean;
}) {
  const transport = buildMCPTransportConfig(params);
  return createMCPClient({ transport });
}
