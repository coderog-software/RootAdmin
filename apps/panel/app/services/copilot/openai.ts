import type { Block, ChatMessage, ChatProvider, Completion, StopReason, ToolSpec } from './types.js'

/**
 * Any OpenAI-compatible Chat Completions endpoint (OpenAI, OpenRouter, a
 * local Ollama, vLLM or LM Studio), for teams that bring their own model.
 */
type OaiToolCall = { id: string; type: 'function'; function: { name: string; arguments: string } }
type OaiMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: OaiToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string }

const TIMEOUT_MS = 180_000

function toOpenAI(system: string, messages: ChatMessage[]): OaiMessage[] {
  const out: OaiMessage[] = [{ role: 'system', content: system }]
  for (const m of messages) {
    if (m.role === 'assistant') {
      const text = m.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n')
      const calls = m.content.flatMap((b) =>
        b.type === 'tool_use'
          ? [
              {
                id: b.id,
                type: 'function' as const,
                function: { name: b.name, arguments: JSON.stringify(b.input) },
              },
            ]
          : []
      )
      out.push({
        role: 'assistant',
        content: text || null,
        ...(calls.length ? { tool_calls: calls } : {}),
      })
      continue
    }
    for (const b of m.content) {
      if (b.type === 'tool_result') {
        out.push({
          role: 'tool',
          tool_call_id: b.toolUseId,
          content: b.isError ? `Error: ${b.content}` : b.content,
        })
      }
    }
    const text = m.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n')
    if (text) out.push({ role: 'user', content: text })
  }
  return out
}

function parseArgs(s: string): Record<string, unknown> {
  try {
    const v = JSON.parse(s || '{}')
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
  } catch {
    return { _invalid_json: s.slice(0, 200) }
  }
}

export class OpenAIProvider implements ChatProvider {
  readonly id: string
  constructor(
    private baseUrl: string,
    private model: string,
    private apiKey: string | null
  ) {
    this.id = `openai:${model}`
  }

  async complete(req: {
    system: string
    messages: ChatMessage[]
    tools: ToolSpec[]
  }): Promise<Completion> {
    const body = {
      model: this.model,
      messages: toOpenAI(req.system, req.messages),
      tools: req.tools.map((t) => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.inputSchema },
      })),
    }
    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {}),
      },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const text = await res.text()
    if (!res.ok) {
      let msg = ''
      try {
        msg = String(JSON.parse(text)?.error?.message ?? '')
      } catch {}
      throw new Error(
        `The model provider answered HTTP ${res.status}${msg ? `: ${msg.slice(0, 300)}` : ''}`
      )
    }
    const data = JSON.parse(text)
    const choice = data?.choices?.[0]
    const msg = choice?.message ?? {}
    const content: Block[] = []
    if (typeof msg.content === 'string' && msg.content.trim())
      content.push({ type: 'text', text: msg.content })
    for (const c of (msg.tool_calls ?? []) as OaiToolCall[]) {
      if (c?.type === 'function' && typeof c.function?.name === 'string') {
        content.push({
          type: 'tool_use',
          id: String(c.id),
          name: c.function.name,
          input: parseArgs(c.function.arguments),
        })
      }
    }
    const finish = String(choice?.finish_reason ?? '')
    const stop: StopReason = content.some((b) => b.type === 'tool_use')
      ? 'tool_use'
      : finish === 'length'
        ? 'max_tokens'
        : finish === 'content_filter'
          ? 'refusal'
          : 'end'
    return {
      content,
      raw: null,
      stop,
      inputTokens: Number.isFinite(data?.usage?.prompt_tokens) ? data.usage.prompt_tokens : null,
      outputTokens: Number.isFinite(data?.usage?.completion_tokens)
        ? data.usage.completion_tokens
        : null,
    }
  }
}
