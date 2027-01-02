#!/usr/bin/env node
// Builds the rootadmin.io website into apps/website/dist (no dependencies).
//
//   node apps/website/build.mjs [--source DIR] [--ref TAG] [--releases FILE] [--offline] [--out DIR]
//
// --source  repository checkout whose docs/, SECURITY.md, scripts/install.sh, agent/,
//           packages/ and terraform-provider/ are published (default: this repository).
//           CI points it at a checkout of the latest release tag, so the docs match
//           what people install.
// --ref     git ref for "view source" links (default: the latest release tag, or main).
// --releases JSON file in the GitHub releases API shape (for tests and offline builds).
// --offline  do not call the GitHub API; build with no release data.
// Set GITHUB_TOKEN to raise the API rate limit.

import { createHash } from 'node:crypto'
import { cp, mkdir, readdir, readFile, rm, writeFile, stat } from 'node:fs/promises'
import { dirname, join, posix, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { frontMatter, plainText, renderMarkdown } from './src/markdown.mjs'
import { layout } from './src/layout.mjs'
import * as P from './src/pages.mjs'
import { features } from './content/features.mjs'
import { moves, roadmap, solutions } from './content/pages.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')
const SITE_URL = 'https://rootadmin.io'
const REPO = 'coderog-software/RootAdmin'
const REPO_URL = `https://github.com/${REPO}`

const args = parseArgs(process.argv.slice(2))
const SOURCE = resolve(args.source || REPO_ROOT)
const OUT = resolve(args.out || join(HERE, 'dist'))

function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) throw new Error(`unexpected argument ${a}`)
    const key = a.slice(2)
    if (key === 'offline') out.offline = true
    else out[key] = argv[++i]
  }
  return out
}

// ---------------------------------------------------------------------------
// Releases
// ---------------------------------------------------------------------------
async function loadReleases() {
  let raw
  if (args.releases) raw = JSON.parse(await readFile(args.releases, 'utf8'))
  else if (args.offline) raw = []
  else {
    const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'rootadmin-website-build' }
    if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=100`, { headers })
    if (!res.ok) throw new Error(`GitHub releases API answered ${res.status}; use --offline to build without release data`)
    raw = await res.json()
  }
  return raw
    .filter((r) => !r.draft)
    .map((r) => ({
      tag: r.tag_name,
      version: r.tag_name.replace(/^v/, ''),
      name: r.name || r.tag_name,
      prerelease: Boolean(r.prerelease),
      date: r.published_at || r.created_at,
      url: r.html_url,
      body: r.body || '',
      assets: (r.assets || []).map((a) => ({ name: a.name, size: a.size, url: a.browser_download_url })),
    }))
    .sort((a, b) => String(b.date).localeCompare(String(a.date)))
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
async function exists(p) {
  try {
    await stat(p)
    return true
  } catch {
    return false
  }
}

async function write(path, content) {
  const file = join(OUT, path.endsWith('/') ? `${path}index.html` : path)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, content)
}

const hash = (buf) => createHash('sha256').update(buf).digest('hex').slice(0, 10)

/** Width and height of a WebP file (VP8, VP8L or VP8X). */
function webpSize(buf) {
  const kind = buf.toString('ascii', 12, 16)
  if (kind === 'VP8X') return { w: 1 + buf.readUIntLE(24, 3), h: 1 + buf.readUIntLE(27, 3) }
  if (kind === 'VP8L') {
    const b = buf.readUInt32LE(21)
    return { w: (b & 0x3fff) + 1, h: ((b >> 14) & 0x3fff) + 1 }
  }
  if (kind === 'VP8 ') return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff }
  throw new Error('not a WebP file')
}

// ---------------------------------------------------------------------------
// Build
// ---------------------------------------------------------------------------
async function main() {
  const t0 = Date.now()
  const releases = await loadReleases()
  const release = releases.find((r) => !r.prerelease) || releases[0] || null
  const ref = args.ref || release?.tag || 'main'

  await rm(OUT, { recursive: true, force: true })
  await mkdir(OUT, { recursive: true })

  // Assets: copy, and give CSS/JS a content hash so caches never serve stale files.
  const assets = {}
  await cp(join(HERE, 'assets'), join(OUT, 'assets'), { recursive: true })
  const coderogCss = await readFile(join(REPO_ROOT, 'packages/ui/vendor/coderog.css'))
  await writeFile(join(OUT, 'assets/coderog.css'), coderogCss)
  for (const name of ['coderog.css', 'site.css', 'site.js', 'theme.js']) {
    const buf = await readFile(join(OUT, 'assets', name))
    assets[name] = `/assets/${name}?v=${hash(buf)}`
  }
  await cp(join(HERE, 'assets/logo.svg'), join(OUT, 'favicon.svg'))
  const images = {}
  for (const f of await readdir(join(HERE, 'assets/screens'))) {
    if (f.endsWith('.webp')) images[`screens/${f}`] = webpSize(await readFile(join(HERE, 'assets/screens', f)))
  }

  // ---- Docs sources -------------------------------------------------------
  // Map repository paths to site URLs so links between docs stay on the site.
  const repoPages = new Map([
    ['docs/install.md', '/docs/reference/install/'],
    ['docs/api.md', '/docs/api/'],
    ['agent/README.md', '/docs/reference/agent/'],
    ['packages/plugin-sdk/README.md', '/docs/reference/plugin-sdk/'],
    ['terraform-provider/README.md', '/docs/reference/terraform-provider/'],
    ['plugins/whmcs/README.md', '/docs/reference/whmcs/'],
    ['SECURITY.md', '/security/'],
    ['README.md', '/'],
  ])
  const adrDir = join(SOURCE, 'docs/adr')
  const adrs = []
  for (const f of (await readdir(adrDir)).filter((f) => /^\d{4}-.*\.md$/.test(f)).sort()) {
    const src = await readFile(join(adrDir, f), 'utf8')
    const number = Number(f.slice(0, 4))
    const title = (/^#\s+(?:ADR\s*\d+:?\s*)?(.*)$/m.exec(src)?.[1] || f).trim()
    const status = (/^-\s*Status:\s*([a-z-]+)/im.exec(src)?.[1] || '').toLowerCase()
    const slug = f.replace(/\.md$/, '')
    adrs.push({ number, title, status, slug, src, file: `docs/adr/${f}` })
    repoPages.set(`docs/adr/${f}`, `/docs/architecture/${slug}/`)
  }

  /** Link rewriter for a Markdown file at repository path `from`. */
  const rewrite = (from) => (href) => {
    if (/^(https?:|mailto:|#|\/)/.test(href)) return href
    const [path, hashPart] = href.split('#')
    const target = posix.normalize(posix.join(posix.dirname(from), path))
    const page = repoPages.get(target)
    if (page) return page + (hashPart ? `#${hashPart}` : '')
    return `${REPO_URL}/blob/${ref}/${target}${hashPart ? `#${hashPart}` : ''}`
  }

  // Guides written for the site (apps/website/content/docs/*.md).
  const guideDir = join(HERE, 'content/docs')
  const guides = []
  for (const f of (await readdir(guideDir)).filter((f) => f.endsWith('.md'))) {
    const { data, body } = frontMatter(await readFile(join(guideDir, f), 'utf8'))
    const slug = f.replace(/\.md$/, '')
    const r = renderMarkdown(body, { rewriteLink: rewrite(`apps/website/content/docs/${f}`) })
    guides.push({
      slug,
      url: `/docs/${slug}/`,
      title: data.title || r.title || slug,
      navTitle: data.nav,
      description: data.description || '',
      group: data.group || 'Guides',
      order: data.order ?? 99,
      html: r.html,
      headings: r.headings,
      text: plainText(body),
      editPath: `apps/website/content/docs/${f}`,
    })
  }
  guides.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title))

  // Reference pages taken from the repository at the release tag.
  const reference = []
  const refSources = [
    ['docs/install.md', 'Install and update reference', 'Every installer option, file path, update channel and mirror setting.', 'Install reference'],
    ['docs/api.md', 'API, MCP server and CLI', 'REST endpoints, the MCP server, the CLI, and every operation family with its scopes.', 'API, MCP and CLI'],
    ['agent/README.md', 'Server agent', 'How the agent is installed, enrolled and configured, and what each switch in agent.json does.', 'Server agent'],
    ['packages/plugin-sdk/README.md', 'Plugin SDK', 'The protocol a RootAdmin plugin implements, and the zero-dependency SDK.', 'Plugin SDK'],
    ['terraform-provider/README.md', 'Terraform provider', 'Manage projects, variables, add-ons, links and domains with Terraform or OpenTofu.', 'Terraform provider'],
    ['plugins/whmcs/README.md', 'WHMCS module', 'Install and configure the WHMCS provisioning module.', 'WHMCS module'],
  ]
  for (const [file, title, description, nav] of refSources) {
    const full = join(SOURCE, file)
    if (!(await exists(full))) continue
    const src = await readFile(full, 'utf8')
    const r = renderMarkdown(src, { rewriteLink: rewrite(file) })
    reference.push({
      url: repoPages.get(file),
      title,
      navTitle: nav,
      description,
      group: 'Reference',
      html: r.html,
      headings: r.headings,
      text: plainText(src),
      editPath: file,
    })
  }

  const adrDocs = adrs.map((a) => {
    const r = renderMarkdown(a.src, { rewriteLink: rewrite(a.file) })
    return {
      url: `/docs/architecture/${a.slug}/`,
      title: `ADR ${String(a.number).padStart(4, '0')}: ${a.title}`,
      description: '',
      group: 'Architecture',
      html: r.html,
      headings: r.headings,
      text: plainText(a.src),
      editPath: a.file,
    }
  })

  const groups = ['Getting started', 'Guides']
  const docsNav = [
    ...groups.map((g) => ({ title: g, items: guides.filter((d) => d.group === g) })),
    { title: 'Reference', items: reference },
    {
      title: 'Architecture',
      items: [
        {
          url: '/docs/architecture/',
          title: 'Architecture decisions',
          navTitle: `All ${adrs.length} decisions`,
          description: 'Why RootAdmin is built the way it is, one decision at a time.',
        },
      ],
    },
  ]
  const unknownGroup = guides.find((g) => !groups.includes(g.group))
  if (unknownGroup) throw new Error(`guide ${unknownGroup.slug} has unknown group ${unknownGroup.group}`)

  // Blog posts.
  const blogDir = join(HERE, 'content/blog')
  const posts = []
  for (const f of (await readdir(blogDir)).filter((f) => f.endsWith('.md'))) {
    const { data, body } = frontMatter(await readFile(join(blogDir, f), 'utf8'))
    const r = renderMarkdown(body, { rewriteLink: rewrite(`apps/website/content/blog/${f}`) })
    posts.push({ slug: f.replace(/\.md$/, '').replace(/^\d{4}-\d{2}-\d{2}-/, ''), title: data.title, date: data.date, description: data.description, html: r.html, text: plainText(body) })
  }
  posts.sort((a, b) => b.date.localeCompare(a.date))

  const site = {
    url: SITE_URL,
    repoUrl: REPO_URL,
    assets,
    images,
    release,
    releases,
    features,
    solutions,
    moves,
    adrs,
    posts,
    docsNav,
    docsBySlug: Object.fromEntries(guides.map((g) => [g.slug, g])),
    rewrite,
  }

  // ---- Pages ----------------------------------------------------------------
  const pages = [
    P.homePage(site),
    P.featuresIndexPage(site),
    ...features.map((f, i) => P.featurePage(site, f, i)),
    ...solutions.map((s) => P.solutionPage(site, s)),
    ...moves.map((m) => P.movePage(site, m)),
    P.installPage(site),
    P.changelogPage(site),
    P.roadmapPage(site, roadmap),
    P.securityPage(site, (await readFile(join(SOURCE, 'SECURITY.md'), 'utf8')).replace(/^#\s.*\n/, '')),
    P.communityPage(site),
    P.blogIndexPage(site),
    ...posts.map((p) => P.blogPostPage(site, p)),
    P.docsIndexPage(site),
    ...guides.map((d) => P.docsPage(site, d)),
    ...reference.map((d) => P.docsPage(site, d)),
    P.docsPage(site, {
      url: '/docs/architecture/',
      title: 'Architecture decisions',
      description: 'Why RootAdmin is built the way it is, one decision at a time.',
      group: 'Architecture',
      ...(() => {
        const r = renderMarkdown(P.adrIndexDoc(site))
        return { html: r.html, headings: r.headings }
      })(),
    }),
    ...adrDocs.map((d) => P.docsPage(site, d)),
    P.notFoundPage(),
  ]
  // Solutions index redirects to the first solution (no server redirects on Pages).
  const seen = new Set()
  for (const page of pages) {
    if (seen.has(page.path)) throw new Error(`two pages at ${page.path}`)
    seen.add(page.path)
    await write(page.path, layout(site, page))
  }
  for (const [path, to] of [
    ['/solutions/', '/solutions/developers/'],
    ['/from/', '/from/vercel/'],
    ['/docs/reference/', '/docs/reference/install/'],
  ]) {
    await write(path, redirectHtml(to))
  }

  // ---- Machine-readable files ---------------------------------------------
  const allDocs = [...guides, ...reference, ...adrDocs]
  await write(
    '/search.json',
    JSON.stringify(
      [
        ...allDocs.map((d) => ({ t: d.title, u: d.url, g: d.group, h: d.headings.filter((h) => h.level <= 3).map((h) => [h.text, h.id]), x: d.text.slice(0, 4000) })),
        ...features.map((f) => ({ t: f.name, u: `/features/${f.slug}/`, g: 'Features', h: [], x: `${f.title} ${f.lead} ${f.highlights.map((h) => `${h.title} ${h.text}`).join(' ')}`.replace(/`/g, '') })),
      ],
    ),
  )
  await write('/llms.txt', llmsTxt(site, guides, reference))
  await write('/llms-full.txt', llmsFull(site, guides, reference, adrs))
  const urls = pages.filter((p) => !p.noindex).map((p) => p.path)
  await write(
    '/sitemap.xml',
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `<url><loc>${SITE_URL}${u}</loc></url>`).join('\n')}\n</urlset>\n`,
  )
  await write('/robots.txt', `User-agent: *\nAllow: /\nSitemap: ${SITE_URL}/sitemap.xml\n`)
  await write('/blog/feed.xml', rss(site))
  await write('/CNAME', 'rootadmin.io\n')
  await write('/.nojekyll', '')
  await write('/.well-known/security.txt', `Contact: ${REPO_URL}/security/advisories/new\nPolicy: ${SITE_URL}/security/\nPreferred-Languages: en\nCanonical: ${SITE_URL}/.well-known/security.txt\nExpires: ${new Date(Date.now() + 365 * 864e5).toISOString().slice(0, 10)}T00:00:00Z\n`)

  // The installer at rootadmin.io/install.sh is the newest release's own script.
  const installSh = join(SOURCE, 'scripts/install.sh')
  if (await exists(installSh)) await write('/install.sh', await readFile(installSh))

  const count = pages.length
  console.log(`Built ${count} pages into ${relative(process.cwd(), OUT) || '.'} in ${Date.now() - t0} ms (release: ${release ? release.tag : 'none'}, docs from ${ref})`)
}

function redirectHtml(to) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="refresh" content="0; url=${to}"><link rel="canonical" href="${SITE_URL}${to}"><meta name="robots" content="noindex"><title>Redirecting</title></head><body><a href="${to}">Continue</a></body></html>\n`
}

function llmsTxt(site, guides, reference) {
  const r = site.release
  return `# RootAdmin

> RootAdmin is a self-hosted, AI-native deployment and server control plane (Apache-2.0). People and AI agents deploy, manage, monitor, secure and operate servers through a web UI, a REST API, a CLI and a built-in MCP server, all running the same typed operations with roles, scopes, approvals and a hash-chained audit trail.

Latest release: ${r ? `${r.version}${r.prerelease ? ' (beta channel)' : ''}` : 'none yet'}. Install on Debian 12/13 or Ubuntu 22.04/24.04/26.04:

\`\`\`sh
${P.installCommand(site)}
\`\`\`

## Docs

${guides.map((g) => `- [${g.title}](${SITE_URL}${g.url}): ${g.description}`).join('\n')}

## Reference

${reference.map((g) => `- [${g.title}](${SITE_URL}${g.url}): ${g.description}`).join('\n')}
- [Architecture decisions](${SITE_URL}/docs/architecture/): why RootAdmin is built the way it is

## Optional

- [Full docs as one file](${SITE_URL}/llms-full.txt)
- [Source code](${REPO_URL})
- [Changelog](${SITE_URL}/changelog/)
`
}

function llmsFull(site, guides, reference, adrs) {
  const parts = [`# RootAdmin documentation (full text)\n\nSource: ${SITE_URL}/docs/ · Code: ${REPO_URL}\n`]
  for (const g of guides) parts.push(`\n---\n\n# ${g.title}\n\nURL: ${SITE_URL}${g.url}\n\n${g.text}`)
  for (const g of reference) parts.push(`\n---\n\n# ${g.title}\n\nURL: ${SITE_URL}${g.url}\n\n${g.text}`)
  parts.push(`\n---\n\n# Architecture decisions\n\n${adrs.map((a) => `- ADR ${a.number}: ${a.title} (${SITE_URL}/docs/architecture/${a.slug}/)`).join('\n')}\n`)
  return parts.join('\n')
}

function rss(site) {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>RootAdmin blog</title><link>${SITE_URL}/blog/</link><description>News and guides from the RootAdmin team.</description>
${site.posts.map((p) => `<item><title>${esc(p.title)}</title><link>${SITE_URL}/blog/${p.slug}/</link><guid>${SITE_URL}/blog/${p.slug}/</guid><pubDate>${new Date(p.date).toUTCString()}</pubDate><description>${esc(p.description)}</description></item>`).join('\n')}
</channel></rss>
`
}

main().catch((err) => {
  console.error(err.stack || String(err))
  process.exit(1)
})
