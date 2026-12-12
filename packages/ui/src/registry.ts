import { icons } from './icons.js'
import { extraIcons } from './icons.extra.js'

export const allIcons: Record<string, string> = { ...icons, ...extraIcons }
export type AnyIconName = keyof typeof icons | keyof typeof extraIcons

/** Returns the framework's SVG markup for a known icon name (falls back to "box"). */
export function iconSvg(name: string): string {
  const body = allIcons[name] ?? allIcons.box
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`
}
