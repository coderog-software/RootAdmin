import encryption from '@adonisjs/core/services/encryption'
import { settings } from '#services/settings'

/**
 * Copilot settings (admins, through the copilot.settings.set operation).
 * Bring your own model: Anthropic (Claude) or any OpenAI-compatible endpoint
 * (OpenAI, OpenRouter, a local Ollama or vLLM). The API key is encrypted with
 * APP_KEY and never sent to the browser.
 */
export const PROVIDERS = ['anthropic', 'openai'] as const
export type ProviderKind = (typeof PROVIDERS)[number]

export const DEFAULT_MODELS: Record<ProviderKind, string> = {
  anthropic: 'claude-opus-5-5',
  openai: '',
}

export type CopilotConfig = {
  enabled: boolean
  provider: ProviderKind
  model: string
  /** Optional for Anthropic (a gateway); required for OpenAI-compatible. */
  baseUrl: string | null
  /** Encrypted. */
  apiKey: string | null
  /** Let the copilot read operation and deploy logs (sent to the provider). */
  shareLogs: boolean
}

const KEY = 'copilot'
const DEFAULTS: CopilotConfig = {
  enabled: false,
  provider: 'anthropic',
  model: DEFAULT_MODELS.anthropic,
  baseUrl: null,
  apiKey: null,
  shareLogs: true,
}

export async function copilotConfig(): Promise<CopilotConfig> {
  return { ...DEFAULTS, ...(await settings.get<Partial<CopilotConfig>>(KEY, {})) }
}

export async function saveCopilotConfig(c: CopilotConfig) {
  await settings.set(KEY, c)
}

export const encryptKey = (key: string) => encryption.encrypt(key)
export const revealKey = (c: CopilotConfig) =>
  c.apiKey ? (encryption.decrypt<string>(c.apiKey) ?? null) : null

/** What the browser may see. */
export function publicConfig(c: CopilotConfig) {
  return {
    enabled: c.enabled,
    provider: c.provider,
    model: c.model,
    baseUrl: c.baseUrl,
    hasKey: !!c.apiKey,
    shareLogs: c.shareLogs,
  }
}

/**
 * Check a provider base URL: https, or http only to loopback or a private
 * address (a local Ollama). No credentials, query or fragment.
 */
export function checkBaseUrl(value: string): string | { error: string } {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return { error: 'Base URL must be a URL like https://api.example.com/v1' }
  }
  if (url.username || url.password || url.search || url.hash) {
    return { error: 'Base URL must not contain credentials, a query or a fragment' }
  }
  if (url.protocol === 'http:') {
    const h = url.hostname
    const local =
      h === 'localhost' ||
      h === '[::1]' ||
      /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)\d{1,3}\.\d{1,3}(\.\d{1,3})?$/.test(h)
    if (!local)
      return { error: 'Base URL must use https (http only for a local or private address)' }
  } else if (url.protocol !== 'https:') {
    return { error: 'Base URL must use https' }
  }
  return url.toString().replace(/\/+$/, '')
}
