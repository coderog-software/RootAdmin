import { ref } from 'vue'
import { useShell } from '@rootadmin/ui'

/** A prompt waiting for the copilot drawer (set by "Explain this" buttons). */
export const copilotDraft = ref<{ text: string; send: boolean } | null>(null)

/** Open the copilot drawer with a prompt; `send` asks it at once. */
export function askCopilot(text: string, send = true) {
  copilotDraft.value = { text, send }
  useShell().assistantOpen.value = true
}
