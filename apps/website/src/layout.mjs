import { escapeHtml as e } from './markdown.mjs'
import { icon, LOGO_MARK } from './icons.mjs'

export const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; upgrade-insecure-requests"

/**
 * @param {object} site  build context: url, repoUrl, assets (hashed paths), release info, features, solutions, moves
 * @param {{title: string, description: string, path: string, body: string, section?: string, bodyClass?: string, noindex?: boolean}} page
 */
export function layout(site, page) {
  const fullTitle = page.path === '/' ? page.title : `${page.title} · RootAdmin`
  const canonical = site.url + page.path
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<meta name="referrer" content="strict-origin-when-cross-origin">
<title>${e(fullTitle)}</title>
<meta name="description" content="${e(page.description)}">
<link rel="canonical" href="${e(canonical)}">
${page.noindex ? '<meta name="robots" content="noindex">\n' : ''}<meta property="og:type" content="website">
<meta property="og:site_name" content="RootAdmin">
<meta property="og:title" content="${e(page.title)}">
<meta property="og:description" content="${e(page.description)}">
<meta property="og:url" content="${e(canonical)}">
<meta property="og:image" content="${site.url}/assets/og.png">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#0b0b0c">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="alternate" type="application/rss+xml" title="RootAdmin blog" href="/blog/feed.xml">
<link rel="stylesheet" href="${site.assets['coderog.css']}">
<link rel="stylesheet" href="${site.assets['site.css']}">
<script src="${site.assets['theme.js']}"></script>
<script src="${site.assets['site.js']}" defer></script>
</head>
<body class="${page.bodyClass || ''}">
<a class="skip" href="#main">Skip to content</a>
${header(site, page)}
<main id="main">
${page.body}
</main>
${footer(site)}
${searchDialog()}
</body>
</html>
`
}

function header(site, page) {
  const active = (s) => (page.section === s ? ' aria-current="page"' : '')
  const featureLinks = site.features
    .map(
      (f) =>
        `<a class="dd-item" href="/features/${f.slug}/">${icon(f.icon)}<span><strong>${e(f.name)}</strong><small>${e(f.short)}</small></span></a>`,
    )
    .join('')
  const solutionLinks = site.solutions
    .map(
      (s) =>
        `<a class="dd-item" href="/solutions/${s.slug}/">${icon(s.icon)}<span><strong>For ${e(s.name.toLowerCase().replace('ai agents', 'AI agents'))}</strong><small>${e(s.short)}</small></span></a>`,
    )
    .join('')
  const moveLinks = site.moves.map((m) => `<a href="/from/${m.slug}/">${e(m.name)}</a>`).join('')
  return `<header class="site-header">
<div class="wrap header-row">
<a class="brand" href="/" aria-label="RootAdmin home">${LOGO_MARK}<span class="wordmark">Root<span>Admin</span></span></a>
<nav class="main-nav" aria-label="Main">
<details class="dd"${active('features')}><summary>Features</summary>
<div class="dd-panel dd-wide"><div class="dd-grid">${featureLinks}</div>
<a class="dd-foot" href="/features/">All features ${icon('arrow', 'ic ic-sm')}</a></div></details>
<details class="dd"${active('solutions')}><summary>Solutions</summary>
<div class="dd-panel"><div class="dd-list">${solutionLinks}</div>
<div class="dd-moves"><span>Moving from</span>${moveLinks}</div></div></details>
<a href="/docs/"${active('docs')}>Docs</a>
<a href="/changelog/"${active('changelog')}>Changelog</a>
<a href="/roadmap/"${active('roadmap')}>Roadmap</a>
</nav>
<div class="header-actions">
<button class="icon-btn" type="button" data-search-open aria-label="Search the docs">${icon('search')}<kbd>/</kbd></button>
<a class="icon-btn" href="${site.repoUrl}" aria-label="RootAdmin on GitHub" rel="noopener">${icon('github')}</a>
<button class="icon-btn" type="button" data-theme-toggle aria-label="Switch light or dark theme">${icon('sun', 'ic ic-sun')}${icon('moon', 'ic ic-moon')}</button>
<a class="btn btn-brand btn-sm hide-sm" href="/install/">Install</a>
<details class="mobile-nav"><summary aria-label="Menu">${icon('menu')}</summary>
<div class="mobile-panel">
<a href="/features/">Features</a>
${site.features.map((f) => `<a class="sub" href="/features/${f.slug}/">${e(f.name)}</a>`).join('')}
<a href="/solutions/developers/">Solutions</a>
${site.solutions.map((s) => `<a class="sub" href="/solutions/${s.slug}/">For ${e(s.name.toLowerCase().replace('ai agents', 'AI agents'))}</a>`).join('')}
<a href="/docs/">Docs</a><a href="/install/">Install</a><a href="/changelog/">Changelog</a><a href="/roadmap/">Roadmap</a><a href="/blog/">Blog</a><a href="/community/">Community</a>
</div></details>
</div>
</div>
</header>`
}

function footer(site) {
  const r = site.release
  return `<footer class="site-footer">
<div class="wrap footer-grid">
<div class="footer-brand">
<a class="brand" href="/">${LOGO_MARK}<span class="wordmark">Root<span>Admin</span></span></a>
<p>The self-hosted, AI-native control plane for your servers. Open source under Apache-2.0.</p>
${r ? `<a class="pill" href="/changelog/#v${e(r.version)}"><span class="dot"></span>v${e(r.version)}</a>` : ''}
</div>
<div><h3>Product</h3>
<a href="/features/">Features</a>
${site.features.slice(0, 7).map((f) => `<a href="/features/${f.slug}/">${e(f.name)}</a>`).join('')}
</div>
<div><h3>Solutions</h3>
${site.solutions.map((s) => `<a href="/solutions/${s.slug}/">For ${e(s.name.toLowerCase().replace('ai agents', 'AI agents'))}</a>`).join('')}
${site.moves.map((m) => `<a href="/from/${m.slug}/">Moving from ${e(m.name)}</a>`).join('')}
</div>
<div><h3>Resources</h3>
<a href="/docs/">Documentation</a><a href="/install/">Install</a><a href="/docs/api/">API, MCP and CLI</a><a href="/changelog/">Changelog</a><a href="/roadmap/">Roadmap</a><a href="/blog/">Blog</a><a href="/llms.txt">llms.txt</a>
</div>
<div><h3>Project</h3>
<a href="${site.repoUrl}" rel="noopener">GitHub</a><a href="/community/">Community</a><a href="/security/">Security</a><a href="${site.repoUrl}/blob/main/LICENSE" rel="noopener">Licence (Apache-2.0)</a><a href="${site.repoUrl}/releases" rel="noopener">Releases</a>
</div>
</div>
<div class="wrap footer-bottom"><span>© ${new Date().getUTCFullYear()} CodeROG Software. RootAdmin is open source software.</span><span>No cookies, no trackers on this site.</span></div>
</footer>`
}

function searchDialog() {
  return `<dialog class="search-dialog" aria-label="Search the docs">
<div class="search-box">${icon('search')}<input type="search" placeholder="Search the docs" aria-label="Search the docs" autocomplete="off" spellcheck="false"><kbd>Esc</kbd></div>
<div class="search-results" role="listbox"></div>
</dialog>`
}
