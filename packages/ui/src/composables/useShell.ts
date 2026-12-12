import { ref } from 'vue'

const KEY = 'ra:sidebar-collapsed'
const read = () => {
  try {
    return localStorage.getItem(KEY) === '1'
  } catch {
    return false
  }
}

const collapsed = ref(typeof window !== 'undefined' ? read() : false)
const navOpen = ref(false)
const assistantOpen = ref(false)
const commandOpen = ref(false)

/** Shared state for the app shell: sidebar, mobile drawer, assistant panel, command palette. */
export function useShell() {
  function toggleSidebar() {
    if (window.matchMedia('(max-width: 900px)').matches) {
      navOpen.value = !navOpen.value
      return
    }
    collapsed.value = !collapsed.value
    try {
      localStorage.setItem(KEY, collapsed.value ? '1' : '0')
    } catch {
      /* storage unavailable: keep in memory */
    }
  }
  return {
    collapsed,
    navOpen,
    assistantOpen,
    commandOpen,
    toggleSidebar,
    toggleAssistant: () => (assistantOpen.value = !assistantOpen.value),
    openCommand: () => (commandOpen.value = true),
  }
}
