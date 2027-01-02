export type NoteLine = { kind: 'heading' | 'item' | 'text'; text: string }

/**
 * Release notes are Markdown from GitHub. They are shown as plain text lines,
 * never as HTML: headings, list items and paragraphs, with links reduced to
 * their text.
 */
export function noteLines(markdown: string): NoteLine[] {
  return markdown
    .replace(/<!--[\s\S]*?-->/g, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line): NoteLine => {
      const heading = /^#{1,6}\s+(.*)$/.exec(line)
      const item = /^[-*+]\s+(.*)$/.exec(line)
      const text = (heading?.[1] ?? item?.[1] ?? line)
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/`([^`]+)`/g, '$1')
        .replace(/ by @\S+ in https:\/\/\S+$/, '')
      return { kind: heading ? 'heading' : item ? 'item' : 'text', text }
    })
}
