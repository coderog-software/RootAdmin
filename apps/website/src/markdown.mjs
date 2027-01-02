// A small Markdown renderer for RootAdmin's own docs (no dependencies).
// Supports: front matter, ATX headings (with ids), paragraphs, fenced code,
// block quotes, ordered/unordered lists (one level of nesting), GFM tables,
// horizontal rules, and inline code, bold, italic, links and autolinks.
// Raw HTML is never passed through: everything is escaped.

export function escapeHtml(s) {
  return String(s)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

export function slugify(text) {
  return String(text)
    .toLowerCase()
    .replace(/<[^>]*>/g, '')
    .replace(/`/g, '')
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
}

/** Split `---\nkey: value\n---` front matter from a Markdown source. */
export function frontMatter(src) {
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(src)
  if (!m) return { data: {}, body: src }
  const data = {}
  for (const line of m[1].split('\n')) {
    const i = line.indexOf(':')
    if (i < 1) continue
    let v = line.slice(i + 1).trim()
    if (/^".*"$/.test(v)) v = v.slice(1, -1)
    data[line.slice(0, i).trim()] = /^\d+$/.test(v) ? Number(v) : v
  }
  return { data, body: src.slice(m[0].length) }
}

const SAFE_URL = /^(https?:|mailto:|\/|#|\.{0,2}\/|[a-z0-9_.-]+(\/|\.md|\.html|#|$))/i

function inline(text, opts) {
  // Pull out code spans first so nothing inside them is formatted.
  const codes = []
  let s = text.replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (_, _t, code) => {
    codes.push(`<code>${escapeHtml(code.trim())}</code>`)
    return `\u0000${codes.length - 1}\u0000`
  })
  const links = []
  // Links [text](url "title")
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_, label, href) => {
    let url = href
    if (!SAFE_URL.test(url)) url = '#'
    if (opts.rewriteLink) url = opts.rewriteLink(url)
    const external = /^https?:/i.test(url) && !url.startsWith(opts.siteUrl || '\u0001')
    links.push(
      `<a href="${escapeHtml(url)}"${external ? ' rel="noopener"' : ''}>${formatText(label, codes)}</a>`,
    )
    return `\u0001${links.length - 1}\u0001`
  })
  // Autolinks <https://...>
  s = s.replace(/<(https?:\/\/[^>\s]+)>/g, (_, url) => {
    links.push(`<a href="${escapeHtml(url)}" rel="noopener">${escapeHtml(url)}</a>`)
    return `\u0001${links.length - 1}\u0001`
  })
  // Bare URLs (GitHub's generated release notes use them)
  s = s.replace(/(^|[\s(])(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g, (_, pre, url) => {
    links.push(`<a href="${escapeHtml(url)}" rel="noopener">${escapeHtml(url.replace(/^https?:\/\/(www\.)?/, ''))}</a>`)
    return `${pre}\u0001${links.length - 1}\u0001`
  })
  s = formatText(s, codes)
  return s.replace(/\u0001(\d+)\u0001/g, (_, i) => links[Number(i)])
}

function formatText(s, codes) {
  let out = escapeHtml(s)
  out = out.replace(/\*\*([^*]+?)\*\*/g, '<strong>$1</strong>')
  out = out.replace(/__([^_]+?)__/g, '<strong>$1</strong>')
  out = out.replace(/(^|[^*\w])\*([^*\s][^*]*?)\*(?!\w)/g, '$1<em>$2</em>')
  out = out.replace(/(^|[^_\w])_([^_\s][^_]*?)_(?!\w)/g, '$1<em>$2</em>')
  out = out.replace(/ {2,}\n|\\\n/g, '<br>')
  return out.replace(/\u0000(\d+)\u0000/g, (_, i) => codes[Number(i)])
}

function splitRow(line) {
  let l = line.trim()
  if (l.startsWith('|')) l = l.slice(1)
  if (l.endsWith('|') && !l.endsWith('\\|')) l = l.slice(0, -1)
  const cells = []
  let cur = ''
  let inCode = false
  for (let i = 0; i < l.length; i++) {
    const c = l[i]
    if (c === '`') inCode = !inCode
    if (c === '\\' && l[i + 1] === '|') {
      cur += '|'
      i++
      continue
    }
    if (c === '|' && !inCode) {
      cells.push(cur.trim())
      cur = ''
      continue
    }
    cur += c
  }
  cells.push(cur.trim())
  return cells
}

const LIST_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/

/**
 * Render Markdown to HTML.
 * @param {string} src
 * @param {{rewriteLink?: (url: string) => string, siteUrl?: string, headingOffset?: number}} [opts]
 * @returns {{html: string, headings: {level: number, text: string, id: string}[], title?: string}}
 */
export function renderMarkdown(src, opts = {}) {
  const lines = src.replace(/\r\n?/g, '\n').split('\n')
  const out = []
  const headings = []
  const used = new Map()
  let title
  let i = 0

  const isBlank = (l) => l.trim() === ''
  const startsBlock = (l) =>
    /^(#{1,6})\s/.test(l) || /^```/.test(l) || /^>\s?/.test(l) || LIST_RE.test(l) || /^(\*{3,}|-{3,}|_{3,})\s*$/.test(l)

  while (i < lines.length) {
    const line = lines[i]
    if (isBlank(line)) {
      i++
      continue
    }

    // Fenced code
    const fence = /^(\s*)(```+|~~~+)\s*([\w+-]*)/.exec(line)
    if (fence) {
      const indent = fence[1].length
      const marker = fence[2]
      const lang = fence[3]
      const body = []
      i++
      while (i < lines.length && !lines[i].trim().startsWith(marker)) {
        body.push(lines[i].slice(Math.min(indent, lines[i].length - lines[i].trimStart().length)))
        i++
      }
      i++
      out.push(
        `<div class="code-block"><pre${lang ? ` data-lang="${escapeHtml(lang)}"` : ''}><code>${escapeHtml(body.join('\n'))}</code></pre><button class="copy-btn" type="button" aria-label="Copy code">Copy</button></div>`,
      )
      continue
    }

    // Heading
    const h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line)
    if (h) {
      const level = Math.min(6, h[1].length + (opts.headingOffset || 0))
      const text = h[2]
      if (h[1].length === 1 && title === undefined) {
        title = text.replace(/`/g, '')
        i++
        continue
      }
      let id = slugify(text) || 'section'
      const n = used.get(id) || 0
      used.set(id, n + 1)
      if (n) id = `${id}-${n}`
      headings.push({ level, text: text.replace(/`/g, ''), id })
      out.push(`<h${level} id="${id}"><a class="anchor" href="#${id}" aria-hidden="true">#</a>${inline(text, opts)}</h${level}>`)
      i++
      continue
    }

    // Horizontal rule
    if (/^(\*{3,}|-{3,}|_{3,})\s*$/.test(line)) {
      out.push('<hr>')
      i++
      continue
    }

    // Block quote
    if (/^>\s?/.test(line)) {
      const body = []
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        body.push(lines[i].replace(/^>\s?/, ''))
        i++
      }
      out.push(`<blockquote>${renderMarkdown(body.join('\n'), opts).html}</blockquote>`)
      continue
    }

    // Table
    if (line.includes('|') && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1])) {
      const head = splitRow(line)
      i += 2
      const rows = []
      while (i < lines.length && lines[i].includes('|') && !isBlank(lines[i])) {
        rows.push(splitRow(lines[i]))
        i++
      }
      out.push(
        `<div class="table-wrap"><table><thead><tr>${head.map((c) => `<th>${inline(c, opts)}</th>`).join('')}</tr></thead><tbody>${rows
          .map((r) => `<tr>${head.map((_, k) => `<td>${inline(r[k] ?? '', opts)}</td>`).join('')}</tr>`)
          .join('')}</tbody></table></div>`,
      )
      continue
    }

    // List
    const lm = LIST_RE.exec(line)
    if (lm) {
      const baseIndent = lm[1].length
      const ordered = /\d/.test(lm[2])
      const items = []
      while (i < lines.length) {
        const m = LIST_RE.exec(lines[i])
        if (m && m[1].length === baseIndent && /\d/.test(m[2]) === ordered) {
          items.push([m[3]])
          i++
          continue
        }
        if (isBlank(lines[i])) {
          // A blank line continues the list only if the next line is indented or another item.
          const next = lines[i + 1]
          if (next !== undefined && (/^\s{2,}\S/.test(next) || (LIST_RE.exec(next)?.[1].length === baseIndent))) {
            items[items.length - 1].push('')
            i++
            continue
          }
          break
        }
        if (/^\s+\S/.test(lines[i]) || (!startsBlock(lines[i]) && items.length)) {
          items[items.length - 1].push(lines[i].replace(new RegExp(`^\\s{0,${baseIndent + 4}}`), ''))
          i++
          continue
        }
        break
      }
      const tag = ordered ? 'ol' : 'ul'
      const start = ordered && Number.parseInt(lm[2], 10) !== 1 ? ` start="${Number.parseInt(lm[2], 10)}"` : ''
      out.push(
        `<${tag}${start}>${items
          .map((it) => {
            const text = it.join('\n').replace(/\n+$/, '')
            const nested = /\n\s*([-*+]|\d+[.)])\s|\n```|\n\n/.test(text)
            if (!nested) return `<li>${inline(text, opts)}</li>`
            const [first, ...rest] = text.split('\n')
            return `<li>${inline(first, opts)}${renderMarkdown(rest.join('\n'), opts).html}</li>`
          })
          .join('')}</${tag}>`,
      )
      continue
    }

    // Paragraph
    const para = []
    while (i < lines.length && !isBlank(lines[i]) && !(para.length && startsBlock(lines[i]))) {
      if (para.length && lines[i].includes('|') && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] || '')) break
      para.push(lines[i])
      i++
    }
    out.push(`<p>${inline(para.join('\n'), opts)}</p>`)
  }

  return { html: out.join('\n'), headings, title }
}

/** Plain text of some Markdown, for descriptions and the search index. */
export function plainText(src) {
  return src
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^#+\s*/gm, '')
    .replace(/[*_>|]/g, ' ')
    .replace(/-{3,}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}
