import { ref } from 'vue'

export interface Toast {
  id: number
  message: string
  tone?: 'critical'
  leaving?: boolean
}

const toasts = ref<Toast[]>([])
let seq = 0

/** Framework-styled toasts (`.cr-toast`), rendered by <CrToastRegion />. */
export function useToast() {
  function dismiss(id: number) {
    const t = toasts.value.find((x) => x.id === id)
    if (!t) return
    t.leaving = true
    setTimeout(() => (toasts.value = toasts.value.filter((x) => x.id !== id)), 200)
  }
  function toast(message: string, opts: { tone?: 'critical'; duration?: number } = {}) {
    const id = ++seq
    toasts.value.push({ id, message, tone: opts.tone })
    setTimeout(() => dismiss(id), opts.duration ?? 3600)
    return () => dismiss(id)
  }
  return { toasts, toast, dismiss }
}
