/**
 * Provider-neutral conversation blocks. Each provider adapter maps these to
 * and from its own wire format; the panel stores and renders only these.
 */
export type TextBlock = { type: 'text'; text: string }
export type ToolUseBlock = {
  type: 'tool_use'
  id: string
  name: string
  input: Record<string, unknown>
}
export type ToolResultBlock = {
  type: 'tool_result'
  toolUseId: string
  content: string
  isError?: boolean
}
export type Block = TextBlock | ToolUseBlock | ToolResultBlock

export type ChatMessage = {
  role: 'user' | 'assistant'
  content: Block[]
  /** The provider's own content for an assistant turn, replayed unchanged. */
  raw?: unknown
  /** Which provider/model wrote raw; raw is only replayed to the same one. */
  provider?: string | null
}

export type ToolSpec = {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

export type StopReason = 'end' | 'tool_use' | 'max_tokens' | 'refusal' | 'other'

export type Completion = {
  content: Block[]
  raw: unknown
  stop: StopReason
  inputTokens: number | null
  outputTokens: number | null
}

export interface ChatProvider {
  /** "<kind>:<model>", stored with each assistant message. */
  readonly id: string
  complete(req: { system: string; messages: ChatMessage[]; tools: ToolSpec[] }): Promise<Completion>
}
