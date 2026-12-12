import { ref } from 'vue'

export type Theme = 'light' | 'dark'
const COOKIE = 'ra_theme'

function current(): Theme {
  if (typeof document === 'undefined') return 'light'
  return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light'
}

const theme = ref<Theme>(current())

/**
 * Theme state shared by the whole app. Stored in a plain, non-sensitive cookie
 * so the server can render the right theme on first paint (no flash).
 */
export function useTheme() {
  function setTheme(next: Theme) {
    theme.value = next
    document.documentElement.setAttribute('data-theme', next)
    document.cookie = `${COOKIE}=${next}; Path=/; Max-Age=31536000; SameSite=Lax${location.protocol === 'https:' ? '; Secure' : ''}`
  }
  function toggleTheme() {
    setTheme(theme.value === 'dark' ? 'light' : 'dark')
  }
  return { theme, setTheme, toggleTheme }
}
