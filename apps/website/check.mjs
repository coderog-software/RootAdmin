#!/usr/bin/env node
// Checks the built site: every internal link and image points at a page or file that
// exists, every #anchor exists on its page, and no page uses inline scripts or styles
// (the Content-Security-Policy would block them). Usage: node apps/website/check.mjs [dist]
import { readdir, readFile, stat } from 'node:fs/promises'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const DIST = resolve(process.argv[2] || join(dirname(fileURLToPath(import.meta.url)), 'dist'))

async function walk(dir) {
  const out = []
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) out.push(...(await walk(p)))
    else out.push(p)
  }
  return out
}

async function isFile(p) {
  try {
    return (await stat(p)).isFile()
  } catch {
    return false
  }
}

const files = await walk(DIST)
const pages = files.filter((f) => f.endsWith('.html'))
const ids = new Map()
for (const f of pages) {
  const html = await readFile(f, 'utf8')
  ids.set(f, new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])))
}

function target(urlPath) {
  const clean = decodeURIComponent(urlPath.split('?')[0])
  if (clean.endsWith('/')) return join(DIST, clean, 'index.html')
  return join(DIST, clean)
}

const problems = []
for (const f of pages) {
  const html = await readFile(f, 'utf8')
  const rel = f.slice(DIST.length)
  if (/<script(?![^>]*\ssrc=)[^>]*>/.test(html)) problems.push(`${rel}: inline <script>`)
  if (/\sstyle="/.test(html)) problems.push(`${rel}: inline style attribute`)
  if (/\son[a-z]+="/.test(html)) problems.push(`${rel}: inline event handler`)
  for (const m of html.matchAll(/\s(?:href|src)="([^"]+)"/g)) {
    const url = m[1].replaceAll('&amp;', '&')
    if (/^(https?:|mailto:|data:)/.test(url)) continue
    if (url.startsWith('#')) {
      const id = url.slice(1)
      if (id && !ids.get(f).has(id)) problems.push(`${rel}: missing anchor ${url}`)
      continue
    }
    if (!url.startsWith('/')) {
      problems.push(`${rel}: relative link ${url}`)
      continue
    }
    const [path, hash] = url.split('#')
    const file = target(path)
    if (!(await isFile(file))) {
      problems.push(`${rel}: broken link ${url}`)
      continue
    }
    if (hash && file.endsWith('.html') && !ids.get(file)?.has(hash)) problems.push(`${rel}: missing anchor ${url}`)
  }
}

if (problems.length) {
  console.error([...new Set(problems)].join('\n'))
  console.error(`\n${new Set(problems).size} problem(s) in ${pages.length} pages`)
  process.exit(1)
}
console.log(`Checked ${pages.length} pages: all internal links, images and anchors resolve; no inline scripts or styles.`)
