import Anthropic from '@anthropic-ai/sdk'
import type { Block, ChatMessage, ChatProvider, Completion, StopReason, ToolSpec } from './types.js'

/**
 * Claude through the official Anthropic SDK (Messages API, manual tool loop:
 * the copilot needs a person between a proposal and any change).
 */

// Models that take the server-side refusal fallback ("default" routing).
const FALLBACK_MODELS = new Set([
  'claude-fable-5-2',
  'claude-fable-5-1',
  'claude-opus-5-5',
  'claude-opus-5',
  'claude-sonnet-5-5',
])

type Content = Anthropic.Beta.Messages.BetaContentBlockParam[]

function toParams(
  messages: ChatMessage[],
  self: string
): Anthropic.Beta.Messages.BetaMessageParam[] {
  return messages.map((m) => {
    // Our own earlier turns go back exactly as the API sent them (thinking
    // and fallback blocks included); anything else is rebuilt from blocks.
    if (m.role === 'assistant' && m.provider === self && Array.isArray(m.raw)) {
      return { role: 'assistant', content: m.raw as Content }
    }
    const content: Content = []
    for (const b of m.content) {
      if (b.type === 'text') content.push({ type: 'text', text: b.text })
      else if (b.type === 'tool_use' && m.role === 'assistant')
        content.push({ type: 'tool_use', id: b.id, name: b.name, input: b.input })
      else if (b.type === 'tool_result' && m.role === 'user')
        content.push({
          type: 'tool_result',
          tool_use_id: b.toolUseId,
          content: b.content,
          ...(b.isError ? { is_error: true } : {}),
        })
    }
    if (content.length === 0) content.push({ type: 'text', text: '(no content)' })
    return { role: m.role, content }
  })
}

export class AnthropicProvider implements ChatProvider {
  readonly id: string
  #client: Anthropic

  constructor(
    private model: string,
    apiKey: string,
    baseUrl: string | null
  ) {
    this.id = `anthropic:${model}`
    this.#client = new Anthropic({
      apiKey,
      ...(baseUrl ? { baseURL: baseUrl } : {}),
      timeout: 180_000,
      maxRetries: 2,
    })
    this.#fallback = !baseUrl && FALLBACK_MODELS.has(model)
  }

  #fallback: boolean

  async complete(req: {
    system: string
    messages: ChatMessage[]
    tools: ToolSpec[]
  }): Promise<Completion> {
    let res: Anthropic.Beta.Messages.BetaMessage
    try {
      res = await this.#client.beta.messages.create({
        model: this.model,
        max_tokens: 16000,
        system: req.system,
        cache_control: { type: 'ephemeral' },
        tools: req.tools.map((t) => ({
          name: t.name,
          description: t.description,
          input_schema: t.inputSchema as Anthropic.Beta.Messages.BetaTool.InputSchema,
        })),
        messages: toParams(req.messages, this.id),
        ...(this.#fallback
          ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const }
          : {}),
      })
    } catch (error) {
      if (error instanceof Anthropic.AuthenticationError)
        throw new Error('the Anthropic API key was refused')
      if (error instanceof Anthropic.PermissionDeniedError)
        throw new Error('this API key may not use that model')
      if (error instanceof Anthropic.NotFoundError)
        throw new Error(`model "${this.model}" was not found`)
      if (error instanceof Anthropic.RateLimitError)
        throw new Error('rate limited by Anthropic; try again shortly')
      if (error instanceof Anthropic.APIError)
        throw new Error(`Anthropic API error ${error.status ?? ''}`.trim())
      throw error
    }

    const content: Block[] = []
    for (const b of res.content) {
      if (b.type === 'text' && b.text.trim()) content.push({ type: 'text', text: b.text })
      else if (b.type === 'tool_use') {
        const input =
          b.input && typeof b.input === 'object' ? (b.input as Record<string, unknown>) : {}
        content.push({ type: 'tool_use', id: b.id, name: b.name, input })
      }
    }
    const stop: StopReason =
      res.stop_reason === 'tool_use'
        ? 'tool_use'
        : res.stop_reason === 'end_turn'
          ? 'end'
          : res.stop_reason === 'max_tokens'
            ? 'max_tokens'
            : res.stop_reason === 'refusal'
              ? 'refusal'
              : 'other'
    return {
      content,
      raw: res.content,
      stop,
      inputTokens: res.usage?.input_tokens ?? null,
      outputTokens: res.usage?.output_tokens ?? null,
    }
  }
}
