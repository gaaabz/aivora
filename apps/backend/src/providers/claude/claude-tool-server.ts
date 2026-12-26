import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk"
import type { AgentTools } from "../../agent-tools/agent-tools.ts"

export const CLAUDE_TOOL_SERVER = "aivora_app"

const METHOD_NOT_FOUND = -32601

export interface ToolServerMessage {
  readonly id?: string | number
  readonly method?: string
  readonly params?: Readonly<Record<string, unknown>>
}

export interface ToolServerTransport {
  onmessage?: (message: ToolServerMessage) => void
  start(): Promise<void>
  send(message: unknown): Promise<void>
}

async function resultOf(
  tools: AgentTools,
  threadId: string,
  { method, params = {} }: ToolServerMessage,
): Promise<unknown> {
  switch (method) {
    case "initialize":
      return {
        protocolVersion: params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: CLAUDE_TOOL_SERVER, version: "1.0.0" },
      }
    case "ping":
      return {}
    case "tools/list":
      return {
        tools: tools.definitions.map((tool) => ({
          ...tool,
          _meta: { "anthropic/alwaysLoad": true },
        })),
      }
    case "tools/call": {
      const {
        ok,
        text,
        preview,
        previewMime = "image/jpeg",
      } = await tools.call(threadId, String(params.name), params.arguments)
      const image =
        preview === undefined ? [] : [{ type: "image", data: preview, mimeType: previewMime }]
      return { content: [{ type: "text", text }, ...image], isError: !ok }
    }
    default:
      return undefined
  }
}

export function claudeToolServer(
  tools: AgentTools,
  threadId: string,
): McpSdkServerConfigWithInstance {
  const instance = {
    async connect(transport: ToolServerTransport): Promise<void> {
      transport.onmessage = async (message) => {
        const { id } = message
        if (id === undefined || message.method === undefined) return
        const result = await resultOf(tools, threadId, message)
        const answer =
          result === undefined
            ? { error: { code: METHOD_NOT_FOUND, message: "method not found" } }
            : { result }
        await transport.send({ jsonrpc: "2.0", id, ...answer }).catch(() => undefined)
      }
      await transport.start()
    },
  }
  return {
    type: "sdk",
    name: CLAUDE_TOOL_SERVER,
    instance: instance as unknown as McpSdkServerConfigWithInstance["instance"],
  }
}
