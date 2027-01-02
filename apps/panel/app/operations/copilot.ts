import vine from '@vinejs/vine'
import { defineOperation } from '#app/operations/registry'
import {
  DEFAULT_MODELS,
  PROVIDERS,
  type ProviderKind,
  checkBaseUrl,
  copilotConfig,
  encryptKey,
  publicConfig,
  saveCopilotConfig,
} from '#services/copilot/config'

/** AI copilot settings (M13). */
defineOperation({
  name: 'copilot.settings.set',
  version: 1,
  title: 'Configure the AI copilot',
  description:
    'Turns the copilot on or off and chooses the model: Anthropic (Claude) or any OpenAI-compatible endpoint, such as OpenAI, OpenRouter or a local Ollama. Conversations, page details and (if allowed) logs are sent to that provider. The copilot can only propose changes; people approve them.',
  scope: 'team:admin',
  minRole: 'admin',
  risk: 'medium',
  input: vine.create({
    enabled: vine.boolean(),
    provider: vine.enum(PROVIDERS),
    model: vine
      .string()
      .trim()
      .regex(/^[A-Za-z0-9._:/@-]{1,100}$/)
      .optional(),
    baseUrl: vine.string().trim().maxLength(300).optional(),
    apiKey: vine.string().trim().minLength(8).maxLength(400).optional(),
    clearKey: vine.boolean().optional(),
    shareLogs: vine.boolean().optional(),
  }),
  fields: [
    { name: 'enabled', label: 'Copilot on', type: 'boolean' },
    { name: 'provider', label: 'Provider', type: 'select', options: PROVIDERS },
    { name: 'model', label: 'Model', type: 'text', optional: true, help: 'e.g. claude-opus-5-5' },
    {
      name: 'baseUrl',
      label: 'Base URL',
      type: 'text',
      optional: true,
      help: 'OpenAI-compatible: e.g. http://127.0.0.1:11434/v1 for Ollama',
    },
    { name: 'apiKey', label: 'API key', type: 'text', optional: true, sensitive: true },
    { name: 'shareLogs', label: 'Let the copilot read logs', type: 'boolean', optional: true },
  ],
  idempotent: true,
  maxAttempts: 1,
  async run(input: {
    enabled: boolean
    provider: ProviderKind
    model?: string
    baseUrl?: string
    apiKey?: string
    clearKey?: boolean
    shareLogs?: boolean
  }) {
    const current = await copilotConfig()
    let baseUrl: string | null = null
    if (input.baseUrl) {
      const checked = checkBaseUrl(input.baseUrl)
      if (typeof checked !== 'string') throw new Error(checked.error)
      baseUrl = checked
    }
    if (input.provider === 'openai' && !baseUrl) {
      throw new Error('An OpenAI-compatible provider needs a base URL')
    }
    const model = input.model || DEFAULT_MODELS[input.provider]
    if (!model) throw new Error('Choose a model')
    const next = {
      enabled: input.enabled,
      provider: input.provider,
      model,
      baseUrl,
      apiKey: input.apiKey ? encryptKey(input.apiKey) : input.clearKey ? null : current.apiKey,
      shareLogs: input.shareLogs ?? current.shareLogs,
    }
    if (next.enabled && next.provider === 'anthropic' && !next.apiKey) {
      throw new Error('Add an Anthropic API key to turn the copilot on')
    }
    await saveCopilotConfig(next)
    return publicConfig(next)
  },
})
