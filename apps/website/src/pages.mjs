import { escapeHtml as e, renderMarkdown } from './markdown.mjs'
import { icon } from './icons.mjs'

const md = (s, opts) => renderMarkdown(s, opts).html
const inlineMd = (s) => md(s).replace(/^<p>|<\/p>$/g, '')

export function installCommand(site, { short = true } = {}) {
  const url = short ? `${site.url}/install.sh` : `${site.repoUrl}/releases/latest/download/install.sh`
  const channel = site.release?.prerelease ? '--channel beta ' : ''
  return `curl -fsSL ${url} \\\n  | sudo sh -s -- ${channel}--domain panel.example.com --email you@example.com`
}

export function codeBlock(code, lang = 'sh', cls = '') {
  return `<div class="code-block ${cls}"><pre data-lang="${e(lang)}"><code>${e(code)}</code></pre><button class="copy-btn" type="button" aria-label="Copy code">Copy</button></div>`
}

export function shot(site, name, alt, cls = '') {
  const dim = site.images[`screens/${name}.webp`]
  if (!dim) throw new Error(`missing screenshot ${name}`)
  return `<figure class="shot ${cls}"><div class="shot-bar"><i></i><i></i><i></i></div><img src="/assets/screens/${name}.webp" width="${dim.w}" height="${dim.h}" alt="${e(alt)}" loading="lazy" decoding="async"></figure>`
}

const card = (href, ic, title, text, extra = '') =>
  `<a class="card card-link" href="${href}"><span class="card-icon">${icon(ic)}</span><h3>${e(title)}</h3><p>${e(text)}</p>${extra}<span class="card-more">Learn more ${icon('arrow', 'ic ic-sm')}</span></a>`

// ---------------------------------------------------------------------------
// Home
// ---------------------------------------------------------------------------
export function homePage(site) {
  const r = site.release
  const stack = ['Static sites', 'Node.js', 'Next.js', 'Nuxt', 'PHP', 'Laravel', 'Python', 'Django', 'FastAPI', 'Dockerfile', 'Docker Compose', 'PostgreSQL', 'MySQL', 'MariaDB', 'Redis', 'Valkey', 'S3 storage', 'WordPress', 'Ghost', 'n8n']
  const body = `
<section class="hero dark">
<div class="hero-glow" aria-hidden="true"></div>
<div class="wrap hero-inner">
${r ? `<a class="announce" href="${site.posts[0] ? `/blog/${site.posts[0].slug}/` : '/changelog/'}"><span class="badge">${r.prerelease ? 'Beta' : 'New'}</span>RootAdmin ${e(r.version)} is out${icon('arrow', 'ic ic-sm')}</a>` : ''}
<h1>The server control plane for people <span class="grad">and AI agents</span></h1>
<p class="lead">Deploy from Git, run databases, monitor, back up and secure your servers from one self-hosted panel. AI agents work through MCP under the same permissions, approvals and audit trail as your team.</p>
<div class="cta-row">
<a class="btn btn-brand btn-lg" href="/install/">Install RootAdmin</a>
<a class="btn btn-ghost btn-lg" href="/docs/">Read the docs</a>
</div>
<div class="terminal hero-terminal">
<div class="terminal-bar"><i></i><i></i><i></i><span>Debian 12/13 · Ubuntu 22.04/24.04/26.04</span></div>
${codeBlock(installCommand(site), 'sh', 'term')}
</div>
<p class="hero-note">Free and open source (Apache-2.0). Native install with systemd, Docker optional.</p>
</div>
<div class="wrap hero-shot">${shot(site, 'm8-project-deployments', 'A RootAdmin project with production and preview deployments', 'shot-hero')}</div>
</section>

<section class="strip">
<div class="wrap"><p class="strip-title">Runs what you build</p>
<ul class="chips">${stack.map((s) => `<li>${e(s)}</li>`).join('')}</ul></div>
</section>

<section class="section">
<div class="wrap">
<div class="section-head"><p class="eyebrow">How it works</p><h2>From a bare server to a live URL in minutes</h2></div>
<ol class="steps">
<li><span class="step-n">1</span><h3>Install</h3><p>One command installs the panel, Caddy and the agent as systemd services and prints a one-time setup link.</p></li>
<li><span class="step-n">2</span><h3>Connect a repository</h3><p>Create a project from GitHub, GitLab, Gitea or Forgejo, or start from the catalogue. Add a database if it needs one.</p></li>
<li><span class="step-n">3</span><h3>Push</h3><p>Every push builds and deploys with HTTPS. Every branch gets a preview. Roll back in one click.</p></li>
</ol>
</div>
</section>

<section class="section alt">
<div class="wrap">
<div class="section-head"><p class="eyebrow">Features</p><h2>Everything you need to run servers, in one panel</h2><p>Deploys, runtimes, data, observability, security, fleet and hosting, built together around one operation engine.</p></div>
<div class="grid grid-3">${site.features.filter((f) => f.home !== false).map((f) => card(`/features/${f.slug}/`, f.icon, f.name, f.short)).join('')}</div>
</div>
</section>

<section class="section dark ai-band">
<div class="wrap split">
<div>
<p class="eyebrow">AI-native</p>
<h2>Let AI agents operate your servers, safely</h2>
<p class="lead">Connect Claude or any MCP client to RootAdmin's built-in MCP server. Every operation is a typed tool with a risk level, so an agent can deploy, scale, restart or investigate, but never gets a root shell.</p>
<ul class="checks">
<li>${icon('check')}Scoped tokens, capped at a member's role</li>
<li>${icon('check')}Per-agent allow-lists, risk limits and daily budgets</li>
<li>${icon('check')}High-risk requests wait for a human admin</li>
<li>${icon('check')}Hash-chained audit trail and activity replay</li>
</ul>
<a class="btn btn-light" href="/features/ai/">AI agents and MCP ${icon('arrow', 'ic ic-sm')}</a>
</div>
<div class="chat-demo" aria-label="Example conversation with an AI agent">
<div class="chat-head">${icon('sparkles')} Example: an agent using RootAdmin over MCP</div>
<div class="msg user">The checkout API is slow. Can you look?</div>
<div class="msg tool"><code>list_servers</code> → web-1 healthy, load 3.9</div>
<div class="msg tool"><code>project_scale</code> { "projectId": "checkout", "replicas": 3 }</div>
<div class="msg wait">${icon('lock')} Medium risk: allowed by this agent's policy. Running…</div>
<div class="msg agent">Scaled checkout to 3 copies on web-1. New copies passed their health checks and now share traffic. p95 latency is back under 200 ms.</div>
</div>
</div>
</section>

<section class="section">
<div class="wrap split">
<div>
<p class="eyebrow">Light by default</p>
<h2>A native install, like a classic panel</h2>
<p>No Kubernetes, and no Docker unless you want it. RootAdmin installs three small systemd services, each as its own system user with sandboxing on. Your sites run natively as sandboxed services too, each project as its own Linux user.</p>
<p>Turn on Docker for a server with one click when you need containers, databases or Compose stacks.</p>
<a class="btn btn-secondary" href="/features/runtimes/">Native runtimes ${icon('arrow', 'ic ic-sm')}</a>
</div>
<div class="stack-diagram" aria-label="What the installer sets up">
<div class="sd-row"><div class="sd-box"><strong>rootadmin-panel</strong><span>Control plane · Node 24 · 127.0.0.1 only</span></div></div>
<div class="sd-row"><div class="sd-box"><strong>rootadmin-caddy</strong><span>Edge · automatic HTTPS</span></div><div class="sd-box"><strong>rootadmin-agent</strong><span>Go · outbound only · no shell</span></div></div>
<div class="sd-row"><div class="sd-box sd-app"><strong>Your projects</strong><span>static · Node.js · PHP-FPM · Python · workers · cron</span></div></div>
<div class="sd-row"><div class="sd-box sd-opt"><strong>Docker</strong><span>optional · containers, add-ons, Compose</span></div></div>
</div>
</div>
</section>

<section class="section alt">
<div class="wrap">
<div class="section-head"><p class="eyebrow">Security</p><h2>Secure defaults, nothing to switch on</h2></div>
<div class="grid grid-4 sec-grid">
${[
  ['lock', 'No public sign-up', 'A one-time setup link creates the owner. Strict CSP, CSRF and SameSite cookies everywhere.'],
  ['server', 'Outbound-only agent', 'Static Go binary, standard library only, fixed actions, mutual TLS to the panel.'],
  ['key', 'Secrets vault', 'Write-only, versioned, filled in at deploy time and masked in logs.'],
  ['shield', 'Firewall and edge', 'ufw rules, rate limits, bans, allow and deny lists, security headers.'],
  ['search', 'Vulnerability scans', 'App and OS packages checked against OSV after every build, if you turn it on.'],
  ['users', 'SSO and 2FA', 'OpenID Connect sign-in and authenticator-app 2FA with single-use recovery codes.'],
  ['flag', 'Audit trail', 'Append-only and hash-chained. Verify the chain at any time.'],
  ['check', 'Verifiable releases', 'Releases are signed with a key kept outside GitHub. The installer and updates refuse files without that signature.'],
]
  .map(([ic, t, d]) => `<div class="mini">${icon(ic)}<h3>${e(t)}</h3><p>${e(d)}</p></div>`)
  .join('')}
</div>
<p class="center more-link"><a class="link-arrow" href="/features/security/">The Security centre ${icon('arrow', 'ic ic-sm')}</a></p>
</div>
</section>

<section class="section">
<div class="wrap split split-rev">
<div>${shot(site, 'm17-customers', 'Customers and packages in RootAdmin')}</div>
<div>
<p class="eyebrow">For hosting providers</p>
<h2>Sell hosting from the panel you deploy with</h2>
<p>Packages with limits, a portal for each customer, isolation per customer, resellers with their own brand, and a WHMCS module. No per-account licence fees.</p>
<div class="cta-row"><a class="btn btn-secondary" href="/solutions/hosting-providers/">For hosting providers</a><a class="btn btn-plain" href="/features/hosting/">Hosting features ${icon('arrow', 'ic ic-sm')}</a></div>
</div>
</div>
</section>

<section class="section alt">
<div class="wrap">
<div class="section-head"><p class="eyebrow">Migrations</p><h2>Bring your sites with you</h2></div>
<div class="grid grid-3">${site.moves.map((m) => card(`/from/${m.slug}/`, 'migrate', `Moving from ${m.name}`, m.lead)).join('')}</div>
</div>
</section>

<section class="section">
<div class="wrap oss">
<div><p class="eyebrow">Open source</p><h2>Yours to run, read and change</h2>
<p>RootAdmin is Apache-2.0 licensed and built in the open. Every architecture decision is written down, every release is built in GitHub Actions with provenance you can verify.</p>
<div class="cta-row"><a class="btn btn-secondary" href="${site.repoUrl}" rel="noopener">${icon('github')} View on GitHub</a><a class="btn btn-plain" href="/docs/architecture/">Architecture decisions ${icon('arrow', 'ic ic-sm')}</a></div></div>
<dl class="stats">
<div><dt>Architecture decisions</dt><dd>${site.adrs.length}</dd></div>
<div><dt>Agent dependencies</dt><dd>0</dd></div>
<div><dt>Licence</dt><dd>Apache-2.0</dd></div>
<div><dt>Latest release</dt><dd>${r ? e(r.version) : '—'}</dd></div>
</dl>
</div>
</section>

${ctaBand(site)}`
  return {
    path: '/',
    title: 'RootAdmin: self-hosted, AI-native server control plane',
    description:
      'Deploy from Git, run databases, monitor, back up and secure your servers from one self-hosted panel. AI agents work through MCP under the same permissions and audit trail as people.',
    body,
    bodyClass: 'home',
  }
}

export function ctaBand(site) {
  return `<section class="cta-band dark">
<div class="wrap center">
<h2>Install RootAdmin on your server</h2>
<p class="lead">One command on a fresh Debian or Ubuntu server. Your panel is ready in a few minutes.</p>
<div class="terminal cta-terminal">${codeBlock(installCommand(site), 'sh', 'term')}</div>
<div class="cta-row center-row"><a class="btn btn-brand btn-lg" href="/install/">Installation guide</a><a class="btn btn-ghost btn-lg" href="/docs/quick-start/">Quick start</a></div>
</div>
</section>`
}

// ---------------------------------------------------------------------------
// Features
// ---------------------------------------------------------------------------
export function featuresIndexPage(site) {
  const body = `
<section class="page-hero">
<div class="wrap"><p class="eyebrow">Features</p><h1>One panel for the whole server lifecycle</h1>
<p class="lead">Deploy, run, store, watch, back up, secure, scale and sell, with people and AI agents working through the same operations.</p></div>
</section>
${site.features
  .map(
    (f, i) => `<section class="section ${i % 2 ? 'alt' : ''}">
<div class="wrap split ${i % 2 ? 'split-rev' : ''}">
<div><p class="eyebrow">${icon(f.icon, 'ic ic-sm')} ${e(f.name)}</p><h2>${e(f.title)}</h2><p>${e(f.lead)}</p>
<ul class="checks">${f.highlights.slice(0, 4).map((h) => `<li>${icon('check')}<span><strong>${e(h.title)}.</strong> ${inlineMd(h.text)}</span></li>`).join('')}</ul>
<a class="btn btn-secondary" href="/features/${f.slug}/">More about ${e(f.name.toLowerCase())} ${icon('arrow', 'ic ic-sm')}</a></div>
<div>${shot(site, f.shots[0].src, f.shots[0].alt)}</div>
</div></section>`,
  )
  .join('\n')}
${ctaBand(site)}`
  return {
    path: '/features/',
    title: 'Features',
    description: 'Git deployments, native runtimes, databases, monitoring, backups, AI agents and MCP, security, multi-server fleets and hosting, in one self-hosted panel.',
    body,
    section: 'features',
  }
}

export function featurePage(site, f, i) {
  const next = site.features[(i + 1) % site.features.length]
  const guides = f.guides.map((g) => site.docsBySlug[g]).filter(Boolean)
  const adrs = f.adrs.map((n) => site.adrs.find((a) => a.number === n)).filter(Boolean)
  const body = `
<section class="page-hero feature-hero">
<div class="wrap">
<p class="eyebrow"><a href="/features/">Features</a> / ${e(f.name)}</p>
<div class="feature-icon">${icon(f.icon)}</div>
<h1>${e(f.title)}</h1>
<p class="lead">${e(f.lead)}</p>
<div class="cta-row"><a class="btn btn-brand" href="/install/">Install RootAdmin</a>${guides[0] ? `<a class="btn btn-secondary" href="/docs/${guides[0].slug}/">Read the guide</a>` : ''}</div>
</div>
</section>
<section class="section tight"><div class="wrap">${shot(site, f.shots[0].src, f.shots[0].alt, 'shot-wide')}</div></section>
<section class="section">
<div class="wrap"><div class="grid grid-3">
${f.highlights.map((h) => `<div class="card"><span class="card-icon">${icon(h.icon)}</span><h3>${e(h.title)}</h3><p>${inlineMd(h.text)}</p></div>`).join('')}
</div></div>
</section>
${f.sections
  .map(
    (s, k) => `<section class="section ${k % 2 ? '' : 'alt'}"><div class="wrap ${f.shots[k + 1] ? 'split' : 'narrow'}">
<div class="prose"><h2>${e(s.h)}</h2>${md(s.body)}</div>
${f.shots[k + 1] ? `<div>${shot(site, f.shots[k + 1].src, f.shots[k + 1].alt)}</div>` : ''}
</div></section>`,
  )
  .join('\n')}
${f.shots
  .slice(f.sections.length + 1)
  .map((s) => `<section class="section tight"><div class="wrap">${shot(site, s.src, s.alt, 'shot-wide')}</div></section>`)
  .join('')}
<section class="section">
<div class="wrap related">
${guides.length ? `<div><h2>Guides</h2><ul class="link-list">${guides.map((g) => `<li><a href="/docs/${g.slug}/">${icon('book', 'ic ic-sm')}${e(g.title)}</a></li>`).join('')}</ul></div>` : ''}
${adrs.length ? `<div><h2>How it is built</h2><ul class="link-list">${adrs.map((a) => `<li><a href="/docs/architecture/${a.slug}/">${icon('code', 'ic ic-sm')}ADR ${String(a.number).padStart(4, '0')}: ${e(a.title)}</a></li>`).join('')}</ul></div>` : ''}
<div><h2>Next</h2><a class="card card-link" href="/features/${next.slug}/"><span class="card-icon">${icon(next.icon)}</span><h3>${e(next.name)}</h3><p>${e(next.short)}</p></a></div>
</div>
</section>
${ctaBand(site)}`
  return {
    path: `/features/${f.slug}/`,
    title: f.name,
    description: f.short,
    body,
    section: 'features',
  }
}

// ---------------------------------------------------------------------------
// Solutions and "moving from"
// ---------------------------------------------------------------------------
export function solutionPage(site, s) {
  const others = site.solutions.filter((o) => o !== s)
  const body = `
<section class="page-hero">
<div class="wrap split">
<div><p class="eyebrow">For ${e(s.name.toLowerCase().replace('ai agents', 'AI agents'))}</p><h1>${e(s.title)}</h1><p class="lead">${e(s.lead)}</p>
<div class="cta-row"><a class="btn btn-brand" href="/install/">Install RootAdmin</a><a class="btn btn-secondary" href="/docs/">Read the docs</a></div></div>
<div>${shot(site, s.shot, s.name)}</div>
</div>
</section>
<section class="section alt"><div class="wrap"><div class="grid grid-3">
${s.points.map((p) => `<a class="card card-link" href="${p.link}"><h3>${e(p.title)}</h3><p>${e(p.text)}</p><span class="card-more">Learn more ${icon('arrow', 'ic ic-sm')}</span></a>`).join('')}
</div></div></section>
<section class="section"><div class="wrap"><h2 class="center">Other ways teams use RootAdmin</h2>
<div class="grid grid-3">${others.map((o) => card(`/solutions/${o.slug}/`, o.icon, `For ${o.name.toLowerCase().replace('ai agents', 'AI agents')}`, o.short)).join('')}</div></div></section>
${ctaBand(site)}`
  return { path: `/solutions/${s.slug}/`, title: `RootAdmin for ${s.name.toLowerCase().replace('ai agents', 'AI agents')}`, description: s.lead, body, section: 'solutions' }
}

export function movePage(site, m) {
  const body = `
<section class="page-hero">
<div class="wrap narrow"><p class="eyebrow">Moving from ${e(m.name)}</p><h1>${e(m.title)}</h1><p class="lead">${e(m.lead)}</p>
<div class="cta-row"><a class="btn btn-brand" href="/install/">Install RootAdmin</a><a class="btn btn-secondary" href="/docs/${m.guide}/">Migration guide</a></div></div>
</section>
<section class="section alt"><div class="wrap narrow">
<h2>What maps to what</h2>
<div class="table-wrap"><table><thead><tr><th>On ${e(m.name)}</th><th>In RootAdmin</th></tr></thead><tbody>
${m.map.map(([a, b]) => `<tr><td>${inlineMd(a)}</td><td>${inlineMd(b)}</td></tr>`).join('')}
</tbody></table></div>
</div></section>
<section class="section"><div class="wrap narrow prose">
<h2>Steps</h2>
<ol class="numbered">${m.steps.map((s) => `<li>${inlineMd(s)}</li>`).join('')}</ol>
</div></section>
${ctaBand(site)}`
  return { path: `/from/${m.slug}/`, title: m.title, description: m.lead, body, section: 'solutions' }
}

// ---------------------------------------------------------------------------
// Install
// ---------------------------------------------------------------------------
export function installPage(site) {
  const r = site.release
  const stable = site.releases.find((x) => !x.prerelease)
  const assets = r ? r.assets : []
  const body = `
<section class="page-hero">
<div class="wrap narrow">
<p class="eyebrow">Install</p><h1>Install RootAdmin</h1>
<p class="lead">On a fresh Debian 12/13 or Ubuntu 22.04/24.04/26.04 server (amd64 or arm64) whose domain already points at it. Open ports 80 and 443, then run:</p>
<div class="terminal">${codeBlock(installCommand(site), 'sh', 'term')}</div>
${r?.prerelease && !stable ? `<div class="note">${icon('flag')}<p>RootAdmin is in <strong>beta</strong>: the newest release is <a href="/changelog/#v${e(r.version)}">${e(r.version)}</a>, so the command uses <code>--channel beta</code>. Try it on a server you can rebuild.</p></div>` : ''}
<p>The installer sets up the panel, Caddy and the agent as systemd services and prints a one-time link to create the owner account. Lost it? <code>sudo cat /etc/rootadmin/setup-link</code>.</p>
</div>
</section>
<section class="section alt"><div class="wrap narrow prose">
<h2 id="options">Options</h2>
<div class="table-wrap"><table><thead><tr><th>Option</th><th>Meaning</th></tr></thead><tbody>
<tr><td><code>--domain</code></td><td>The panel's address (required). Point its DNS at the server first.</td></tr>
<tr><td><code>--email</code></td><td>Contact for Let's Encrypt (optional).</td></tr>
<tr><td><code>--channel</code></td><td><code>stable</code> (default) or <code>beta</code>.</td></tr>
<tr><td><code>--version</code></td><td>A specific release, for example <code>${e(r?.version || '0.2.0')}</code>.</td></tr>
<tr><td><code>--with-docker</code></td><td>Also install Docker. You can add it later from the panel.</td></tr>
</tbody></table></div>
<p>Prefer the GitHub URL? This is the same script:</p>
${codeBlock(`curl -fsSL ${site.repoUrl}/releases/download/v${r?.version || 'VERSION'}/install.sh \\\n  | sudo sh -s -- ${r?.prerelease ? '--channel beta ' : ''}--domain panel.example.com --email you@example.com`)}
<h2 id="update">Updating</h2>
${codeBlock(`sudo rootadmin-update                  # newest release of your channel\nsudo rootadmin-update --check          # only tell me\nsudo rootadmin-update --channel beta   # switch to beta and update\nsudo rootadmin-update --version 0.2.0  # a specific release, also to go back`)}
<p>An update checks the release's signature and every file against <code>SHA256SUMS</code>, backs up the panel database, switches to the new release, and puts everything back if the panel does not answer within three minutes.</p>
<h2 id="verify">Verify a release</h2>
<p>Since 0.1.0-beta.6, releases are signed with a key that is not on GitHub, and the installer and <code>rootadmin-update</code> check that signature themselves. Every release file also has build provenance from GitHub Actions:</p>
${codeBlock(`gh attestation verify rootadmin-panel_${r?.version || 'VERSION'}_linux_amd64.tar.gz --repo coderog-software/RootAdmin`)}
<p>Full details, paths and the mirror setup are in the <a href="/docs/reference/install/">install reference</a>.</p>
</div></section>
${
  r
    ? `<section class="section"><div class="wrap narrow">
<h2 id="downloads">Downloads for ${e(r.version)}</h2>
<p class="muted">Released ${e(fmtDate(r.date))}${r.prerelease ? ' on the beta channel' : ''}. <a href="${e(r.url)}" rel="noopener">View on GitHub</a></p>
<div class="table-wrap"><table class="assets"><thead><tr><th>File</th><th>Size</th></tr></thead><tbody>
${assets.map((a) => `<tr><td><a href="${e(a.url)}" rel="noopener">${e(a.name)}</a></td><td>${fmtSize(a.size)}</td></tr>`).join('')}
</tbody></table></div>
<p class="muted">Panel image: <code>ghcr.io/coderog-software/rootadmin-panel:${e(r.version)}</code> (optional; the installer does not use it).</p>
</div></section>`
    : `<section class="section"><div class="wrap narrow"><h2 id="downloads">Downloads</h2><p>Release files are on <a href="${site.repoUrl}/releases" rel="noopener">GitHub</a>.</p></div></section>`
}`
  return {
    path: '/install/',
    title: 'Install',
    description: 'Install RootAdmin on Debian or Ubuntu with one command: the panel, Caddy and the agent as systemd services. Docker optional.',
    body,
  }
}

// ---------------------------------------------------------------------------
// Changelog, roadmap, security, community
// ---------------------------------------------------------------------------
export function changelogPage(site) {
  const body = `
<section class="page-hero"><div class="wrap narrow"><p class="eyebrow">Changelog</p><h1>What's new in RootAdmin</h1>
<p class="lead">Every release, newest first. Beta releases are on the <code>beta</code> channel; stable releases on <code>stable</code>. <a href="${site.repoUrl}/releases.atom" rel="noopener">Atom feed</a></p></div></section>
<section class="section tight"><div class="wrap narrow">
${
  site.releases.length
    ? site.releases
        .map(
          (r) => `<article class="release" id="v${e(r.version)}">
<header><h2><a href="#v${e(r.version)}">${e(r.name || r.tag)}</a></h2>
<span class="badge ${r.prerelease ? 'badge-beta' : 'badge-stable'}">${r.prerelease ? 'beta' : 'stable'}</span>
<time datetime="${e(r.date)}">${e(fmtDate(r.date))}</time></header>
<div class="prose">${r.body ? md(releaseNotes(r.body), { headingOffset: 1 }) : '<p>No notes for this release.</p>'}</div>
<p class="release-links"><a href="${e(r.url)}" rel="noopener">Release on GitHub</a> · <a href="/install/">Install</a></p>
</article>`,
        )
        .join('\n')
    : '<p>No releases yet.</p>'
}
</div></section>`
  return { path: '/changelog/', title: 'Changelog', description: 'Every RootAdmin release, newest first.', body, section: 'changelog' }
}

export function roadmapPage(site, roadmap) {
  const body = `
<section class="page-hero"><div class="wrap narrow"><p class="eyebrow">Roadmap</p><h1>Where RootAdmin is going</h1>
<p class="lead">RootAdmin was built module by module, from foundations to distribution. Here is what is in the release today, what comes next, and what we are considering. Ideas and requests are welcome on <a href="${site.repoUrl}/issues" rel="noopener">GitHub</a>.</p></div></section>
<section class="section tight"><div class="wrap narrow">
<h2>${icon('check', 'ic')} In RootAdmin today</h2>
<ul class="timeline">${roadmap.done.map(([t, d]) => `<li class="done"><strong>${e(t)}</strong><span>${e(d)}</span></li>`).join('')}</ul>
<h2>${icon('bolt', 'ic')} Next</h2>
<ul class="timeline">${roadmap.next.map(([t, d]) => `<li class="next"><strong>${e(t)}</strong><span>${e(d)}</span></li>`).join('')}</ul>
<h2>${icon('flag', 'ic')} Under consideration</h2>
<ul class="timeline">${roadmap.later.map((t) => `<li class="later"><strong>${e(t)}</strong></li>`).join('')}</ul>
</div></section>`
  return { path: '/roadmap/', title: 'Roadmap', description: 'What RootAdmin does today, what comes next and what is under consideration.', body, section: 'roadmap' }
}

export function securityPage(site, securityMd) {
  const body = `
<section class="page-hero"><div class="wrap narrow"><p class="eyebrow">Security</p><h1>Security at RootAdmin</h1>
<p class="lead">RootAdmin controls servers with elevated privileges, so security comes before features. Found a problem? Please report it privately.</p>
<div class="cta-row"><a class="btn btn-brand" href="${site.repoUrl}/security/advisories/new" rel="noopener">Report a vulnerability</a><a class="btn btn-secondary" href="/features/security/">Security features</a></div></div></section>
<section class="section tight"><div class="wrap narrow prose">${md(securityMd, { rewriteLink: site.rewrite('SECURITY.md') })}</div></section>`
  return { path: '/security/', title: 'Security', description: 'How RootAdmin is secured and how to report a vulnerability.', body }
}

export function communityPage(site) {
  const items = [
    ['github', 'Code and releases', 'Star the project, read the code, and download releases.', site.repoUrl],
    ['flag', 'Issues', 'Report a bug or ask for a feature.', `${site.repoUrl}/issues`],
    ['code', 'Contribute', 'Pull requests are welcome. Read the architecture decisions first.', '/docs/architecture/'],
    ['shield', 'Security reports', 'Report vulnerabilities privately through GitHub.', '/security/'],
  ]
  const body = `
<section class="page-hero"><div class="wrap narrow"><p class="eyebrow">Community</p><h1>Build RootAdmin with us</h1>
<p class="lead">RootAdmin is open source under Apache-2.0 and developed in the open on GitHub.</p></div></section>
<section class="section tight"><div class="wrap"><div class="grid grid-2">
${items.map(([ic, t, d, href]) => `<a class="card card-link" href="${e(href)}"${href.startsWith('http') ? ' rel="noopener"' : ''}><span class="card-icon">${icon(ic)}</span><h3>${e(t)}</h3><p>${e(d)}</p></a>`).join('')}
</div></div></section>`
  return { path: '/community/', title: 'Community', description: 'Contribute to RootAdmin, report issues and follow development on GitHub.', body }
}

export function notFoundPage() {
  return {
    path: '/404.html',
    title: 'Page not found',
    description: 'This page does not exist.',
    noindex: true,
    body: `<section class="page-hero"><div class="wrap narrow center"><p class="eyebrow">404</p><h1>This page does not exist</h1>
<p class="lead">It may have moved. Try the <a href="/docs/">docs</a>, search with <kbd>/</kbd>, or go <a href="/">home</a>.</p></div></section>`,
  }
}

// ---------------------------------------------------------------------------
// Blog
// ---------------------------------------------------------------------------
export function blogIndexPage(site) {
  const body = `
<section class="page-hero"><div class="wrap narrow"><p class="eyebrow">Blog</p><h1>News and guides</h1><p class="lead">Release news and how-tos from the RootAdmin team. <a href="/blog/feed.xml">RSS</a></p></div></section>
<section class="section tight"><div class="wrap narrow">
${site.posts.map((p) => `<a class="post-card" href="/blog/${p.slug}/"><time datetime="${e(p.date)}">${e(fmtDate(p.date))}</time><h2>${e(p.title)}</h2><p>${e(p.description)}</p></a>`).join('')}
</div></section>`
  return { path: '/blog/', title: 'Blog', description: 'News and guides from the RootAdmin team.', body }
}

export function blogPostPage(site, p) {
  const body = `
<article class="section"><div class="wrap narrow">
<p class="eyebrow"><a href="/blog/">Blog</a> · <time datetime="${e(p.date)}">${e(fmtDate(p.date))}</time></p>
<h1 class="post-title">${e(p.title)}</h1>
<div class="prose">${p.html}</div>
</div></article>
${ctaBand(site)}`
  return { path: `/blog/${p.slug}/`, title: p.title, description: p.description, body }
}

// ---------------------------------------------------------------------------
// Docs
// ---------------------------------------------------------------------------
export function docsPage(site, doc) {
  const toc = doc.headings.filter((h) => h.level === 2 || h.level === 3)
  const flat = site.docsNav.flatMap((g) => g.items)
  const idx = flat.findIndex((d) => d.url === doc.url)
  const prev = idx > 0 ? flat[idx - 1] : null
  const next = idx >= 0 && idx < flat.length - 1 ? flat[idx + 1] : null
  const body = `
<div class="docs wrap">
<aside class="docs-nav" aria-label="Docs">
<details class="docs-nav-toggle" open><summary>Documentation</summary>
${site.docsNav
  .map(
    (g) => `<div class="nav-group"><h4>${e(g.title)}</h4>${g.items
      .map((d) => `<a href="${d.url}"${d.url === doc.url ? ' aria-current="page"' : ''}>${e(d.navTitle || d.title)}</a>`)
      .join('')}</div>`,
  )
  .join('')}
</details>
</aside>
<article class="docs-main">
<p class="eyebrow">${e(doc.group)}</p>
<h1>${e(doc.title)}</h1>
${doc.description ? `<p class="lead">${e(doc.description)}</p>` : ''}
<div class="prose">${doc.html}</div>
<nav class="pager">${prev ? `<a href="${prev.url}"><small>Previous</small>${e(prev.title)}</a>` : '<span></span>'}${next ? `<a class="next" href="${next.url}"><small>Next</small>${e(next.title)}</a>` : ''}</nav>
${doc.editPath ? `<p class="edit"><a href="${site.repoUrl}/edit/main/${e(doc.editPath)}" rel="noopener">${icon('code', 'ic ic-sm')}Edit this page on GitHub</a></p>` : ''}
</article>
<aside class="docs-toc" aria-label="On this page">${toc.length > 1 ? `<h4>On this page</h4>${toc.map((h) => `<a class="l${h.level}" href="#${h.id}">${e(h.text)}</a>`).join('')}` : ''}</aside>
</div>`
  return { path: doc.url, title: doc.title, description: doc.description || `${doc.title}: RootAdmin documentation.`, body, section: 'docs', bodyClass: 'docs-body' }
}

export function docsIndexPage(site) {
  const body = `
<section class="page-hero"><div class="wrap"><p class="eyebrow">Documentation</p><h1>RootAdmin docs</h1>
<p class="lead">Install RootAdmin, deploy your first project, and learn every part of the panel. Press <kbd>/</kbd> to search.</p>
<div class="cta-row"><a class="btn btn-brand" href="/docs/quick-start/">Quick start</a><a class="btn btn-secondary" href="/docs/api/">API, MCP and CLI</a></div></div></section>
${site.docsNav
  .map(
    (g, i) => `<section class="section ${i % 2 ? '' : 'alt'} tight"><div class="wrap"><h2>${e(g.title)}</h2>
<div class="grid grid-3 docs-cards">${g.items
      .slice(0, g.title === 'Architecture' ? 1 : 100)
      .map((d) => `<a class="card card-link" href="${d.url}"><h3>${e(d.title)}</h3><p>${e(d.description || '')}</p></a>`)
      .join('')}</div></div></section>`,
  )
  .join('\n')}`
  return { path: '/docs/', title: 'Documentation', description: 'Install RootAdmin, deploy your first project, and learn every part of the panel.', body, section: 'docs' }
}

export function adrIndexDoc(site) {
  const rows = site.adrs
    .map((a) => `| [${String(a.number).padStart(4, '0')}](/docs/architecture/${a.slug}/) | [${a.title.replace(/\|/g, '\\|')}](/docs/architecture/${a.slug}/) | ${a.status || ''} |`)
    .join('\n')
  return `Every significant design choice in RootAdmin is written down as an architecture decision record (ADR): what was decided, why, and what was rejected. They are the best way to understand how RootAdmin works inside.

| ADR | Decision | Status |
| --- | --- | --- |
${rows}
`
}

// ---------------------------------------------------------------------------
export function fmtDate(iso) {
  if (!iso) return ''
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
}

export function fmtSize(n) {
  if (n > 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  if (n > 1024) return `${Math.round(n / 1024)} KB`
  return `${n} B`
}

/** Tidy GitHub's generated notes: "#12" for pull request links, no @-mentions. */
function releaseNotes(body) {
  return body
    .replace(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)/g, (url, n) => `[#${n}](${url})`)
    .replace(/(^|\s)@([A-Za-z0-9-]+)/g, '$1$2')
}
