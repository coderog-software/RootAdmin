// Feature pages. Each becomes /features/<slug>/ and a card on the home and features pages.
// Keep claims to what the released panel does; link the ADR that explains each part.

export const features = [
  {
    slug: 'deployments',
    icon: 'deploy',
    name: 'Git deployments',
    short: 'Push to a branch and get a live URL with TLS. Previews for every branch, one-click rollbacks.',
    title: 'Push code. Get a live URL.',
    lead: 'Connect a GitHub, GitLab, Gitea or Forgejo repository. Every push builds on your own server, deploys blue/green behind a health check, and gets HTTPS from Caddy automatically.',
    shots: [
      { src: 'm8-project-deployments', alt: 'A project page listing production and preview deployments' },
      { src: 'm7-build-log', alt: 'A live build log' },
    ],
    highlights: [
      { icon: 'bolt', title: 'Push to deploy', text: 'Signed push webhooks (HMAC for GitHub, Gitea and Forgejo, token for GitLab) start a build on the project\'s server.' },
      { icon: 'eye', title: 'Preview every branch', text: 'Give a project a wildcard preview domain and each branch gets its own live copy. Deleting the branch stops it.' },
      { icon: 'check', title: 'Blue/green with health checks', text: 'The new copy must pass its HTTP health check before it takes traffic. A failed deploy never replaces a working one.' },
      { icon: 'migrate', title: 'Promote and roll back', text: 'Promote a preview build to production, or go back to any earlier build in one click.' },
      { icon: 'lock', title: 'Automatic HTTPS', text: 'Caddy gets and renews certificates for every domain. The agent drives Caddy over its loopback admin API.' },
      { icon: 'terminal', title: 'Live build logs', text: 'Watch the clone, detect, install and build steps as they happen, from the panel, the API or an AI agent.' },
    ],
    sections: [
      {
        h: 'How a deploy works',
        body: `1. A push reaches \`/hooks/git/<project>\` and is verified against the project's secret.
2. The panel queues a \`project.build\` operation. The server's agent clones the branch, detects the framework and builds it, natively or in Docker.
3. With auto-deploy on, \`project.deploy\` starts the new copy next to the old one, waits for its health check, then switches the domain over in Caddy.
4. The old copy stops. Every step is an operation in the audit trail, whoever or whatever started it.`,
      },
      {
        h: 'Environment variables that stay secret',
        body: 'Environment variables are encrypted at rest and applied at the next deploy. A value can point at the secrets vault (`${secret:STRIPE_KEY}`) or a linked database (`${link:DATABASE_URL}`), so the real value is filled in only when the app starts.',
      },
    ],
    guides: ['first-deploy', 'domains-and-https', 'environment-and-secrets'],
    adrs: [9, 10, 8],
  },
  {
    slug: 'runtimes',
    icon: 'layers',
    name: 'Native runtimes',
    short: 'Node.js, PHP and Laravel, Python and static sites run natively as systemd services. Docker only if you want it.',
    title: 'Native by default. Docker when you want it.',
    lead: 'A fresh server stays light: RootAdmin runs your sites and apps as sandboxed systemd services, each project as its own Linux user. Turn on Docker for containers and Docker Compose stacks whenever you need them.',
    shots: [
      { src: 'm19-native-project', alt: 'A native Node.js project with its runtime settings' },
      { src: 'm9-runtime', alt: 'Runtime settings: health path, memory and CPU limits, workers and cron' },
    ],
    highlights: [
      { icon: 'globe', title: 'Static sites', text: 'Plain HTML or a Vite, Astro, Vue or React build, served by Caddy straight from disk.' },
      { icon: 'code', title: 'Node.js', text: 'Next.js, Nuxt, Express or any start script, on a pinned Node.js 24 the agent installs once.' },
      { icon: 'layers', title: 'PHP and Laravel', text: 'Each project gets its own PHP-FPM pool as its own user, with Composer and Laravel storage handled for you.' },
      { icon: 'terminal', title: 'Python', text: 'Django, FastAPI, Flask or a Procfile, in a virtual environment per release, under Gunicorn or Uvicorn.' },
      { icon: 'activity', title: 'Workers and cron', text: 'Queue workers run as services that restart on failure. Cron jobs run as sandboxed one-off commands.' },
      { icon: 'box', title: 'Docker and Compose', text: 'Optional: build with a Dockerfile, or run your repository\'s compose file with safety checks on every service.' },
    ],
    sections: [
      {
        h: 'Pick the runtime per project',
        body: 'A project\'s **Runtime** setting is **Automatic** (native when possible), **Native**, **Docker** or **Docker Compose**. Memory and CPU limits, the health path, workers and cron jobs work the same way in each.',
      },
      {
        h: 'Docker Compose, checked before it runs',
        body: 'RootAdmin reads your compose file before anything starts and refuses privileged services, host folders, the Docker socket, host networking, devices and extra capabilities. Only the web service is published, on a loopback port behind Caddy. Named volumes keep their data across deploys.',
      },
      {
        h: 'Docker is one click away',
        body: 'A default install does not include Docker. When you need it, run **Install Docker** from the server\'s page (or install with `--with-docker`). The agent installs the distribution\'s `docker.io` and its Compose plugin.',
      },
    ],
    guides: ['first-deploy', 'docker-compose', 'workers-and-cron'],
    adrs: [42, 43, 44, 45, 48],
  },
  {
    slug: 'apps',
    icon: 'grid',
    name: 'App catalogue',
    short: 'Starter templates and one-click apps: WordPress, Ghost, n8n, Uptime Kuma, Gitea, Laravel, Next.js and more.',
    title: 'Start from a template or a ready-made app.',
    lead: 'The catalogue creates the project, its databases, the links between them and the variables they need, then builds and deploys it.',
    shots: [
      { src: 'm18-catalogue', alt: 'The catalogue of starter templates and apps' },
      { src: 'm18-wordpress', alt: 'Deploying WordPress from the catalogue' },
    ],
    highlights: [
      { icon: 'code', title: 'Starter templates', text: 'Static, Node.js, Node.js with PostgreSQL, Next.js, React (Vite), PHP and Laravel, ready to fork.' },
      { icon: 'grid', title: 'One-click apps', text: 'WordPress, Ghost, n8n, Uptime Kuma and Gitea from pinned images, each with its own data volume.' },
      { icon: 'database', title: 'Databases wired up', text: 'Templates create their add-ons and fill variables such as `DATABASE_URL` from the link at every deploy.' },
      { icon: 'shield', title: 'Allow-listed images', text: 'The agent only runs app images from its own allow-list. The panel names the app, never the image.' },
    ],
    sections: [
      {
        h: 'Variables that follow your add-ons',
        body: 'Template variables can use `${link:NAME}` and `${link:NAME:part}` (host, port, user, password or database of a linked add-on) and `${project:url}`. They are filled in at each deploy, so moving or rotating a database needs no manual edits.',
      },
    ],
    guides: ['catalogue-and-apps', 'databases'],
    adrs: [34, 35],
  },
  {
    slug: 'databases',
    icon: 'database',
    name: 'Databases and storage',
    short: 'Postgres, MySQL, MariaDB, Redis, Valkey and S3-compatible storage on a private network, linked in one click.',
    title: 'Databases and storage next to your apps.',
    lead: 'Create a managed database or bucket on any server and link it to a project. Connection strings arrive as environment variables at the next deploy, and nothing is exposed on a public port.',
    shots: [
      { src: 'm10-1-databases', alt: 'The databases list' },
      { src: 'm10-2-database', alt: 'A database with its linked projects' },
    ],
    highlights: [
      { icon: 'database', title: 'Postgres 18, 17, 16', text: 'Plus MySQL 8.4 and MariaDB 11.8 for apps that need them.' },
      { icon: 'bolt', title: 'Redis 8 and Valkey 8', text: 'Caches and queues, linked as `REDIS_URL` (or a prefix you choose).' },
      { icon: 'archive', title: 'S3 storage', text: 'Garage 2.2 buckets with `S3_ENDPOINT`, keys and bucket name set for you.' },
      { icon: 'lock', title: 'Private by default', text: 'Add-ons live on a private Docker network with no host ports. Passwords are never shown in the API.' },
    ],
    sections: [
      {
        h: 'Backed up and restorable',
        body: 'Every add-on kind can be backed up on a schedule to S3 or local storage, encrypted before it leaves the server. See [Backups](/features/backups/).',
      },
    ],
    guides: ['databases', 'backups'],
    adrs: [12],
  },
  {
    slug: 'monitoring',
    icon: 'activity',
    name: 'Monitoring and alerts',
    short: 'Server metrics, logs, uptime checks, privacy-first traffic analytics and alerts to Slack, Discord, email or webhooks.',
    title: 'See what your servers and apps are doing.',
    lead: 'Metrics history for every server, runtime logs for every project, uptime checks, request analytics from the edge, and alerts that reach you where you work.',
    shots: [
      { src: 'm11-2-server', alt: 'A server with CPU, memory and disk history' },
      { src: 'm11-3-traffic', alt: 'Traffic analytics for a project' },
    ],
    highlights: [
      { icon: 'activity', title: 'Metrics history', text: 'Load, memory, disk and uptime for every server, reported with each heartbeat and charted on the server page.' },
      { icon: 'terminal', title: 'Logs', text: 'Runtime logs per project and deployment, with secrets masked before they reach the browser.' },
      { icon: 'globe', title: 'Uptime checks', text: 'HTTP checks with an SSRF guard, so a check can never be pointed at your private network by mistake.' },
      { icon: 'eye', title: 'Privacy-first analytics', text: 'Requests, status codes, latency, pages and referrers from Caddy\'s access log. No IP addresses, query strings or cookies are kept.' },
      { icon: 'bolt', title: 'Alerts', text: 'Server offline, high CPU, memory or disk, uptime down, failed deploys and failed cron jobs.' },
      { icon: 'plug', title: 'Where you work', text: 'Slack, Discord, email over TLS, or a signed webhook (HMAC-SHA256) to anything else.' },
    ],
    sections: [],
    guides: ['monitoring-and-alerts'],
    adrs: [13, 14],
  },
  {
    slug: 'backups',
    icon: 'archive',
    name: 'Encrypted backups',
    short: 'Scheduled, encrypted backups of databases, buckets and the panel itself, to S3 or local disk, with one-step restore.',
    title: 'Backups you can actually restore.',
    lead: 'Back up databases, storage buckets and the panel\'s own database on a schedule, with retention. Every backup is encrypted with AES-GCM before it leaves the server.',
    shots: [
      { src: 'm12-1-backups', alt: 'Backup targets and schedules' },
      { src: 'm12-4-backups-part2', alt: 'Backups of storage buckets and the panel' },
    ],
    highlights: [
      { icon: 'lock', title: 'Encrypted first', text: 'An open, documented file format (RAB1, AES-GCM) with a key per target.' },
      { icon: 'globe', title: 'S3 or local', text: 'Any S3-compatible endpoint, or the server\'s own disk.' },
      { icon: 'activity', title: 'Schedules and retention', text: 'Run on any cron schedule and keep the newest N. `backup.failed` raises an alert.' },
      { icon: 'migrate', title: 'Restore in one step', text: 'Restore a database or bucket from the panel. Restores are high-risk operations that need an admin.' },
      { icon: 'server', title: 'The panel too', text: 'The panel backs up its own database, so you can rebuild the control plane itself.' },
      { icon: 'key', title: 'No lock-in', text: 'Decrypt any backup without the panel: `rootadmin-agent decrypt-backup --key-file key.txt`.' },
    ],
    sections: [],
    guides: ['backups'],
    adrs: [15],
  },
  {
    slug: 'ai',
    icon: 'sparkles',
    name: 'AI agents and MCP',
    short: 'A built-in MCP server, an AI copilot, agent policies, approvals and runbooks. AI works under the same rules as people.',
    title: 'Built for people and AI agents.',
    lead: 'AI agents are first-class users of RootAdmin, not a bolt-on. Every operation is a typed tool with a schema, every agent has scopes, a policy and a daily budget, and risky changes wait for a human. There is never a general root shell for AI.',
    shots: [
      { src: 'm14-2-approvals', alt: 'Approvals inbox with requests from AI agents' },
      { src: 'm14-5-agents', alt: 'Connecting an AI client to the MCP server' },
      { src: 'm14-4-agent-activity', alt: 'An AI agent\'s activity and policy' },
      { src: 'm14c-1-tools', alt: 'Outside MCP tools, each approved as described' },
      { src: 'm13-3-plan', alt: 'The AI copilot proposing a plan to approve' },
    ],
    highlights: [
      { icon: 'plug', title: 'Built-in MCP server', text: 'Connect Claude, or any MCP client, to `/mcp`. Every operation your token may run becomes a tool with its input schema and annotations.' },
      { icon: 'key', title: 'Scoped agent tokens', text: 'Each AI agent is its own principal with explicit scopes, capped at a member\'s role, and can never sign in to the web UI.' },
      { icon: 'shield', title: 'Policies and budgets', text: 'Allow-list the operations an agent may request, the highest risk it may run alone, and a daily limit.' },
      { icon: 'check', title: 'Human approvals', text: 'High-risk requests wait in the Approvals inbox for an admin who is not the requester.' },
      { icon: 'sparkles', title: 'AI copilot', text: 'Ask about any page, get explanations of errors, and approve the plans it proposes. Bring Anthropic or any OpenAI-compatible model, including local ones.' },
      { icon: 'flag', title: 'Runbooks', text: 'Up to 20 operations in a row, run by hand, on a schedule or when an alert fires, as a person or an AI agent.' },
    ],
    sections: [
      {
        h: 'Connect an AI agent in one command',
        body: `Create an AI agent under **AI agents**, copy its token, and add the server to your MCP client:

\`\`\`bash
claude mcp add --transport http rootadmin https://panel.example.com/mcp \\
  --header "Authorization: Bearer ra_..."
\`\`\`

RootAdmin speaks the stateless MCP **2026-07-28** revision and the initialize-based 2025-11-25, 2025-06-18 and 2025-03-26 revisions.`,
      },
      {
        h: 'Every action is on the record',
        body: 'Requests from the UI, the API, the CLI and MCP all go through the same operation engine: inputs validated, role and scope checked, policy applied, and the result written to an append-only, hash-chained audit trail. You can replay exactly what an agent did.',
      },
      {
        h: 'Call outside tools, safely',
        body: 'RootAdmin is also an MCP client. Connect outside MCP servers and approve each tool exactly as it is described. If a tool\'s description or input changes later, it is blocked until an admin approves it again.',
      },
    ],
    guides: ['ai-agents-and-mcp', 'ai-copilot', 'runbooks'],
    adrs: [7, 16, 17, 18, 19],
  },
  {
    slug: 'security',
    icon: 'shield',
    name: 'Security centre',
    short: 'Server scans, firewall, edge rate limits, a secrets vault, vulnerability scanning, SSO, 2FA and agent mutual TLS.',
    title: 'Secure defaults, nothing to switch on.',
    lead: 'RootAdmin controls servers with elevated privileges, so security comes before features. The basics are on by default, and the Security centre shows what to fix next.',
    shots: [
      { src: 'm15-1-findings', alt: 'Security findings and score for a server' },
      { src: 'm15b-1-protect-form', alt: 'Edge protection settings for a domain' },
    ],
    highlights: [
      { icon: 'eye', title: 'Server scans', text: 'SSH settings, recent logins, waiting updates and firewall state, scored with clear findings.' },
      { icon: 'shield', title: 'Firewall', text: 'Manage ufw rules from the panel. SSH always stays open, so you cannot lock yourself out.' },
      { icon: 'globe', title: 'Edge protection', text: 'Per-domain allow and deny lists, blocked paths, body limits, security headers and rate limits with temporary bans.' },
      { icon: 'key', title: 'Secrets vault', text: 'Write-only secrets with versions, filled into apps at deploy time and masked in logs.' },
      { icon: 'search', title: 'Vulnerability scanning', text: 'Check app and OS packages of every build against the OSV database. Off by default, because it sends package names to a third party.' },
      { icon: 'lock', title: 'SSO, 2FA, mTLS', text: 'OpenID Connect sign-in, authenticator-app 2FA, and pinned mutual TLS between the panel and every agent.' },
    ],
    sections: [
      {
        h: 'Built in, not bolted on',
        body: `- Strict Content-Security-Policy with per-request nonces, CSRF protection, \`SameSite=Strict\` cookies.
- No public sign-up: a one-time setup link creates the owner.
- The agent only makes outbound connections, never listens on a port, uses only the Go standard library, and runs fixed actions with no shell.
- Releases are built in GitHub Actions with build provenance you can verify with \`gh attestation verify\`.
- The audit trail is append-only and hash-chained; "Verify chain" finds the first edited or deleted event.`,
      },
    ],
    guides: ['security'],
    adrs: [20, 21, 22, 23, 24, 25],
  },
  {
    slug: 'fleet',
    icon: 'network',
    name: 'Multi-server fleet',
    short: 'Run copies across servers on a WireGuard mesh with a private registry, load balancing, scale to zero and an HA control plane.',
    title: 'From one server to a fleet.',
    lead: 'Start on one machine and grow. Scale a project to more copies, spread them over several servers on a private WireGuard mesh, let idle apps sleep, and run several panels for high availability.',
    shots: [
      { src: 'm16-3-mesh', alt: 'The WireGuard mesh and private registry' },
      { src: 'm16-5-sleep', alt: 'Scale to zero settings' },
    ],
    highlights: [
      { icon: 'layers', title: 'Replicas', text: 'Up to 10 copies per server, balanced by least connections with retries and health checks. Scaling applies live.' },
      { icon: 'network', title: 'WireGuard mesh', text: 'Servers join an agent-run mesh, so copies on different machines talk privately.' },
      { icon: 'box', title: 'Private registry', text: 'Build once, run everywhere: a registry on the mesh with TLS 1.3 and required client certificates.' },
      { icon: 'bolt', title: 'Scale to zero', text: 'Idle deployments sleep after the minutes you choose and wake on the next request.' },
      { icon: 'server', title: 'HA control plane', text: 'Run several panels on Postgres. One runs the scheduler at a time; agents fail over between them.' },
    ],
    sections: [],
    guides: ['multi-server'],
    adrs: [26, 27, 28, 29],
  },
  {
    slug: 'hosting',
    icon: 'users',
    name: 'Hosting and resellers',
    short: 'Customers, packages with limits, a customer portal, isolation per customer, resellers and white label.',
    title: 'Run a hosting business on it.',
    lead: 'Sell hosting from the same panel you deploy with. Packages set the limits, customers sign in to their own portal, resellers run their own customers under your brand or theirs.',
    shots: [
      { src: 'm17-customers', alt: 'Customers and packages' },
      { src: 'm17r-home', alt: 'A reseller\'s home page' },
      { src: 'm17p-portal', alt: 'The customer portal' },
    ],
    highlights: [
      { icon: 'receipt', title: 'Packages', text: 'Limits on projects, copies, previews, add-ons, memory and CPU, checked on every operation.' },
      { icon: 'users', title: 'Customer portal', text: 'Customers sign in at `/portal` and see only their own projects and databases. Default-deny, tested route by route.' },
      { icon: 'shield', title: 'Isolation per customer', text: 'Each customer\'s processes share one systemd slice capped at their package. Optionally, put a customer in containers on their own private network.' },
      { icon: 'network', title: 'Resellers', text: 'Resellers manage their own packages and customers on the servers you assign, with domains proved by DNS.' },
      { icon: 'flag', title: 'White label', text: 'Your brand name, colour, logo and support links on the panel, and each reseller\'s on theirs.' },
      { icon: 'lock', title: 'Suspend and resume', text: 'Suspending a customer serves a 503 page and stops their workers; resuming brings everything back.' },
    ],
    sections: [],
    guides: ['hosting-customers', 'billing-whmcs'],
    adrs: [30, 31, 32, 46, 47],
  },
  {
    slug: 'billing',
    home: false,
    icon: 'receipt',
    name: 'Billing integration',
    short: 'A WHMCS module that creates, suspends and terminates accounts, with one-click sign-in for your customers.',
    title: 'Connect your billing system.',
    lead: 'The WHMCS module provisions RootAdmin accounts from your products. Orders create customers, unpaid invoices suspend them, and customers sign in to RootAdmin from your client area in one click.',
    shots: [
      { src: 'm17w-portal', alt: 'A customer arriving from WHMCS' },
      { src: 'm17w-link', alt: 'A one-click sign-in link' },
    ],
    highlights: [
      { icon: 'receipt', title: 'Create, suspend, terminate', text: 'Accounts follow the service in WHMCS. Terminating keeps the data and turns sign-in off.' },
      { icon: 'key', title: 'One-click sign-in', text: 'Single-use links that work once within 60 seconds.' },
      { icon: 'code', title: 'Open API', text: 'The same `billing.account.*` operations work from any billing system through the REST API.' },
    ],
    sections: [],
    guides: ['billing-whmcs'],
    adrs: [33],
  },
  {
    slug: 'migrations',
    icon: 'migrate',
    name: 'Migrations',
    short: 'Import projects from Vercel and Netlify, and whole sites with databases from cPanel backups.',
    title: 'Bring your sites with you.',
    lead: 'Move projects from Vercel and Netlify with their settings and variables, and move cPanel sites with their files and databases, from an upload, a link, or straight from the cPanel account.',
    shots: [
      { src: 'm18-import', alt: 'Importing projects from Vercel' },
      { src: 'm18-cpanel', alt: 'Importing sites from a cPanel backup' },
    ],
    highlights: [
      { icon: 'migrate', title: 'Vercel and Netlify', text: 'Repository, branch, root folder, framework, domains and environment variables. The token is used once and never stored.' },
      { icon: 'archive', title: 'cPanel backup upload', text: 'Upload a full backup; each site becomes a PHP project with its own MariaDB database.' },
      { icon: 'globe', title: 'From a link', text: 'Point at a backup on any https link (public addresses only).' },
      { icon: 'server', title: 'Straight from cPanel', text: 'With an API token, RootAdmin asks cPanel for a backup and fetches it over FTPS through a temporary account it removes afterwards.' },
    ],
    sections: [],
    guides: ['migrations'],
    adrs: [36, 37, 38],
  },
  {
    slug: 'automation',
    icon: 'terminal',
    name: 'API, CLI and Terraform',
    short: 'A REST API, a zero-dependency CLI, a Terraform and OpenTofu provider, webhooks and plugins.',
    title: 'Everything is an operation.',
    lead: 'The UI, the REST API, the CLI, MCP and Terraform all call the same typed operations, with the same permissions and audit trail. Anything you can click, you can script.',
    shots: [
      { src: 'm18-plugins', alt: 'Plugins page' },
      { src: 'm14-5-agents', alt: 'AI agents and their tokens' },
    ],
    highlights: [
      { icon: 'code', title: 'REST API', text: 'An operation catalog with JSON Schema inputs, idempotency keys, and `?wait=` to answer when an operation finishes.' },
      { icon: 'terminal', title: 'CLI', text: '`rootadmin` has zero dependencies: log in once, then list servers, run operations and watch approvals.' },
      { icon: 'layers', title: 'Terraform and OpenTofu', text: 'Manage projects, variables, add-ons, links and domains as code.' },
      { icon: 'plug', title: 'Plugins', text: 'Plugins are separate services over signed HTTPS. Their operations appear in the catalog, the CLI and MCP.' },
    ],
    sections: [
      {
        h: 'A taste of the CLI',
        body: `\`\`\`bash
rootadmin login --url https://panel.example.com
rootadmin servers
rootadmin run server.service.status serverId=<id> service=nginx
rootadmin ops --status awaiting_approval
\`\`\``,
      },
    ],
    guides: ['cli', 'terraform', 'plugins'],
    adrs: [5, 6, 39, 40],
  },
]
